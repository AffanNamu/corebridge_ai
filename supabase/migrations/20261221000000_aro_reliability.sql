-- Reliability and security for background work (docs/RELIABILITY_AND_SECURITY.md).
--
-- 1. Audit log: important actions (a build started, a key stored, used or deleted, an answer or approval, a commit,
--    a pull request, a blocked GitHub action, a cancellation), kept per user, readable by that user only.
-- 2. Idempotency: a request sent twice with the same key (a double tap, a retry after a lost connection) returns
--    the first result instead of starting the work, or charging for it, again.
-- 3. Fair, isolated execution: one user can have at most 3 jobs running at the same moment, so nobody's work waits
--    behind another user's queue.
-- 4. Cancellation checks and per-build cost read by the server while a build runs.

-- ------------------------------------------------------------------ audit log

create table public.aro_audit_log (
  id         bigint generated always as identity primary key,
  user_id    text not null,
  actor      text not null check (actor in ('user', 'aro', 'system')),
  action     text not null check (action ~ '^[a-z_]+\.[a-z_]+$'),
  job_id     uuid,
  target     text,
  detail     jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index aro_audit_log_user on public.aro_audit_log (user_id, created_at desc);
create index aro_audit_log_job on public.aro_audit_log (job_id, id) where job_id is not null;
alter table public.aro_audit_log enable row level security;
revoke all on table public.aro_audit_log from anon, authenticated;
grant all on table public.aro_audit_log to service_role;

-- Records an action. Never more than 2 KB of detail; secrets are never passed here.
create or replace function public.aro_audit_add(p_user text, p_actor text, p_action text, p_job uuid default null, p_target text default null, p_detail jsonb default '{}'::jsonb)
returns void language plpgsql set search_path = public as $$
begin
  insert into aro_audit_log (user_id, actor, action, job_id, target, detail)
  values (p_user, p_actor, p_action, p_job, left(p_target, 300),
          case when length(coalesce(p_detail, '{}'::jsonb)::text) > 2000 then jsonb_build_object('note', 'detail too long') else coalesce(p_detail, '{}'::jsonb) end);
  -- Kept a year.
  if random() < 0.001 then delete from aro_audit_log where created_at < now() - interval '365 days'; end if;
end $$;

-- p_filter: { job_id?, limit? (1..200) }
create or replace function public.aro_audit_list(p_user text, p_filter jsonb default '{}'::jsonb)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('at', a.created_at, 'actor', a.actor, 'action', a.action, 'job_id', a.job_id,
                                               'target', a.target, 'detail', a.detail) order by a.id desc), '[]'::jsonb)
    from (select * from aro_audit_log
           where user_id = p_user
             and (nullif(p_filter->>'job_id', '') is null or job_id = (p_filter->>'job_id')::uuid)
           order by id desc
           limit least(greatest(coalesce((p_filter->>'limit')::integer, 50), 1), 200)) a
$$;

-- Keys are audited by the database itself, so no code path can store or drop one unrecorded.
create or replace function public.aro_job_secrets_audit()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform aro_audit_add(new.user_id, 'system', 'secret.stored', new.job_id, 'GitHub token', jsonb_build_object('encrypted', true));
    return new;
  end if;
  perform aro_audit_add(old.user_id, 'system', 'secret.deleted', old.job_id, 'GitHub token', '{}'::jsonb);
  return old;
end $$;
drop trigger if exists aro_job_secrets_audit on public.aro_job_secrets;
create trigger aro_job_secrets_audit after insert or delete on public.aro_job_secrets
  for each row execute function public.aro_job_secrets_audit();

-- ------------------------------------------------------------------ idempotency

create table public.aro_job_requests (
  user_id    text not null,
  key        text not null check (key ~ '^[A-Za-z0-9_-]{8,100}$'),
  plan_id    uuid not null references public.aro_job_plans (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, key)
);
alter table public.aro_job_requests enable row level security;
revoke all on table public.aro_job_requests from anon, authenticated;
grant all on table public.aro_job_requests to service_role;

-- The plan an earlier request with this key made, or null.
create or replace function public.aro_job_request_get(p_user text, p_key text)
returns jsonb language sql stable set search_path = public as $$
  select aro_job_plan_json(p) from aro_job_requests r join aro_job_plans p on p.id = r.plan_id
   where r.user_id = p_user and r.key = p_key and r.created_at > now() - interval '7 days'
$$;

-- aro_job_plan_create, once per (user, key): a second call returns the first plan with replayed = true.
-- Concurrent calls with the same key wait for each other (advisory lock), so only one plan is ever made.
create or replace function public.aro_job_plan_create_once(p_user text, p_key text, p_plan jsonb, p_approve boolean default false)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_prev jsonb;
  v_out jsonb;
