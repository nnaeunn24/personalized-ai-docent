-- Additive migration. Existing catalog rows and publication states are preserved.
begin;

create table public.artwork_sources (
  id uuid primary key default gen_random_uuid(),
  artwork_id uuid not null references public.artworks(id) on delete cascade,
  title text not null,
  url text not null default '',
  locator text not null default '',
  excerpt text not null
);

create table public.artwork_unit_knowledge (
  artwork_id uuid not null references public.artworks(id) on delete cascade,
  unit_id uuid primary key references public.content_units(id) on delete cascade,
  unit_content text not null,
  categories text[] not null default '{}'
    check (categories <@ array['VISUAL','MEANING','TECHNIQUE','BACKGROUND']),
  claim_type text not null,
  scope text not null,
  anchor text not null default '',
  source_id uuid references public.artwork_sources(id) on delete set null,
  source_quote text not null default ''
);

create table public.artwork_semantic_relations (
  id uuid primary key default gen_random_uuid(),
  artwork_id uuid not null references public.artworks(id) on delete cascade,
  source_unit_id uuid not null references public.content_units(id) on delete cascade,
  target_unit_id uuid not null references public.content_units(id) on delete cascade,
  kind text not null check (kind in ('contrast','effect','definition','context','interpretation')),
  grounding text not null check (grounding in ('explicit','inference')),
  explanation text not null,
  evidence text not null,
  source_content text not null,
  target_content text not null,
  approved boolean not null default false,
  check (source_unit_id <> target_unit_id),
  unique (artwork_id, source_unit_id, target_unit_id, kind)
);

create table public.artwork_knowledge_versions (
  id uuid primary key default gen_random_uuid(),
  artwork_id uuid not null references public.artworks(id) on delete cascade,
  snapshot jsonb not null,
  active boolean not null default true,
  approved_only boolean not null default false,
  created_at timestamptz not null default now()
);
create unique index active_artwork_knowledge on public.artwork_knowledge_versions(artwork_id) where active;

create table public.base_docent_jobs (
  knowledge_id uuid not null references public.artwork_knowledge_versions(id) on delete cascade,
  policy text not null,
  profile text not null,
  lease_token uuid not null,
  lease_until timestamptz not null,
  state text not null check (state in ('running','succeeded','failed')),
  primary key (knowledge_id, policy, profile)
);

create table public.base_docent_revisions (
  id uuid primary key default gen_random_uuid(),
  knowledge_id uuid not null references public.artwork_knowledge_versions(id) on delete cascade,
  policy text not null,
  profile text not null,
  result jsonb not null,
  review text not null default 'auto_validated' check (review in ('auto_validated','admin_approved','rejected')),
  created_at timestamptz not null default now()
);
create index base_docent_lookup on public.base_docent_revisions(knowledge_id, policy, profile, created_at desc);

alter table public.artwork_sources enable row level security;
alter table public.artwork_unit_knowledge enable row level security;
alter table public.artwork_semantic_relations enable row level security;
alter table public.artwork_knowledge_versions enable row level security;
alter table public.base_docent_jobs enable row level security;
alter table public.base_docent_revisions enable row level security;
revoke all on public.artwork_sources, public.artwork_unit_knowledge, public.artwork_semantic_relations,
  public.artwork_knowledge_versions, public.base_docent_jobs, public.base_docent_revisions from public, anon, authenticated;
grant select, insert, update, delete on public.artwork_sources, public.artwork_unit_knowledge,
  public.artwork_semantic_relations, public.artwork_knowledge_versions, public.base_docent_jobs,
  public.base_docent_revisions to service_role;
grant select on public.exhibitions, public.artworks, public.content_units to service_role;
grant update (id) on public.artworks to service_role;
grant insert on public.content_units to service_role;

