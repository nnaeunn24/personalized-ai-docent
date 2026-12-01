begin;

-- Keep existing catalog visibility. New artwork starts private.
alter table public.artworks
  add column if not exists is_public boolean not null default true;
alter table public.artworks
  alter column is_public set default false;

create or replace function public.visitor_exhibition(exhibition_id uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', e.id, 'name', e.name, 'description', e.description, 'image_object_key', e.cover_object_key,
    'artworks', coalesce((
      select jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'artist', a.artist,
        'year', a.year, 'image_object_key', a.image_object_key)
        order by array_position(e.artwork_order, a.id) nulls last, a.created_at, a.id)
      from public.artworks a
      where a.exhibition_id = e.id and a.is_public
    ), '[]'::jsonb)
  )
  from public.exhibitions e
  where e.id = $1 and e.is_public;
$$;

create or replace function public.visitor_artwork(exhibition_id uuid, artwork_id uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', a.id, 'name', a.name, 'artist', a.artist, 'year', a.year, 'image_object_key', a.image_object_key,
    'exhibition', jsonb_build_object('id', e.id, 'name', e.name),
    'units', coalesce((
      select jsonb_agg(jsonb_build_object('id', u.id, 'content', u.content, 'category', u.category)
        order by u.number)
      from public.content_units u
      where u.artwork_id = a.id and u.status = 'published'
    ), '[]'::jsonb)
  )
  from public.artworks a
  join public.exhibitions e on e.id = a.exhibition_id
  where e.id = $1 and a.id = $2 and e.is_public and a.is_public;
$$;

create or replace function public.visitor_followup_questions(exhibition_id uuid, artwork_id uuid, how_level text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('question_id', q.id, 'question', q.question,
    'category', q.category, 'priority', q.priority, 'answer', q.answers_by_how->>how_level)
    order by q.priority, q.id), '[]'::jsonb)
  from public.followup_questions q
  join public.artworks a on a.id = q.artwork_id
  join public.exhibitions e on e.id = a.exhibition_id
  where e.is_public and a.is_public and e.id = $1 and a.id = $2 and how_level in ('Basic','Advanced')
    and q.review_status = 'published' and not q.needs_recheck
    and nullif(btrim(q.answers_by_how->>'Basic'),'') is not null
    and nullif(btrim(q.answers_by_how->>'Advanced'),'') is not null
    and public.followup_evidence_valid(q.artwork_id, q.related_unit_ids, true);
$$;

notify pgrst, 'reload schema';
commit;
