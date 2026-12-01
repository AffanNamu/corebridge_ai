-- Token allowances instead of request counts (Free), and no limits for admins.
--
-- A plan can cap ARO tokens per rolling window (it starts with the first request and refreshes
-- `window_hours` later), per UTC day and per calendar month, cap ARO Code tasks running at once,
-- and cap the context window. NULL = no cap. Only ARO's own models count: requests paid with the
-- user's own key (Claude, ChatGPT, Gemini, Qwen) never use the allowance. Cached answers are free.
-- Admins (ADMIN_UIDS, checked in the Edge Functions) skip every check here.

alter table public.aro_plans
  add column if not exists window_hours          integer check (window_hours between 1 and 168),
  add column if not exists window_input_tokens   bigint  check (window_input_tokens > 0),
  add column if not exists window_output_tokens  bigint  check (window_output_tokens > 0),
  add column if not exists window_total_tokens   bigint  check (window_total_tokens > 0),
  add column if not exists daily_tokens          bigint  check (daily_tokens > 0),
  add column if not exists monthly_tokens        bigint  check (monthly_tokens > 0),
  add column if not exists max_concurrent_agents integer check (max_concurrent_agents > 0),
  add column if not exists context_tokens        integer check (context_tokens >= 2048);

-- Free: 1.5M input + 0.5M output (2M total) every 3 hours, 8M a day, 60M a month, 2 agents, 128K context.
update public.aro_plans set
  window_hours = 3, window_input_tokens = 1500000, window_output_tokens = 500000, window_total_tokens = 2000000,
  daily_tokens = 8000000, monthly_tokens = 60000000, max_concurrent_agents = 2, context_tokens = 128000,
  max_output_tokens = greatest(max_output_tokens, 4096)
 where id = 'free';
-- Free users get tokens, not a number of requests: no daily request cap on the models in their plan.
update public.aro_plan_models set daily_limit = null where plan_id = 'free';

-- Running totals per user: the current window, day and month.
create table if not exists public.aro_token_counters (
  user_id       text not null,
  period        text not null check (period in ('window', 'day', 'month')),
  period_start  timestamptz not null,
  input_tokens  bigint not null default 0,
  output_tokens bigint not null default 0,
  primary key (user_id, period)
);
alter table public.aro_token_counters enable row level security;
revoke all on table public.aro_token_counters from anon, authenticated;
grant all on table public.aro_token_counters to service_role;

-- When the current period started (window: null = no window running; it starts on the next request).
create or replace function public.aro_period_start(p_period text, p_stored timestamptz, p_window_hours integer)
returns timestamptz language sql stable as $$
  select case p_period
    when 'day' then date_trunc('day', now() at time zone 'utc') at time zone 'utc'
    when 'month' then date_trunc('month', now() at time zone 'utc') at time zone 'utc'
    else case when p_stored is not null and p_stored + make_interval(hours => coalesce(p_window_hours, 3)) > now() then p_stored end
  end
$$;

-- Counts ARO tokens as usage is logged (aro_log_usage inserts the events).
create or replace function public.aro_count_tokens()
returns trigger language plpgsql set search_path = public as $$
declare
  v_hours integer;
  p text;
  v_row aro_token_counters;
  v_start timestamptz;
begin
  if new.provider <> 'aro' or new.status = 'cache_hit' or (new.input_tokens = 0 and new.output_tokens = 0) then
    return new;
  end if;
  select window_hours into v_hours from aro_plans where id = aro_current_plan(new.user_id);
  foreach p in array array['window', 'day', 'month'] loop
    select * into v_row from aro_token_counters where user_id = new.user_id and period = p for update;
    v_start := aro_period_start(p, v_row.period_start, v_hours);
    if v_row.user_id is null then
      insert into aro_token_counters (user_id, period, period_start, input_tokens, output_tokens)
      values (new.user_id, p, coalesce(v_start, now()), new.input_tokens, new.output_tokens);
    elsif v_start is null or v_start <> v_row.period_start then
      -- The period ended: start a new one with this request.
      update aro_token_counters set period_start = coalesce(v_start, now()), input_tokens = new.input_tokens, output_tokens = new.output_tokens
       where user_id = new.user_id and period = p;
    else
      update aro_token_counters set input_tokens = input_tokens + new.input_tokens, output_tokens = output_tokens + new.output_tokens
       where user_id = new.user_id and period = p;
    end if;
  end loop;
  return new;
end $$;

drop trigger if exists aro_count_tokens on public.aro_usage_events;
create trigger aro_count_tokens after insert on public.aro_usage_events
  for each row execute function public.aro_count_tokens();

-- The user's allowance right now: what is used and left in each period, and whether a new ARO
-- request may start. Read-only. Used by the Edge Functions before each ARO request and by the usage page.
create or replace function public.aro_token_check(p_user text)
returns jsonb language plpgsql stable set search_path = public as $$
declare
  v_plan aro_plans;
  w aro_token_counters; d aro_token_counters; m aro_token_counters;
  w_in bigint := 0; w_out bigint := 0; d_tot bigint := 0; m_tot bigint := 0;
  w_reset timestamptz;
  v_block text;
  v_reset timestamptz;