-- Canonical snapshot includes only published units and approved, in-scope relations.
create function public.hybrid_knowledge(target uuid) returns jsonb
language sql stable set search_path = '' as $$
  with units as (
    select u.id, u.content, u.category, u.is_required, u.source_evidence,
      coalesce(k.categories, '{}') as categories, k.claim_type, k.scope, k.anchor,
      s.title as source_title, s.url as source_url, s.locator as source_locator, k.source_quote,
      case when s.id is null then null else md5(s.excerpt) end as source_revision
    from public.content_units u
    left join public.artwork_unit_knowledge k on k.unit_id = u.id and k.artwork_id = u.artwork_id
      and k.unit_content = u.content
    left join public.artwork_sources s on s.id = k.source_id and s.artwork_id = u.artwork_id
    where u.artwork_id = target and u.status = 'published'
  )
  select jsonb_build_object(
    'artwork', jsonb_build_object('id', a.id, 'name', a.name, 'artist', a.artist, 'year', a.year,
      'catalog_reference', a.external_id, 'source_url', a.source_url),
    'units', coalesce((select jsonb_agg(to_jsonb(u) order by u.id) from units u), '[]'::jsonb),
    'relations', coalesce((select jsonb_agg(to_jsonb(r) - 'source_content' - 'target_content' order by r.id)
      from public.artwork_semantic_relations r
      join units s on s.id = r.source_unit_id join units t on t.id = r.target_unit_id
      where r.artwork_id = target and r.approved
        and r.source_content = s.content and r.target_content = t.content), '[]'::jsonb))
  from public.artworks a where a.id = target;
$$;

create function public.hybrid_import_source(target uuid, source uuid, expected text, items jsonb,
  extractor text, classifier text) returns integer
language plpgsql set search_path = '' as $$
declare
  item jsonb;
  new_id uuid;
  added integer := 0;
begin
  perform id from public.artworks where id = target for update;
  perform id from public.artwork_sources where id = source and artwork_id = target and excerpt = expected for share;
  if not found then raise exception 'Source changed' using errcode = '22023'; end if;
  for item in select value from jsonb_array_elements(items) loop
    if not exists (select 1 from public.content_units
      where artwork_id = target and lower(btrim(content)) = lower(btrim(item->>'content'))) then
      insert into public.content_units(artwork_id,content,category,source_evidence,extraction_method,
        extraction_model,classification_method,classification_model,classification_rationale,needs_split,needs_review)
      values(target,item->>'content',item->>'category',item->'evidence','automatic',
        extractor,'automatic',classifier,item->>'rationale',(item->>'needs_split')::boolean,
        (item->>'needs_review')::boolean) returning id into new_id;
      insert into public.artwork_unit_knowledge(artwork_id,unit_id,unit_content,claim_type,scope,source_id,source_quote)
      values(target,new_id,item->>'content','unclassified','general',source,item->'evidence'->>0);
      added := added + 1;
    end if;
  end loop;
  return added;
end;
$$;

create function public.hybrid_annotate(target uuid, annotation jsonb) returns integer
language plpgsql set search_path = '' as $$
declare
  changed integer;
begin
  insert into public.artwork_unit_knowledge(artwork_id,unit_id,unit_content,categories,claim_type,scope,anchor)
  select target,u.id,u.content,array(select jsonb_array_elements_text(annotation->'categories')),
    annotation->>'claim_type',annotation->>'scope',annotation->>'anchor'
  from public.content_units u where u.artwork_id = target and u.id = (annotation->>'unit_id')::uuid
    and u.status <> 'published' and u.content = annotation->>'unit_content'
  on conflict(unit_id) do update set categories = excluded.categories,
    claim_type = excluded.claim_type, scope = excluded.scope, anchor = excluded.anchor,
    unit_content = excluded.unit_content
    where public.artwork_unit_knowledge.claim_type = 'unclassified';
  get diagnostics changed = row_count;
  return changed;
end;
$$;

create function public.hybrid_publish(target uuid, require_approval boolean) returns uuid
language plpgsql set search_path = '' as $$
declare
  candidate_snapshot jsonb;
  version_id uuid;
