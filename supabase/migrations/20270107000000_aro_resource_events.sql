-- What tool calls use, separate from model tokens (docs/ARO_SKILLS_PLATFORM.md, stage 4 and section 8.1).
--
-- runTool (_shared/registry/executor.ts) reports one meter event per call that ran. ARO Code and Workspace collect them
-- during a request and write them here in one call when it ends (_shared/metering.ts). aro_usage_events stays for model
-- calls; the trace id joins the two, so a task's cost is the sum of both.
--
-- This stores what was used. It does not charge anything: prices stay in engines.cost_model and the existing credit
-- functions. Rows older than 180 days are removed by aro_resource_events_prune.

create table if not exists public.aro_resource_events (
  id          bigint generated always as identity primary key,
  user_id     text not null check (user_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  trace_id    text check (trace_id is null or length(trace_id) <= 64),
  surface     text not null check (surface in ('chat', 'code', 'studio', 'jobs')),
  tool        text not null check (length(tool) between 1 and 128),
  kind        text not null check (kind in ('tool_call', 'sandbox_seconds', 'browser_seconds', 'gpu_seconds', 'bridge_call',
                                            'service_call', 'search_request', 'web_fetch')),
  quantity    numeric not null check (quantity >= 0),
  permission  text not null check (permission in ('read', 'write', 'admin', 'destructive', 'financial')),
  ok          boolean not null,
  ms          integer not null check (ms >= 0),
  chars       integer not null check (chars >= 0),
  capped      boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists aro_resource_events_user on public.aro_resource_events (user_id, created_at desc);
create index if not exists aro_resource_events_trace on public.aro_resource_events (trace_id) where trace_id is not null;

alter table public.aro_resource_events enable row level security;
revoke all on table public.aro_resource_events from anon, authenticated;
grant all on table public.aro_resource_events to service_role;

-- Adds a request's events (at most 500; the rest are dropped). Returns how many were stored.
create or replace function public.aro_resource_events_add(p_user text, p_trace text, p_events jsonb)
returns integer language plpgsql set search_path = public as $$
declare n integer;
begin
  if jsonb_typeof(p_events) <> 'array' then return 0; end if;
  insert into aro_resource_events (user_id, trace_id, surface, tool, kind, quantity, permission, ok, ms, chars, capped)
  select p_user, left(p_trace, 64), e->>'surface', left(e->>'tool', 128), e->>'kind', greatest((e->>'quantity')::numeric, 0),
         e->>'permission', coalesce((e->>'ok')::boolean, false), greatest(coalesce((e->>'ms')::integer, 0), 0),
         greatest(coalesce((e->>'chars')::integer, 0), 0), coalesce((e->>'capped')::boolean, false)
    from (select value as e from jsonb_array_elements(p_events) limit 500) s;
  get diagnostics n = row_count;
  return n;
end $$;

-- The user's use over the last p_days days (1 to 365), by kind and by tool.
create or replace function public.aro_resource_usage(p_user text, p_days integer)
returns jsonb language sql stable set search_path = public as $$
  with recent as (
    select * from aro_resource_events
     where user_id = p_user and created_at > now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 365))
  )
  select jsonb_build_object(
    'days', least(greatest(coalesce(p_days, 30), 1), 365),
    'calls', (select count(*) from recent),
    'failed', (select count(*) from recent where not ok),
    'by_kind', coalesce((select jsonb_object_agg(kind, q) from (select kind, round(sum(quantity), 1) as q from recent group by kind) k), '{}'::jsonb),
    'top_tools', coalesce((select jsonb_agg(jsonb_build_object('tool', tool, 'calls', c, 'seconds', s) order by c desc)
                             from (select tool, count(*) as c, round(sum(ms) / 1000.0, 1) as s from recent
                                    group by tool order by count(*) desc limit 10) t), '[]'::jsonb)
  )
$$;

-- One request's events, for its own summary (the user's only).
create or replace function public.aro_resource_trace(p_user text, p_trace text)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'calls', count(*),
    'seconds', round(coalesce(sum(ms), 0) / 1000.0, 1),
    'chars', coalesce(sum(chars), 0),
    'capped', count(*) filter (where capped),
    'by_kind', coalesce((select jsonb_object_agg(kind, q) from (select kind, round(sum(quantity), 1) as q
                           from aro_resource_events where user_id = p_user and trace_id = p_trace group by kind) k), '{}'::jsonb)
  )
  from aro_resource_events where user_id = p_user and trace_id = p_trace
$$;

create or replace function public.aro_resource_events_prune()
returns integer language plpgsql set search_path = public as $$
declare n integer;
begin
  delete from aro_resource_events where created_at < now() - interval '180 days';
  get diagnostics n = row_count;
  return n;
end $$;

do $$
declare f text;
begin
  foreach f in array array['aro_resource_events_add(text, text, jsonb)', 'aro_resource_usage(text, integer)',
                           'aro_resource_trace(text, text)', 'aro_resource_events_prune()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- Deleting an account deletes its usage rows too.
create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
    'aro_resource_events',
    'aro_provider_keys',
    'aro_env_installs',
    'aro_connect_activity', 'aro_connect_holds',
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
