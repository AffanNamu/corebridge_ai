-- Live browser take-over (platform stage 8, docs/ARO_SKILLS_PLATFORM.md; code: _shared/browser/control.ts).
--
-- Who has a browser task's browser: ARO, the user, or nobody (paused). ARO takes no page action unless it has
-- control; the user's taps and typing reach the page only while they have it and the task is waiting. Every change is
-- recorded in the activity log by the server. What the user types is never stored: the server wipes each take-over
-- call from the bridge queue as soon as it has its answer (aro_bridge_call_forget).

create table if not exists public.aro_browser_control (
  job_id     uuid primary key references public.aro_jobs(id) on delete cascade,
  user_id    text not null check (length(user_id) between 1 and 128),
  owner      text not null default 'aro' check (owner in ('aro', 'user', 'paused')),
  since      timestamptz not null default now(),
  inputs     integer not null default 0 check (inputs >= 0),
  changes    integer not null default 0 check (changes >= 0),
  updated_at timestamptz not null default now()
);
create index if not exists aro_browser_control_user on public.aro_browser_control (user_id);
alter table public.aro_browser_control enable row level security;

-- { owner, since, inputs, changes }: 'aro' when the task has no row yet.
create or replace function public.aro_browser_control_get(p_user text, p_job uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(
    (select jsonb_build_object('owner', owner, 'since', since, 'inputs', inputs, 'changes', changes)
       from aro_browser_control where job_id = p_job and user_id = p_user),
    jsonb_build_object('owner', 'aro', 'since', null, 'inputs', 0, 'changes', 0))
$$;

-- Hands control to p_owner. Only the user's own browser task that hasn't finished; at most 500 changes per task.
-- Taking control starts the input count again. Returns { owner, before, inputs (during the control that just ended),
-- state } or { error }.
create or replace function public.aro_browser_control_set(p_user text, p_job uuid, p_owner text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  j aro_jobs;
  c aro_browser_control;
  v_before text;
begin
  if p_owner is null or p_owner not in ('aro', 'user', 'paused') then return jsonb_build_object('error', 'Choose aro, user or paused.'); end if;
  select * into j from aro_jobs where id = p_job and user_id = p_user for update;
  if j.id is null or j.engine <> 'browser.task' then return jsonb_build_object('error', 'Browser task not found.'); end if;
  if j.state in ('completed', 'failed', 'cancelled') then return jsonb_build_object('error', 'This task has finished.'); end if;
  select * into c from aro_browser_control where job_id = p_job;
  v_before := coalesce(c.owner, 'aro');
  if c.job_id is not null and c.changes >= 500 then return jsonb_build_object('error', 'Control changed too many times on this task.'); end if;
  insert into aro_browser_control (job_id, user_id, owner, changes) values (p_job, p_user, p_owner, 1)
  on conflict (job_id) do update set
    owner = excluded.owner,
    since = case when aro_browser_control.owner = excluded.owner then aro_browser_control.since else now() end,
    changes = aro_browser_control.changes + case when aro_browser_control.owner = excluded.owner then 0 else 1 end,
    inputs = case when excluded.owner = 'user' and aro_browser_control.owner <> 'user' then 0 else aro_browser_control.inputs end,
    updated_at = now();
  return jsonb_build_object('owner', p_owner, 'before', v_before, 'inputs', coalesce(c.inputs, 0), 'state', j.state);
end $$;

-- Before each take-over input: the user must have control and the task must be waiting (ARO isn't mid-step).
-- Counts the input (at most 5,000 per task) unless p_count is false (a fresh picture only). Returns { ok, owner, state, where, cloud_bridge } or { error }.
create or replace function public.aro_browser_control_input(p_user text, p_job uuid, p_count boolean default true)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  j aro_jobs;
  c aro_browser_control;
begin
  select * into j from aro_jobs where id = p_job and user_id = p_user;
  if j.id is null or j.engine <> 'browser.task' then return jsonb_build_object('error', 'Browser task not found.'); end if;
  select * into c from aro_browser_control where job_id = p_job for update;
  if c.job_id is null or c.owner <> 'user' then return jsonb_build_object('error', 'Take control first.'); end if;
  if j.state <> 'waiting_for_user_approval' then
    return jsonb_build_object('error', 'ARO is finishing its step. Try again in a moment.', 'state', j.state);
  end if;
  if p_count then
    if c.inputs >= 5000 then return jsonb_build_object('error', 'That is the most input one task can take.'); end if;
    update aro_browser_control set inputs = inputs + 1, updated_at = now() where job_id = p_job;
  end if;
  return jsonb_build_object('ok', true, 'owner', c.owner, 'state', j.state,
    'where', coalesce(j.input->>'where', 'computer'), 'cloud_bridge', j.step_state->'cloud'->>'bridge');
end $$;

-- Wipes a finished take-over call (what was typed, and the picture) from the bridge queue. Only the user's own call
-- of the bridge's take-over tool.
create or replace function public.aro_bridge_call_forget(p_user text, p_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  update aro_bridge_calls set args = '{"forgotten":true}'::jsonb, result = null
   where id = p_id and user_id = p_user and tool = 'aro_user_input';
  get diagnostics v_n = row_count;
  return v_n > 0;
end $$;

revoke all on table public.aro_browser_control from public, anon, authenticated;
revoke execute on function public.aro_browser_control_get(text, uuid) from public, anon, authenticated;
revoke execute on function public.aro_browser_control_set(text, uuid, text) from public, anon, authenticated;
revoke execute on function public.aro_browser_control_input(text, uuid, boolean) from public, anon, authenticated;
revoke execute on function public.aro_bridge_call_forget(text, uuid) from public, anon, authenticated;
grant execute on function public.aro_browser_control_get(text, uuid) to service_role;
grant execute on function public.aro_browser_control_set(text, uuid, text) to service_role;
grant execute on function public.aro_browser_control_input(text, uuid, boolean) to service_role;
grant execute on function public.aro_bridge_call_forget(text, uuid) to service_role;

-- Account deletion covers the new table (the list is otherwise unchanged).
create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
    'aro_browser_control',
    'aro_browser_sites',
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