begin
  if p_key is null then return aro_job_plan_create(p_user, p_plan, p_approve); end if;
  if p_key !~ '^[A-Za-z0-9_-]{8,100}$' then return jsonb_build_object('error', 'Invalid request id.'); end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user || '/' || p_key, 7));
  delete from aro_job_requests where user_id = p_user and key = p_key and created_at <= now() - interval '7 days';
  v_prev := aro_job_request_get(p_user, p_key);
  if v_prev is not null then return jsonb_build_object('plan', v_prev, 'replayed', true); end if;
  v_out := aro_job_plan_create(p_user, p_plan, p_approve);
  if v_out ? 'plan' then
    insert into aro_job_requests (user_id, key, plan_id) values (p_user, p_key, (v_out->'plan'->>'id')::uuid);
  end if;
  if random() < 0.01 then delete from aro_job_requests where created_at < now() - interval '7 days'; end if;
  return v_out;
end $$;

-- ------------------------------------------------------------------ fair, isolated execution

-- As before, plus: a user's jobs are only claimed while fewer than 3 of that user's jobs hold a live lease.
create or replace function public.aro_job_claim(p_job uuid default null, p_lease_seconds integer default 150)
returns jsonb language plpgsql set search_path = public as $$
declare
  j aro_jobs;
  v_token uuid := gen_random_uuid();
begin
  loop
    select * into j from aro_jobs x
     where (p_job is null or x.id = p_job)
       and (x.state = 'queued' or (x.state in ('planning', 'running', 'processing', 'reviewing') and (x.lease_until is null or x.lease_until < now())))
       and (select count(*) from aro_jobs y where y.user_id = x.user_id and y.id <> x.id and y.lease_until > now()
              and y.state in ('planning', 'running', 'processing', 'reviewing')) < 3
     order by x.seq limit 1
     for update skip locked;
    if j.id is null then return null; end if;
    if j.attempt >= j.max_attempts then
      perform aro_job_end(j.id, 'failed', coalesce(j.error_message, 'It stopped working several times in a row.'));
      if p_job is not null then return null; end if;
      continue;
    end if;
    exit;
  end loop;
  if j.state = 'queued' then perform aro_job_move(j.id, 'running', case when j.attempt > 0 then 'Trying again.' else 'Started.' end); end if;
  update aro_jobs set attempt = attempt + 1, lease_token = v_token,
         lease_until = now() + make_interval(secs => least(greatest(p_lease_seconds, 30), 900)),
         started_at = coalesce(started_at, now()), updated_at = now()
   where id = j.id returning * into j;
  return aro_job_json(j) || jsonb_build_object('user_id', j.user_id, 'input', j.input, 'step', j.step, 'step_state', j.step_state,
    'lease_token', j.lease_token, 'max_attempts', j.max_attempts, 'sources', aro_job_sources_capped(j));
end $$;

-- Unfinished background builds of a user: in total, and on one repository ("owner/name", any case).
create or replace function public.aro_code_builds_active(p_user text, p_repo text)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'total', count(*),
    'repo', count(*) filter (where lower((input->'repo'->>'owner') || '/' || (input->'repo'->>'name')) = lower(p_repo)))
    from aro_jobs where user_id = p_user and engine = 'code.project' and not aro_job_terminal(state)
$$;

-- ------------------------------------------------------------------ while a build runs

-- The job's state (the build checks it before every GitHub write, so a cancelled build stops pushing).
create or replace function public.aro_job_state(p_job uuid)
returns text language sql stable set search_path = public as $$
  select state from aro_jobs where id = p_job
$$;

-- What a trace (a background build uses its job id) has used so far.
create or replace function public.aro_usage_for_trace(p_user text, p_trace uuid)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('calls', count(*), 'input_tokens', coalesce(sum(input_tokens), 0), 'output_tokens', coalesce(sum(output_tokens), 0),
                            'cached_tokens', coalesce(sum(cached_tokens), 0), 'cost_usd', coalesce(sum(cost_usd), 0)::float8,
                            'errors', count(*) filter (where status = 'error'))
    from aro_usage_events where user_id = p_user and trace_id = p_trace
$$;

-- ------------------------------------------------------------------ account deletion covers the new tables

create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
    'aro_job_secrets', 'aro_job_requests', 'aro_audit_log', 'aro_job_plans', 'aro_jobs', 'aro_asset_links', 'aro_assets', 'aro_projects',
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
    'aro_audit_add(text, text, text, uuid, text, jsonb)', 'aro_audit_list(text, jsonb)', 'aro_job_request_get(text, text)',
    'aro_job_plan_create_once(text, text, jsonb, boolean)', 'aro_code_builds_active(text, text)', 'aro_job_state(uuid)',
    'aro_usage_for_trace(text, uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
