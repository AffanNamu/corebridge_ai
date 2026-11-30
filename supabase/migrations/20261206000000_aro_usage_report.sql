-- What a user has used: today, this month and day by day (UTC days, the same as the plan limits).
-- Requests and credits come from aro_usage_daily (what the plan counts); tokens and areas
-- (chat, ARO Code, background jobs) from aro_usage_events. ARO's own costs (cost_usd) are never shown.

create or replace function public.aro_user_usage(p_user text, p_days integer default 30)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  v_today date := (now() at time zone 'utc')::date;
  v_month date := date_trunc('month', now() at time zone 'utc')::date;
  v_since date := (now() at time zone 'utc')::date - (least(greatest(coalesce(p_days, 30), 7), 90) - 1);
  v_from date := least(v_since, date_trunc('month', now() at time zone 'utc')::date);
  v_out jsonb;
begin
  with req as (
    select day, model_id, requests, credits_spent from aro_usage_daily where user_id = p_user and day >= v_from
  ), ev as (
    select (created_at at time zone 'utc')::date as day, surface, trace_id, input_tokens + output_tokens as tokens
      from aro_usage_events where user_id = p_user and created_at >= (v_from::timestamp at time zone 'utc')
  ), period(name, starts) as (values ('today', v_today), ('month', v_month))
  select jsonb_build_object(
    'today_date', v_today,
    'month_start', v_month,
    'credits', coalesce((select balance from aro_credit_balances where user_id = p_user), 0),
    'totals', (select jsonb_object_agg(p.name, jsonb_build_object(
        'requests', coalesce((select sum(requests) from req where day >= p.starts), 0),
        'credits', coalesce((select sum(credits_spent) from req where day >= p.starts), 0),
        'tokens', coalesce((select sum(tokens) from ev where day >= p.starts), 0),
        'areas', jsonb_build_object(
          'chat', (select count(distinct trace_id) from ev where day >= p.starts and surface = 'chat'),
          'agent', (select count(distinct trace_id) from ev where day >= p.starts and surface = 'agent'),
          'job', (select count(distinct trace_id) from ev where day >= p.starts and surface = 'job'))))
      from period p),
    'daily', (select jsonb_agg(jsonb_build_object(
        'day', d.day,
        'requests', coalesce((select sum(requests) from req where req.day = d.day), 0),
        'credits', coalesce((select sum(credits_spent) from req where req.day = d.day), 0),
        'tokens', coalesce((select sum(tokens) from ev where ev.day = d.day), 0)) order by d.day)
      from (select generate_series(v_since, v_today, interval '1 day')::date as day) d),
    'by_model', coalesce((select jsonb_agg(jsonb_build_object('model_id', r.model_id, 'name', coalesce(m.name, r.model_id),
        'requests', r.requests, 'credits', r.credits) order by r.requests desc)
      from (select model_id, sum(requests) as requests, sum(credits_spent) as credits from req where day >= v_month group by model_id) r
      left join aro_models m on m.id = r.model_id), '[]'::jsonb),
    'jobs', jsonb_build_object(
      'completed', (select count(*) from aro_jobs where user_id = p_user and state = 'completed' and created_at >= (v_month::timestamp at time zone 'utc')),
      'credits', coalesce((select sum(charged_credits) from aro_jobs where user_id = p_user and created_at >= (v_month::timestamp at time zone 'utc')), 0)),
    'ledger', coalesce((select jsonb_agg(jsonb_build_object('delta', l.delta, 'reason', l.reason, 'model_id', l.model_id, 'at', l.created_at) order by l.created_at desc)
      from (select * from aro_credit_ledger where user_id = p_user order by created_at desc limit 15) l), '[]'::jsonb)
  ) into v_out;
  return v_out;
end $$;

revoke all on function public.aro_user_usage(text, integer) from public, anon, authenticated;
grant execute on function public.aro_user_usage(text, integer) to service_role;