begin
  perform id from public.artworks where id = target for update;
  candidate_snapshot := public.hybrid_knowledge(target);
  if candidate_snapshot is null or jsonb_array_length(candidate_snapshot->'units') = 0 then
    raise exception 'No published units' using errcode = '22023';
  end if;
  select v.id into version_id from public.artwork_knowledge_versions v
  where v.artwork_id = target and v.active and v.snapshot = candidate_snapshot;
  if found then
    update public.artwork_knowledge_versions set approved_only = require_approval where id = version_id;
    return version_id;
  end if;
  update public.artwork_knowledge_versions set active = false where artwork_id = target and active;
  insert into public.artwork_knowledge_versions(artwork_id, snapshot, approved_only)
    values(target, candidate_snapshot, require_approval) returning id into version_id;
  return version_id;
end;
$$;

create function public.hybrid_claim(k uuid, p text, combination text) returns uuid
language sql set search_path = '' as $$
  insert into public.base_docent_jobs(knowledge_id, policy, profile, lease_token, lease_until, state)
  values(k,p,combination,gen_random_uuid(),clock_timestamp() + interval '2 minutes','running')
  on conflict(knowledge_id,policy,profile) do update
    set lease_token = excluded.lease_token, lease_until = excluded.lease_until, state = 'running'
    where public.base_docent_jobs.state <> 'running' or public.base_docent_jobs.lease_until < clock_timestamp()
  returning lease_token;
$$;

create function public.hybrid_finish(k uuid, p text, combination text, token uuid, payload jsonb)
returns uuid language plpgsql set search_path = '' as $$
declare
  revision uuid;
begin
  update public.base_docent_jobs set state = case when payload is null then 'failed' else 'succeeded' end
  where knowledge_id = k and policy = p and profile = combination and lease_token = token
    and state = 'running' and lease_until >= clock_timestamp();
  if not found or payload is null then return null; end if;
  insert into public.base_docent_revisions(knowledge_id,policy,profile,result)
  select v.id,p,combination,payload from public.artwork_knowledge_versions v
  where v.id = k and v.active and v.snapshot = public.hybrid_knowledge(v.artwork_id)
  returning id into revision;
  return revision;
end;
$$;

revoke all on function public.hybrid_knowledge(uuid), public.hybrid_publish(uuid,boolean),
  public.hybrid_claim(uuid,text,text), public.hybrid_finish(uuid,text,text,uuid,jsonb) from public, anon, authenticated;
grant execute on function public.hybrid_knowledge(uuid), public.hybrid_publish(uuid,boolean),
  public.hybrid_claim(uuid,text,text), public.hybrid_finish(uuid,text,text,uuid,jsonb) to service_role;
revoke all on function public.hybrid_import_source(uuid,uuid,text,jsonb,text,text),
  public.hybrid_annotate(uuid,jsonb) from public, anon, authenticated;
grant execute on function public.hybrid_import_source(uuid,uuid,text,jsonb,text,text),
  public.hybrid_annotate(uuid,jsonb) to service_role;

create or replace function public.visitor_followup_questions(exhibition_id uuid, artwork_id uuid, how_level text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('question_id', q.id, 'question', q.question,
    'category', q.category, 'priority', q.priority, 'answer', q.answers_by_how->>how_level)
    order by q.priority, q.id), '[]'::jsonb)
  from public.followup_questions q
  join public.artworks a on a.id = q.artwork_id
  join public.exhibitions e on e.id = a.exhibition_id
  where e.is_public and e.id = $1 and a.id = $2 and how_level in ('Basic','Advanced')
    and q.review_status = 'published' and not q.needs_recheck
    and nullif(btrim(q.answers_by_how->>'Basic'),'') is not null
    and nullif(btrim(q.answers_by_how->>'Advanced'),'') is not null
    and public.followup_evidence_valid(q.artwork_id, q.related_unit_ids, true);
$$;

commit;
