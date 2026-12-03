begin;

alter table public.study_sessions
  add column disclosed_at timestamptz,
  add column service_use_intention smallint check (service_use_intention between 1 and 7);

alter function public.study_action(text,text,jsonb,boolean) rename to study_action_v1;
revoke execute on function public.study_action_v1(text,text,jsonb,boolean) from service_role;

create function public.study_action(p_hash text,p_action text,p_data jsonb,p_test boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  s public.study_sessions%rowtype;
  at_time timestamptz := clock_timestamp();
  selected text;
  rating text;
  slot text;
  position integer;
  item jsonb;
  question text;
begin
  select * into s from public.study_sessions where secret_hash=p_hash and is_test=p_test for update;
  if not found then return public.study_action_v1(p_hash,p_action,p_data,p_test); end if;
  if s.phase = 'complete' then
    if p_action in ('get','submit') then return public.study_action_v1(p_hash,'get','{}',p_test); end if;
    return jsonb_build_object('error','evaluations_locked');
  end if;

  if s.disclosed_at is not null and p_action not in ('get','disclose','intention','submit') then
    return jsonb_build_object('error','evaluations_locked');
  end if;
  if p_action = 'back' then
    s.phase := case s.phase when 'rate_a' then 'read_a' when 'read_b' then 'rate_a'
      when 'rate_b' then 'read_b' when 'compare' then 'rate_b' end;
    if s.phase is null then return jsonb_build_object('error','wrong_step'); end if;
  elsif p_action = 'read' and s.phase in ('read_a','read_b') then
    slot := right(s.phase,1);
    if p_data->>'slot' is distinct from slot then return jsonb_build_object('error','wrong_step'); end if;
    position := case slot when 'a' then 0 else 1 end;
    if s.stimuli->position->>'presented_at' is null then
      s.stimuli := jsonb_set(s.stimuli,array[position::text,'presented_at'],to_jsonb(at_time),true);
    end if;
    s.phase := 'rate_' || slot;
  elsif p_action = 'evaluate' and s.phase in ('rate_a','rate_b') then
    slot := right(s.phase,1);
    if p_data->>'slot' is distinct from slot then return jsonb_build_object('error','wrong_step'); end if;
    for question in select unnest(array['PP1','PP2','PP3','PU1','CON1','SAT1']) loop
      if coalesce(p_data->'answers'->>question,'') !~ '^[1-7]$' then
        return jsonb_build_object('error','bad_rating');
      end if;
    end loop;
    s.evaluations := jsonb_set(s.evaluations,array[slot],
      coalesce(s.evaluations->slot,'{}') || ((p_data->'answers') - 'INT1'::text));
    s.drafts := s.drafts - slot;
    s.phase := case slot when 'a' then 'read_b' else 'compare' end;
    if s.phase='read_b' and s.stimuli->1->>'displayed_at' is null then
      s.stimuli := jsonb_set(s.stimuli,array['1','displayed_at'],to_jsonb(at_time),true);
    end if;
  elsif p_action = 'disclose' then
    if s.phase = 'disclosure' then
      return public.study_action_v1(p_hash,'get','{}',p_test);
    end if;
    if s.phase <> 'compare' then return jsonb_build_object('error','wrong_step'); end if;
    selected := p_data->>'choice';
    if selected is null or selected not in ('a','b','equal') then return jsonb_build_object('error','bad_choice'); end if;
    item := case selected when 'a' then s.stimuli->0 when 'b' then s.stimuli->1 else '{}' end;
    s.comparison := jsonb_build_object('choice',upper(selected),'reason',p_data->>'reason',
      'artwork_id',item->>'artwork_id','source',item->>'source',
      'type',case when item->>'source'='baseline' then 'baseline' when selected<>'equal' then 'personalized' end);
    s.disclosed_at := at_time;
    s.phase := 'disclosure';
  elsif p_action in ('intention','submit') and s.phase='disclosure' then
    rating := p_data->>'service_use_intention';
    if coalesce(rating,'') !~ '^[1-7]$' then return jsonb_build_object('error','bad_rating'); end if;
    s.service_use_intention := rating::smallint;
    if p_action='submit' then
      s.phase := 'complete';
      s.completed_at := at_time;
      s.drafts := '{}';
    end if;
  elsif p_action = 'submit' then
    return jsonb_build_object('error','wrong_step');
  elsif p_action = 'intention' then
    return jsonb_build_object('error','wrong_step');
  else
    return public.study_action_v1(p_hash,p_action,p_data,p_test);
  end if;

  if coalesce(s.events->-1->>'stage','') <> s.phase then
    s.events := s.events || jsonb_build_array(jsonb_build_object('stage',s.phase,'at',at_time));
  end if;
  update public.study_sessions set phase=s.phase, activity_at=at_time, completed_at=s.completed_at,
    stimuli=s.stimuli, evaluations=s.evaluations, drafts=s.drafts, comparison=s.comparison,
    disclosed_at=s.disclosed_at, service_use_intention=s.service_use_intention, events=s.events
    where id=s.id;
  return public.study_action_v1(p_hash,'get','{}',p_test);
end;
$$;

revoke all on function public.study_action(text,text,jsonb,boolean) from public, anon, authenticated;
grant execute on function public.study_action(text,text,jsonb,boolean) to service_role;
commit;
