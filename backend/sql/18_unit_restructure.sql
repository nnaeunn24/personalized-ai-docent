begin;

create or replace function public.draft_unit_restructure(target_artwork uuid, sources jsonb, drafts jsonb)
returns setof public.content_units
language plpgsql security invoker set search_path = '' as $$
declare
  source_count integer;
  draft_count integer;
  draft jsonb;
  result public.content_units;
begin
  if jsonb_typeof(sources) is distinct from 'object' or jsonb_typeof(drafts) is distinct from 'array' then
    raise exception 'Invalid restructure input' using errcode = '22023';
  end if;
  select count(*) into source_count from jsonb_object_keys(sources);
  draft_count := jsonb_array_length(drafts);
  if not ((source_count = 1 and draft_count between 2 and 10)
       or (source_count between 2 and 10 and draft_count = 1)) then
    raise exception 'Invalid restructure size' using errcode = '22023';
  end if;

  perform id from public.artworks where id = target_artwork for update;
  if not found then
    raise exception 'Artwork unavailable' using errcode = 'P0002';
  end if;
  perform u.id from public.content_units u
  join jsonb_each_text(sources) s on u.id = s.key::uuid and u.updated_at = s.value::timestamptz
  where u.artwork_id = target_artwork order by u.id for update of u;
  if (select count(*) from public.content_units u
      join jsonb_each_text(sources) s on u.id = s.key::uuid and u.updated_at = s.value::timestamptz
      where u.artwork_id = target_artwork) <> source_count then
    raise exception 'Source Units changed' using errcode = '40001';
  end if;

  for draft in select value from jsonb_array_elements(drafts) loop
    select u.* into result from public.content_units u
    where u.artwork_id = target_artwork and u.status = 'pending'
      and u.content = btrim(draft->>'content') and u.category = draft->>'category'
      and u.is_required = coalesce((draft->>'is_required')::boolean, false)
      and not (sources ? u.id::text)
    order by u.number limit 1;
    if not found then
      insert into public.content_units (artwork_id, content, category, is_required)
      values (target_artwork, btrim(draft->>'content'), draft->>'category',
              coalesce((draft->>'is_required')::boolean, false))
      returning * into result;
    end if;
    return next result;
  end loop;
end;
$$;

revoke all on function public.draft_unit_restructure(uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.draft_unit_restructure(uuid, jsonb, jsonb) to authenticated;
notify pgrst, 'reload schema';
commit;
