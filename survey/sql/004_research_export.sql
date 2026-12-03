begin;

alter table public.study_sessions
  add column participant_id uuid not null default gen_random_uuid() unique;

revoke all on function public.study_action_v1(text,text,jsonb,boolean),
  public.study_action(text,text,jsonb,boolean),
  public.study_import(jsonb), public.study_export(text,boolean)
  from public, anon, authenticated;
revoke all on table public.study_sessions, public.study_datasets, public.study_generation_budget
  from service_role;

-- One row per session. A and B are presentation order.
create view public.study_responses_csv as
select s.participant_id, s.id as session_id, s.study_version, s.questionnaire_version,
  s.consent_version, true as research_consent, s.started_at as research_consented_at,
  s.ai_consent_version, s.ai_consent_version is not null as ai_consent,
  s.dataset_version, s.is_test, s.started_at, s.assigned_at, s.disclosed_at, s.completed_at,
  s.completed_at is not null as completed, s.phase, s.condition,
  s.profile->>'why' as why, s.profile->>'what' as what, s.profile->>'how' as how,
  s.has_context, coalesce(a->>'context_status' = 'generated_with_context', false)
    or coalesce(b->>'context_status' = 'generated_with_context', false) as context_generation_used,
  s.attempts as generation_attempts,
  a->>'artwork_id' as a_artwork_id, a->>'artwork_version' as a_artwork_version,
  a->>'source' as a_docent_source, a->>'id' as a_docent_id, a->>'text' as a_docent_text,
  a->>'model' as a_model, a->>'base_prompt_version' as a_base_prompt_version,
  a->>'context_prompt_version' as a_context_prompt_version,
  a->>'knowledge_version' as a_knowledge_version,
  (a->>'displayed_at')::timestamptz as a_displayed_at, (a->>'presented_at')::timestamptz as a_presented_at,
  (ra->>'PP1')::int as a_pp1, (ra->>'PP2')::int as a_pp2, (ra->>'PP3')::int as a_pp3,
  (ra->>'PU1')::int as a_pu1, (ra->>'CON1')::int as a_con1, (ra->>'SAT1')::int as a_sat1,
  b->>'artwork_id' as b_artwork_id, b->>'artwork_version' as b_artwork_version,
  b->>'source' as b_docent_source, b->>'id' as b_docent_id, b->>'text' as b_docent_text,
  b->>'model' as b_model, b->>'base_prompt_version' as b_base_prompt_version,
  b->>'context_prompt_version' as b_context_prompt_version,
  b->>'knowledge_version' as b_knowledge_version,
  (b->>'displayed_at')::timestamptz as b_displayed_at, (b->>'presented_at')::timestamptz as b_presented_at,
  (rb->>'PP1')::int as b_pp1, (rb->>'PP2')::int as b_pp2, (rb->>'PP3')::int as b_pp3,
  (rb->>'PU1')::int as b_pu1, (rb->>'CON1')::int as b_con1, (rb->>'SAT1')::int as b_sat1,
  s.comparison->>'choice' as comparison_choice, s.comparison->>'reason' as comparison_reason,
  s.comparison->>'type' as comparison_type, s.comparison->>'artwork_id' as comparison_artwork_id,
  s.service_use_intention
from public.study_sessions s
cross join lateral (select s.stimuli->0, s.stimuli->1, s.evaluations->'a', s.evaluations->'b')
  as answers(a,b,ra,rb);

revoke all on table public.study_responses_csv from public, anon, authenticated, service_role;
grant select on table public.study_responses_csv to service_role;

commit;
