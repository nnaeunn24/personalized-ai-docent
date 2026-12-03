create table public.study_datasets (
  version text primary key,
  content jsonb not null,
  imported_at timestamptz not null default now(),
  check (jsonb_typeof(content->'works') = 'object' and jsonb_array_length(content->'docents') = 66)
);

create table public.study_settings (
  version text primary key,
  questionnaire_version text not null,
  consent_version text not null,
  ai_consent_version text not null,
  dataset_version text not null references public.study_datasets,
  active boolean not null default false,
  is_test boolean not null default false,
  ttl interval not null default interval '24 hours' check (ttl > interval '0'),
  daily_generation_limit integer not null default 100 check (daily_generation_limit > 0),
  allow_live boolean not null default false
);
create unique index study_one_active_per_mode on public.study_settings(is_test) where active;

create table public.study_generation_budget (
  study_version text not null references public.study_settings,
  day date not null,
  used integer not null,
  primary key (study_version,day)
);

create table public.study_sessions (
  id uuid primary key default gen_random_uuid(),
  secret_hash text not null unique check (secret_hash ~ '^[0-9a-f]{64}$'),
  study_version text not null references public.study_settings,
  questionnaire_version text not null,
  consent_version text not null,
  ai_consent_version text,
  dataset_version text not null references public.study_datasets,
  is_test boolean not null,
  ttl interval not null,
  started_at timestamptz not null default now(),
  activity_at timestamptz not null default now(),
  assigned_at timestamptz,
  completed_at timestamptz,
  condition integer check (condition between 1 and 8),
  plan jsonb,
  phase text not null default 'profile',
  profile jsonb not null default '{}',
  has_context boolean not null default false,
  context_digest text,
  attempts integer not null default 0,
  lease uuid,
  lease_until timestamptz,
  live_docent jsonb,
  stimuli jsonb,
  evaluations jsonb not null default '{}',
  drafts jsonb not null default '{}',
  comparison jsonb,
  events jsonb not null default '[]'
);
create index study_count_by_condition on public.study_sessions(study_version, condition, activity_at)
  where assigned_at is not null and not is_test;

alter table public.study_datasets enable row level security;
alter table public.study_settings enable row level security;
alter table public.study_sessions enable row level security;
alter table public.study_generation_budget enable row level security;
revoke all on table public.study_datasets, public.study_settings, public.study_sessions, public.study_generation_budget from public;

create function public.study_import(p_data jsonb) returns text
language plpgsql security definer set search_path = '' as $$
declare existing jsonb;
begin
  insert into public.study_datasets(version, content) values (p_data->>'version', p_data)
    on conflict (version) do nothing;
  select content into existing from public.study_datasets where version = p_data->>'version';
  if existing is distinct from p_data then raise exception 'Dataset version is immutable'; end if;
  return p_data->>'version';
end;
$$;

