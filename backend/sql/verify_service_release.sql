begin read only;

select
  to_regclass('public.admin_users') is not null as admin_users,
  to_regclass('public.exhibitions') is not null as exhibitions,
  to_regclass('public.artworks') is not null as artworks,
  to_regclass('public.content_units') is not null as content_units,
  to_regclass('public.artwork_unit_extractions') is not null as migration_03,
  to_regprocedure('public.store_verified_artwork_unit_extraction(uuid,text,jsonb,text,text)')
    is not null as migration_04,
  to_regclass('public.admin_ai_active_prompts') is not null
    and to_regprocedure('public.store_prompted_artwork_extraction(uuid,text,text,jsonb,jsonb)')
      is not null as migration_05,
  to_regprocedure('public.visitor_exhibitions()') is not null
    and to_regprocedure('public.visitor_exhibition(uuid)') is not null
    and to_regprocedure('public.visitor_artwork(uuid,uuid)') is not null as migration_06,
  coalesce(
    pg_get_functiondef(to_regprocedure('public.visitor_exhibitions()')) like '%image_object_key%'
    and pg_get_functiondef(to_regprocedure('public.visitor_exhibition(uuid)')) like '%image_object_key%'
    and pg_get_functiondef(to_regprocedure('public.visitor_artwork(uuid,uuid)')) like '%image_object_key%',
    false
  ) as migration_07,
  to_regprocedure('public.set_exhibition_artwork_order(uuid,uuid[],uuid[])') is not null
    and coalesce(
      pg_get_functiondef(to_regprocedure('public.visitor_exhibition(uuid)')) like '%artwork_order%',
      false
    ) as migration_08,
  to_regclass('public.artwork_knowledge_versions') is not null
    and to_regclass('public.base_docent_revisions') is not null as migration_15,
  to_regprocedure('public.hybrid_consume_ai_budget(integer,integer,integer)') is not null as migration_16,
  exists (select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'artworks' and column_name = 'is_public'
      and column_default = 'false')
    and coalesce(pg_get_functiondef(to_regprocedure('public.visitor_artwork(uuid,uuid)'))
      like '%a.is_public%', false) as migration_17,
  to_regprocedure('public.draft_unit_restructure(uuid,jsonb,jsonb)') is not null as migration_18;

commit;
