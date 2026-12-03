revoke all on table public.study_datasets, public.study_settings, public.study_sessions,
  public.study_generation_budget from anon, authenticated;
grant execute on function public.study_import(jsonb), public.study_action(text,text,jsonb,boolean),
  public.study_export(text,boolean) to service_role;
grant select, insert, update on public.study_settings to service_role;