create function public.study_action(p_hash text, p_action text, p_data jsonb, p_test boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s public.study_sessions%rowtype;
  settings public.study_settings%rowtype;
  dataset jsonb;
  slots jsonb;
  slot jsonb;
  work jsonb;
  docent jsonb;
  items jsonb := '[]';
  pair integer;
  condition_id integer;
  n integer;
  entry jsonb;
  selected text;
  locked_slot jsonb;
  result jsonb;
  key text;
  now_at timestamptz := clock_timestamp();
begin
  select * into s from public.study_sessions where secret_hash=p_hash and is_test=p_test for update;
  if not found then
    if p_action <> 'consent' then return jsonb_build_object('error', 'session_missing'); end if;
    select * into settings from public.study_settings where active and is_test=p_test;
    if not found then return jsonb_build_object('error', 'study_closed'); end if;
    insert into public.study_sessions(secret_hash, study_version, questionnaire_version, consent_version,
      dataset_version, is_test, ttl, events)
    values (p_hash, settings.version, settings.questionnaire_version, settings.consent_version,
      settings.dataset_version, p_test, settings.ttl,
      jsonb_build_array(jsonb_build_object('stage','consent','at',now_at)))
    on conflict (secret_hash) do nothing;
    select * into s from public.study_sessions where secret_hash=p_hash and is_test=p_test for update;
    if not found then return jsonb_build_object('error','session_missing'); end if;
  end if;
  select * into settings from public.study_settings where version=s.study_version;
  select content into dataset from public.study_datasets where version=s.dataset_version;

  if p_action = 'profile' and s.phase='profile' then
    s.profile := s.profile || p_data;
  elsif p_action = 'prepare' and s.phase='profile' then
    if not (s.profile ?& array['why','what','how']) then return jsonb_build_object('error','missing_profile'); end if;
    s.has_context := coalesce((p_data->>'has_context')::boolean,false);
    if s.has_context and not settings.allow_live then return jsonb_build_object('error','live_disabled'); end if;
    if s.has_context then
      s.ai_consent_version := settings.ai_consent_version;
      s.context_digest := p_data->>'context_digest';
    end if;
    perform pg_advisory_xact_lock(hashtext('muze-study:' || s.study_version));
    now_at := clock_timestamp();
    if s.condition is null then
      select g into condition_id from generate_series(1,8) g
      left join public.study_sessions a on a.study_version=s.study_version and a.condition=g
        and not a.is_test and (a.completed_at is not null or a.activity_at + a.ttl > now_at)
      group by g order by count(a.id),random() limit 1;
      s.condition := condition_id;
      s.assigned_at := now_at;
    end if;
    s.phase := 'preparing';
  elsif p_action = 'finish' and s.phase='preparing' then
    if s.lease is null or s.lease::text <> p_data->>'lease' then return jsonb_build_object('error','lease_lost'); end if;
    s.lease := null;
    s.lease_until := null;
    if p_data ? 'docent' then s.live_docent := p_data->'docent'; end if;
    s.events := s.events || jsonb_build_array(jsonb_build_object(
      'stage','generation','at',now_at,'attempt',s.attempts,'result',p_data->>'outcome'));
  elsif p_action = 'read' and s.phase in ('read_a','read_b') then
    if p_data->>'slot' <> right(s.phase,1) then return jsonb_build_object('error','wrong_step'); end if;
    pair := case when s.phase='read_a' then 0 else 1 end;
    s.stimuli := jsonb_set(s.stimuli, array[pair::text,'presented_at'], to_jsonb(now_at), true);
    s.phase := 'rate_' || right(s.phase,1);
  elsif p_action = 'evaluate' and s.phase in ('rate_a','rate_b') then
    if p_data->>'slot' <> right(s.phase,1) then return jsonb_build_object('error','wrong_step'); end if;
    for key in select unnest(array['PP1','PP2','PP3','PU1','CON1','SAT1','INT1']) loop
      if coalesce(p_data->'answers'->>key,'') !~ '^[1-7]$' then return jsonb_build_object('error','bad_rating'); end if;
    end loop;
    s.evaluations := jsonb_set(s.evaluations,array[right(s.phase,1)],p_data->'answers');
    s.drafts := s.drafts - right(s.phase,1);
    s.phase := case when s.phase='rate_a' then 'read_b' else 'compare' end;
    if s.phase='read_b' then
      s.stimuli := jsonb_set(s.stimuli, array['1','displayed_at'], to_jsonb(now_at), true);
    end if;
  elsif p_action = 'submit' and s.phase='compare' then
    selected := p_data->>'choice';
    if selected is null or selected not in ('a','b','equal') then return jsonb_build_object('error','bad_choice'); end if;
    locked_slot := case selected when 'a' then s.stimuli->0 when 'b' then s.stimuli->1 else '{}' end;
    s.comparison := jsonb_build_object('choice',upper(selected),'reason',p_data->>'reason',
      'artwork_id',locked_slot->>'artwork_id','source',locked_slot->>'source',
      'type',case when locked_slot->>'source'='baseline' then 'baseline' when selected <> 'equal' then 'personalized' end);
    s.phase := 'complete';
    s.completed_at := now_at;
    s.drafts := '{}';
  elsif p_action = 'draft' and (s.phase in ('rate_a','rate_b','compare')) then
    key := case when s.phase='compare' then 'compare' else right(s.phase,1) end;
    if p_data->>'slot' <> key then return jsonb_build_object('error','wrong_step'); end if;
    s.drafts := jsonb_set(s.drafts, array[key], p_data->'values');
  elsif p_action not in ('get','consent','prepare','claim','read','evaluate','submit') then
    return jsonb_build_object('error','wrong_step');
  end if;

  if s.phase='preparing' then
    slots := ('[
      [["bedroom","baseline"],["bedroom","personalized"]],
      [["bedroom","personalized"],["bedroom","baseline"]],
      [["starry_night","baseline"],["bedroom","personalized"]],
      [["bedroom","personalized"],["starry_night","baseline"]],
      [["starry_night","baseline"],["starry_night","personalized"]],
      [["starry_night","personalized"],["starry_night","baseline"]],
      [["bedroom","baseline"],["starry_night","personalized"]],
      [["starry_night","personalized"],["bedroom","baseline"]]
    ]'::jsonb)->(s.condition-1);
    s.plan := coalesce(s.plan, slots);
    slots := s.plan;
    if not s.has_context or s.live_docent is not null then
      for n in 0..1 loop
        slot := slots->n;
        work := dataset->'works'->(slot->>0);
        if slot->>1 = 'personalized' and s.has_context then
          docent := s.live_docent;
        else
          select value into docent from jsonb_array_elements(dataset->'docents')
            where value->>'artwork_id'=slot->>0 and (
              (slot->>1='baseline' and value->>'source'='baseline') or
              (slot->>1='personalized' and value->>'source'='precomputed'
                and value->>'why'=s.profile->>'why' and value->>'what'=s.profile->>'what' and value->>'how'=s.profile->>'how')
            );
          docent := docent || jsonb_build_object('dataset_version',s.dataset_version);
        end if;
        if docent is null or docent->>'artwork_version' is distinct from work->>'version' then
          raise exception 'Dataset incomplete or wrong artwork version';
        end if;
        items := items || jsonb_build_array(docent || jsonb_build_object('artwork',work-'knowledge',
          'displayed_at',case when n=0 then now_at end));
      end loop;
      s.stimuli := items;
      s.phase := 'read_a';
    elsif p_action in ('claim','prepare') and s.attempts < 2 and (s.lease_until is null or s.lease_until <= now_at) then
      if not settings.allow_live then return jsonb_build_object('error','live_disabled'); end if;
      if s.context_digest is distinct from p_data->>'context_digest' then
        return jsonb_build_object('error','context_changed');
      end if;
      insert into public.study_generation_budget(study_version, day, used)
        values (s.study_version, (now_at at time zone 'UTC')::date, 1)
        on conflict (study_version,day) do update set used=study_generation_budget.used+1
          where study_generation_budget.used<settings.daily_generation_limit;
      if not found then return jsonb_build_object('error','generation_limit'); end if;
      if s.lease is not null then
        s.events := s.events || jsonb_build_array(jsonb_build_object('stage','generation','at',now_at,
          'attempt',s.attempts,'result','lease_expired'));
      end if;
      s.attempts := s.attempts+1;
      s.lease := gen_random_uuid();
      s.lease_until := now_at + interval '4 minutes';
      slot := case when slots->0->>1='personalized' then slots->0 else slots->1 end;
      result := jsonb_build_object('lease',s.lease,'work',dataset->'works'->(slot->>0));
    end if;
  end if;

  if p_action <> 'get' and coalesce(s.events->-1->>'stage','') <> s.phase then
    s.events := s.events || jsonb_build_array(jsonb_build_object('stage',s.phase,'at',now_at));
  end if;
  if s.completed_at is null or p_action='submit' then s.activity_at := now_at; end if;
  update public.study_sessions set activity_at=s.activity_at, phase=s.phase, profile=s.profile,
    has_context=s.has_context, context_digest=s.context_digest, ai_consent_version=s.ai_consent_version, condition=s.condition,
    plan=s.plan,
    assigned_at=s.assigned_at, completed_at=s.completed_at, attempts=s.attempts,
    lease=s.lease, lease_until=s.lease_until, live_docent=s.live_docent, stimuli=s.stimuli,
    evaluations=s.evaluations, drafts=s.drafts, comparison=s.comparison, events=s.events where id=s.id;
  return jsonb_build_object('session',to_jsonb(s)-'secret_hash','claim',result,'allow_live',settings.allow_live,
    'busy',s.lease_until is not null and s.lease_until>now_at);
end;
$$;

create function public.study_export(p_version text,p_test boolean) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'conditions', (select jsonb_agg(to_jsonb(q) order by q.condition) from (
      select g as condition, 'G' || lpad(g::text,2,'0') as condition_id,
        count(s.id) filter (where s.completed_at is not null) as completed,
        count(s.id) filter (where s.completed_at is null and s.activity_at+s.ttl>now()) as in_progress,
        count(s.id) filter (where s.completed_at is null and s.activity_at+s.ttl<=now()) as expired,
        count(s.id) as total
      from generate_series(1,8) g left join public.study_sessions s
        on s.study_version=p_version and s.is_test=p_test and s.condition=g group by g
    ) q),
    'responses', (select coalesce(jsonb_agg(
      (to_jsonb(s)-array['secret_hash','context_digest','lease','lease_until','live_docent','drafts']) ||
      jsonb_build_object('condition_id','G' || lpad(condition::text,2,'0'),
        'same_artwork', plan->0->>0 = plan->1->>0,
        'status',case when completed_at is not null then 'completed'
                      when activity_at+ttl<=now() then 'expired' else 'in_progress' end)
      order by started_at, id), '[]')
      from public.study_sessions s where study_version=p_version and is_test=p_test)
  );
$$;

revoke all on function public.study_import(jsonb), public.study_action(text,text,jsonb,boolean),
  public.study_export(text,boolean) from public;
