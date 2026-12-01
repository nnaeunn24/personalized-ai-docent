begin;

create table public.visitor_ai_budget (
  day date primary key,
  minute bigint not null,
  minute_units integer not null,
  day_units integer not null
);
alter table public.visitor_ai_budget enable row level security;
revoke all on public.visitor_ai_budget from public, anon, authenticated;
grant select, insert, update on public.visitor_ai_budget to service_role;

create function public.hybrid_consume_ai_budget(units integer, per_minute integer, per_day integer)
returns integer language plpgsql set search_path = '' as $$
declare
  instant timestamptz := clock_timestamp();
  today date := (instant at time zone 'UTC')::date;
  minute_key bigint := floor(extract(epoch from instant) / 60);
  retry_seconds integer;
begin
  if units < 1 or per_minute < units or per_day < units then
    raise exception 'Invalid visitor AI budget' using errcode = '22023';
  end if;
  insert into public.visitor_ai_budget(day, minute, minute_units, day_units)
    values(today, minute_key, 0, 0) on conflict(day) do nothing;
  select case
    when day_units + units > per_day then
      greatest(1, ceil(extract(epoch from (((today + 1)::timestamp at time zone 'UTC') - instant)))::integer)
    when minute = minute_key and minute_units + units > per_minute then
      greatest(1, ceil((minute_key + 1) * 60 - extract(epoch from instant))::integer)
    else 0 end into retry_seconds
    from public.visitor_ai_budget where day = today for update;
  if retry_seconds = 0 then
    update public.visitor_ai_budget
      set day_units = day_units + units,
          minute_units = case when minute = minute_key then minute_units + units else units end,
          minute = minute_key
      where day = today;
  end if;
  return retry_seconds;
end;
$$;
revoke all on function public.hybrid_consume_ai_budget(integer, integer, integer) from public, anon, authenticated;
grant execute on function public.hybrid_consume_ai_budget(integer, integer, integer) to service_role;

commit;