begin
  select * into v_plan from aro_plans where id = aro_current_plan(p_user);
  select * into w from aro_token_counters where user_id = p_user and period = 'window';
  select * into d from aro_token_counters where user_id = p_user and period = 'day';
  select * into m from aro_token_counters where user_id = p_user and period = 'month';
  if w.user_id is not null and aro_period_start('window', w.period_start, v_plan.window_hours) = w.period_start then
    w_in := w.input_tokens; w_out := w.output_tokens;
    w_reset := w.period_start + make_interval(hours => coalesce(v_plan.window_hours, 3));
  end if;
  if d.user_id is not null and d.period_start = aro_period_start('day', null, null) then d_tot := d.input_tokens + d.output_tokens; end if;
  if m.user_id is not null and m.period_start = aro_period_start('month', null, null) then m_tot := m.input_tokens + m.output_tokens; end if;

  if v_plan.monthly_tokens is not null and m_tot >= v_plan.monthly_tokens then
    v_block := 'month'; v_reset := (date_trunc('month', now() at time zone 'utc') + interval '1 month') at time zone 'utc';
  elsif v_plan.daily_tokens is not null and d_tot >= v_plan.daily_tokens then
    v_block := 'day'; v_reset := (date_trunc('day', now() at time zone 'utc') + interval '1 day') at time zone 'utc';
  elsif (v_plan.window_total_tokens is not null and w_in + w_out >= v_plan.window_total_tokens)
     or (v_plan.window_input_tokens is not null and w_in >= v_plan.window_input_tokens)
     or (v_plan.window_output_tokens is not null and w_out >= v_plan.window_output_tokens) then
    v_block := 'window'; v_reset := w_reset;
  end if;

  return jsonb_build_object(
    'allowed', v_block is null,
    'reason', case when v_block is not null then 'tokens_exhausted' end,
    'period', v_block,
    'resets_at', v_reset,
    'retry_after_s', case when v_reset is not null then greatest(1, ceil(extract(epoch from v_reset - now())))::integer end,
    'plan', v_plan.id,
    'context_tokens', v_plan.context_tokens,
    'max_concurrent_agents', v_plan.max_concurrent_agents,
    'window', jsonb_build_object('hours', v_plan.window_hours, 'input_used', w_in, 'output_used', w_out,
      'input_limit', v_plan.window_input_tokens, 'output_limit', v_plan.window_output_tokens,
      'total_limit', v_plan.window_total_tokens, 'resets_at', w_reset),
    'day', jsonb_build_object('used', d_tot, 'limit', v_plan.daily_tokens),
    'month', jsonb_build_object('used', m_tot, 'limit', v_plan.monthly_tokens));
end $$;

-- ARO Code tasks running at once: a slot per running request, released when it ends
-- (or expires, if the request was cut off).
create table if not exists public.aro_agent_leases (
  id         uuid primary key default gen_random_uuid(),
  user_id    text not null,
  expires_at timestamptz not null
);
create index if not exists aro_agent_leases_user on public.aro_agent_leases (user_id, expires_at);
alter table public.aro_agent_leases enable row level security;
revoke all on table public.aro_agent_leases from anon, authenticated;
grant all on table public.aro_agent_leases to service_role;

create or replace function public.aro_agent_lease_acquire(p_user text, p_max integer, p_seconds integer default 600)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_active integer;
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtext('aro_agent_lease:' || p_user));
  delete from aro_agent_leases where user_id = p_user and expires_at < now();
  select count(*) into v_active from aro_agent_leases where user_id = p_user;
  if p_max is not null and v_active >= p_max then
    return jsonb_build_object('ok', false, 'active', v_active, 'max', p_max);
  end if;
  insert into aro_agent_leases (user_id, expires_at) values (p_user, now() + make_interval(secs => least(greatest(p_seconds, 60), 3600)))
  returning id into v_id;
  return jsonb_build_object('ok', true, 'lease', v_id, 'active', v_active + 1, 'max', p_max);
end $$;

create or replace function public.aro_agent_lease_release(p_lease uuid)
returns void language sql set search_path = public as $$
  delete from aro_agent_leases where id = p_lease
$$;

-- Admins: the model's details and a request counted for the stats, without any plan check.
create or replace function public.aro_admin_authorize(p_user text, p_model text)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_model aro_models;
  v_today date := (now() at time zone 'utc')::date;
begin
  select * into v_model from aro_models where id = p_model;
  if not found then return jsonb_build_object('allowed', false, 'reason', 'unknown_model'); end if;
  if v_model.status in ('planned', 'disabled') then
    return jsonb_build_object('allowed', false, 'reason', 'model_unavailable', 'plan', 'admin');
  end if;
  insert into aro_usage_daily (user_id, model_id, day, requests) values (p_user, p_model, v_today, 1)
  on conflict (user_id, model_id, day) do update set requests = aro_usage_daily.requests + 1;
  return jsonb_build_object('allowed', true, 'via', 'admin', 'plan', 'admin', 'limit', null, 'remaining', null,
    'model', jsonb_build_object('id', v_model.id, 'name', v_model.name, 'status', v_model.status, 'served_name', v_model.served_name,
      'endpoint', v_model.endpoint, 'system_prompt', v_model.system_prompt, 'credit_cost', v_model.credit_cost));
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'aro_period_start(text, timestamptz, integer)', 'aro_count_tokens()', 'aro_token_check(text)',
    'aro_agent_lease_acquire(text, integer, integer)', 'aro_agent_lease_release(uuid)', 'aro_admin_authorize(text, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
