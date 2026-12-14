-- ARO Connect, phase F (docs/ARO_CONNECT.md): official connectors (RunPod, AWS) and money controls.
--
-- Official connectors are API connections whose operations ARO defines in code (way 'official'); the row names the
-- provider in spec.official. Every call of a financial operation is priced first and recorded here; the user can set a
-- daily spending cap (UTC day), checked atomically before the call is sent. A failed call releases its reservation.
-- ARO never retries a billable call on its own.

alter table public.aro_connectors drop constraint if exists aro_connectors_way_check;
alter table public.aro_connectors add constraint aro_connectors_way_check check (way in ('openapi', 'graphql', 'custom', 'official'));

-- What the app lists next to each API connection: official connectors name their provider.
create or replace function public.aro_connector_list(p_user text)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', connection_id, 'way', way, 'source_url', source_url, 'title', title,
    'ops', jsonb_array_length(spec->'ops'), 'auth', spec->'auth'->>'type',
    'via', spec->'custom'->>'via', 'service', spec->'custom'->>'service', 'template', spec->'custom'->>'template',
    'official', spec->'official'->>'provider',
    'updated_at', updated_at) order by updated_at), '[]'::jsonb)
    from aro_connectors where user_id = p_user
$$;

create table if not exists public.aro_spend_limits (
  user_id    text primary key,
  daily_usd  numeric(12, 2) not null check (daily_usd >= 0 and daily_usd <= 1000000),
  updated_at timestamptz not null default now()
);
alter table public.aro_spend_limits enable row level security;
revoke all on table public.aro_spend_limits from anon, authenticated;
grant all on table public.aro_spend_limits to service_role;

create table if not exists public.aro_spend (
  id            uuid primary key default gen_random_uuid(),
  user_id       text not null,
  day           date not null default (now() at time zone 'utc')::date,
  connection_id uuid,
  op            text not null check (length(op) <= 200),
  -- ARO's estimate before the call; null when ARO couldn't tell (allowed only without a cap).
  amount_usd    numeric(12, 4) check (amount_usd is null or amount_usd >= 0),
  label         text not null default '' check (length(label) <= 300),
  -- reserved: counted, call in flight; done: the call went through; released: the call failed and is not counted.
  status        text not null default 'reserved' check (status in ('reserved', 'done', 'released')),
  created_at    timestamptz not null default now()
);
create index if not exists aro_spend_user_day on public.aro_spend (user_id, day);
alter table public.aro_spend enable row level security;
revoke all on table public.aro_spend from anon, authenticated;
grant all on table public.aro_spend to service_role;

-- What counts against today's cap: every estimate not released.
create or replace function public.aro_spend_today(p_user text)
returns numeric language sql stable set search_path = public as $$
  select coalesce(sum(amount_usd), 0) from aro_spend
   where user_id = p_user and day = (now() at time zone 'utc')::date and status <> 'released'
$$;

-- The cap (null when none), what is spent today, and the latest entries.
create or replace function public.aro_spend_status(p_user text)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'cap', (select daily_usd from aro_spend_limits where user_id = p_user),
    'spent_today', aro_spend_today(p_user),
    'day', (now() at time zone 'utc')::date,
    'entries', coalesce((select jsonb_agg(e order by e.created_at desc) from (
      select id, day, connection_id, op, amount_usd, label, status, created_at from aro_spend
       where user_id = p_user order by created_at desc limit 50) e), '[]'::jsonb))
$$;

-- Sets the daily cap; null removes it.
create or replace function public.aro_spend_limit_set(p_user text, p_daily numeric)
returns jsonb language plpgsql set search_path = public as $$
begin
  if p_daily is null then
    delete from aro_spend_limits where user_id = p_user;
  else
    if p_daily < 0 or p_daily > 1000000 then raise exception 'invalid cap'; end if;
    insert into aro_spend_limits (user_id, daily_usd) values (p_user, round(p_daily, 2))
    on conflict (user_id) do update set daily_usd = excluded.daily_usd, updated_at = now();
  end if;
  return aro_spend_status(p_user);
end $$;

-- Reserves an estimate against today's cap, one call at a time per user. Refuses when the estimate would pass the cap,
-- or when there is a cap and ARO can't tell what the call costs.
create or replace function public.aro_spend_reserve(p_user text, p_connection uuid, p_op text, p_amount numeric, p_label text)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_cap numeric;
  v_spent numeric;
  v_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('aro_spend:' || p_user, 0));
  select daily_usd into v_cap from aro_spend_limits where user_id = p_user;
  v_spent := aro_spend_today(p_user);
  if p_amount is not null and p_amount < 0 then raise exception 'invalid amount'; end if;
  if v_cap is not null and p_amount is null then
    return jsonb_build_object('ok', false, 'reason', 'unknown', 'cap', v_cap, 'spent', v_spent);
  end if;
  if v_cap is not null and v_spent + p_amount > v_cap then
    return jsonb_build_object('ok', false, 'reason', 'cap', 'cap', v_cap, 'spent', v_spent);
  end if;
  insert into aro_spend (user_id, connection_id, op, amount_usd, label)
  values (p_user, p_connection, left(p_op, 200), p_amount, left(coalesce(p_label, ''), 300))
  returning id into v_id;
  return jsonb_build_object('ok', true, 'id', v_id, 'cap', v_cap, 'spent', v_spent + coalesce(p_amount, 0));
end $$;

-- After the call: 'done' when it went through, 'released' when it failed (no longer counted).
create or replace function public.aro_spend_finish(p_user text, p_id uuid, p_ok boolean)
returns boolean language sql set search_path = public as $$
  update aro_spend set status = case when p_ok then 'done' else 'released' end
   where id = p_id and user_id = p_user and status = 'reserved'
  returning true
$$;

create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
    'aro_spend', 'aro_spend_limits',
    'aro_oauth_states', 'aro_connector_ops', 'aro_connectors',
    'aro_job_secrets', 'aro_connections', 'aro_job_requests', 'aro_audit_log', 'aro_job_plans', 'aro_jobs', 'aro_asset_links', 'aro_assets', 'aro_projects',
    'aro_memories', 'aro_memory_settings', 'aro_conversation_summaries', 'aro_kb_documents', 'aro_kb_chunks',
    'aro_agent_checkpoints', 'aro_agent_episodes', 'aro_agent_leases',
    'aro_api_keys', 'aro_token_counters', 'aro_rate_counters',
    'aro_usage_events', 'aro_usage_daily', 'aro_credit_ledger', 'aro_credit_balances',
    'aro_user_plans', 'aro_user_model_grants', 'aro_terms_acceptances', 'aro_contact_messages',
    'aro_bridge_calls', 'aro_bridge_pairings', 'aro_bridges'
  ]
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'aro_connector_list(text)', 'aro_spend_today(text)', 'aro_spend_status(text)', 'aro_spend_limit_set(text, numeric)',
    'aro_spend_reserve(text, uuid, text, numeric, text)', 'aro_spend_finish(text, uuid, boolean)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
