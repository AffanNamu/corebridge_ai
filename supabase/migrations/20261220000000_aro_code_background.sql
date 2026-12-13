-- ARO Code background builds (aro-jobs/code_engine.ts, docs/ARO_CODE_BACKGROUND.md).
--
-- 1. A job can pause for the user: the engine moves it to waiting_for_user_approval with the question in its output;
--    the user answers through aro_job_reply, which queues it again. (The same state as a plan waiting for approval, so
--    older apps show it as "Waiting for your approval"; a plan's jobs are told apart by their plan being approved.)
-- 2. Engines may publish live output while they run (aro_job_progress / aro_job_wait take an optional output).
-- 3. The user's GitHub token for a background build is kept encrypted (AES-GCM, key in the Supabase secret
--    ARO_SECRETS_KEY) in aro_job_secrets, readable only by the server, and deleted as soon as the job ends.

-- ------------------------------------------------------------------ secrets

create table public.aro_job_secrets (
  job_id     uuid primary key references public.aro_jobs (id) on delete cascade,
  user_id    text not null,
  sealed     text not null check (length(sealed) <= 4000),
  created_at timestamptz not null default now()
);
alter table public.aro_job_secrets enable row level security;
revoke all on table public.aro_job_secrets from anon, authenticated;
grant all on table public.aro_job_secrets to service_role;

-- Saves the sealed secret for a job of p_user that hasn't finished. Returns false otherwise.
create or replace function public.aro_job_secret_put(p_user text, p_job uuid, p_sealed text)
returns boolean language plpgsql set search_path = public as $$
begin
  if not exists (select 1 from aro_jobs where id = p_job and user_id = p_user and not aro_job_terminal(state)) then return false; end if;
  insert into aro_job_secrets (job_id, user_id, sealed) values (p_job, p_user, p_sealed)
    on conflict (job_id) do update set sealed = excluded.sealed, created_at = now();
  return true;
end $$;

create or replace function public.aro_job_secret_get(p_job uuid)
returns text language sql stable set search_path = public as $$
  select s.sealed from aro_job_secrets s join aro_jobs j on j.id = s.job_id
   where s.job_id = p_job and not aro_job_terminal(j.state)
$$;

-- A finished, failed or cancelled job keeps no secret.
create or replace function public.aro_job_secrets_forget()
returns trigger language plpgsql set search_path = public as $$
begin
  if aro_job_terminal(new.state) then delete from aro_job_secrets where job_id = new.id; end if;
  return new;
end $$;
drop trigger if exists aro_jobs_forget_secrets on public.aro_jobs;
create trigger aro_jobs_forget_secrets after update of state on public.aro_jobs
  for each row when (new.state in ('completed', 'failed', 'cancelled')) execute function public.aro_job_secrets_forget();

-- Deleting an account removes its build secrets too (before its jobs).
create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
    'aro_job_secrets', 'aro_job_plans', 'aro_jobs', 'aro_asset_links', 'aro_assets', 'aro_projects',
    'aro_memories', 'aro_memory_settings', 'aro_conversation_summaries', 'aro_kb_documents', 'aro_kb_chunks',
    'aro_agent_checkpoints', 'aro_agent_episodes', 'aro_agent_leases',
    'aro_api_keys', 'aro_token_counters', 'aro_rate_counters',
    'aro_usage_events', 'aro_usage_daily', 'aro_credit_ledger', 'aro_credit_balances',
    'aro_user_plans', 'aro_user_model_grants', 'aro_terms_acceptances', 'aro_contact_messages',
    'aro_bridge_calls', 'aro_bridge_pairings', 'aro_bridges'
  ]
$$;

-- ------------------------------------------------------------------ waiting for the user

-- Running jobs may now pause for the user (waiting_for_user_approval), and a waiting job can end as failed.
create or replace function public.aro_job_allowed(p_from text, p_to text)
returns boolean language sql immutable set search_path = public as $$
  select case p_from
    when 'waiting_for_user_approval' then p_to in ('queued', 'waiting_for_dependency', 'cancelled', 'failed')
    when 'waiting_for_dependency' then p_to in ('queued', 'failed', 'cancelled')
    when 'queued' then p_to in ('planning', 'running', 'failed', 'cancelled')
    when 'planning' then p_to in ('running', 'processing', 'reviewing', 'completed', 'queued', 'failed', 'cancelled', 'waiting_for_user_approval')
    when 'running' then p_to in ('planning', 'processing', 'reviewing', 'completed', 'queued', 'failed', 'cancelled', 'waiting_for_user_approval')
    when 'processing' then p_to in ('running', 'reviewing', 'completed', 'queued', 'failed', 'cancelled', 'waiting_for_user_approval')
    when 'reviewing' then p_to in ('running', 'processing', 'completed', 'queued', 'failed', 'cancelled', 'waiting_for_user_approval')
    else false
  end
$$;

-- p_patch may also carry output: what the job shows while it runs (replaced by the final output when it completes).
create or replace function public.aro_job_progress(p_job uuid, p_token uuid, p_patch jsonb, p_lease_seconds integer default 150)
returns boolean language plpgsql set search_path = public as $$
declare j aro_jobs;
begin
  select * into j from aro_jobs where id = p_job and lease_token = p_token for update;
  if j.id is null or aro_job_terminal(j.state) then return false; end if;
  if nullif(p_patch->>'state', '') is not null and p_patch->>'state' <> j.state then
    if aro_job_terminal(p_patch->>'state') or not aro_job_move(p_job, p_patch->>'state', nullif(p_patch->>'stage', '')) then return false; end if;
  end if;
  update aro_jobs set
    stage = coalesce(left(p_patch->>'stage', 200), stage),
    progress = coalesce(least(greatest((p_patch->>'progress')::real, 0), 1), progress),
    step = coalesce(p_patch->>'step', step),
    step_state = coalesce(p_patch->'step_state', step_state),
    output = case when p_patch ? 'output' then p_patch->'output' else output end,
    lease_until = now() + make_interval(secs => least(greatest(p_lease_seconds, 30), 900)),
    updated_at = now()
   where id = p_job;
  return true;
end $$;

-- The running job (holding the lease) pauses until the user answers. Its attempts start again from zero.
create or replace function public.aro_job_wait(p_job uuid, p_token uuid, p_patch jsonb)
returns boolean language plpgsql set search_path = public as $$
declare j aro_jobs;
begin
  select * into j from aro_jobs where id = p_job and lease_token = p_token for update;
  if j.id is null or aro_job_terminal(j.state) then return false; end if;
  if not aro_job_move(p_job, 'waiting_for_user_approval', coalesce(nullif(p_patch->>'stage', ''), 'Waiting for your answer.')) then return false; end if;
  update aro_jobs set
    stage = coalesce(left(p_patch->>'stage', 200), 'Waiting for your answer'),
    progress = coalesce(least(greatest((p_patch->>'progress')::real, 0), 1), progress),
    step = coalesce(p_patch->>'step', step),
    step_state = coalesce(p_patch->'step_state', step_state),
    output = case when p_patch ? 'output' then p_patch->'output' else output end,
    lease_token = null, lease_until = null, attempt = 0, updated_at = now()
   where id = p_job;
  return true;
end $$;

-- The user's answer to a job waiting for them (not a plan waiting for approval): saved for the engine
-- (step_state.reply), and the job is queued again with a fresh deadline.
create or replace function public.aro_job_reply(p_user text, p_job uuid, p_reply jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  j aro_jobs;
  v_deadline integer;
begin
  select * into j from aro_jobs where id = p_job and user_id = p_user for update;
  if j.id is null then return jsonb_build_object('error', 'Job not found.'); end if;
  if j.state <> 'waiting_for_user_approval' or exists (select 1 from aro_job_plans p where p.id = j.plan_id and p.state <> 'approved') then
    return jsonb_build_object('error', 'This job is not waiting for an answer.');
  end if;
  if jsonb_typeof(p_reply) <> 'object' or length(p_reply::text) > 20000 then
    return jsonb_build_object('error', 'The answer is too long.');
  end if;
  select deadline_seconds into v_deadline from aro_engines where id = j.engine;
  update aro_jobs set step_state = step_state || jsonb_build_object('reply', p_reply),
         deadline_at = now() + make_interval(secs => coalesce(v_deadline, 3600) * 3)
   where id = p_job;
  perform aro_job_move(p_job, 'queued', 'You answered.');
  select * into j from aro_jobs where id = p_job;
  return jsonb_build_object('job', aro_job_json(j));
end $$;

-- Jobs that waited for an answer for 14 days are cancelled (their secrets go with them).
create or replace function public.aro_jobs_expire_waiting()
returns integer language plpgsql set search_path = public as $$
declare
  j record;
  n integer := 0;
begin
  for j in select x.id from aro_jobs x join aro_job_plans p on p.id = x.plan_id
            where x.state = 'waiting_for_user_approval' and p.state = 'approved' and x.updated_at < now() - interval '14 days' loop
    if aro_job_end(j.id, 'cancelled', 'Stopped after waiting 14 days for your answer.') then n := n + 1; end if;
  end loop;
  return n;
end $$;

-- Lists also show jobs waiting for the user's answer (only a plan's own approval wait stays hidden).
create or replace function public.aro_job_list(p_user text, p_filter jsonb default '{}'::jsonb)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(aro_job_json(j) order by j.seq desc), '[]'::jsonb)
    from (select * from aro_jobs j
           where j.user_id = p_user
             and not (j.state = 'waiting_for_user_approval' and exists (select 1 from aro_job_plans p where p.id = j.plan_id and p.state <> 'approved'))
             and (nullif(p_filter->>'conversation_id', '') is null or j.conversation_id = p_filter->>'conversation_id')
             and (coalesce((p_filter->>'active')::boolean, false) = false or not aro_job_terminal(j.state))
             and (nullif(p_filter->>'engine', '') is null or j.engine = p_filter->>'engine')
           order by j.seq desc
           limit least(greatest(coalesce((p_filter->>'limit')::integer, 50), 1), 100)) j
$$;

revoke all on function public.aro_job_secret_put(text, uuid, text), public.aro_job_secret_get(uuid),
  public.aro_job_wait(uuid, uuid, jsonb), public.aro_job_reply(text, uuid, jsonb), public.aro_jobs_expire_waiting()
  from public, anon, authenticated;
grant execute on function public.aro_job_secret_put(text, uuid, text), public.aro_job_secret_get(uuid),
  public.aro_job_wait(uuid, uuid, jsonb), public.aro_job_reply(text, uuid, jsonb), public.aro_jobs_expire_waiting()
  to service_role;

-- ------------------------------------------------------------------ the engine

insert into public.aro_engines (id, studio, label, status, credits_per_job, max_attempts, deadline_seconds, description) values
  ('code.project', 'code', 'ARO Code background build', 'live', 0, 6, 28800,
   'ARO Code works on your repository on the server, step by step through its plan, and keeps going when you close the app. Model use counts against your plan like any ARO Code task.')
on conflict (id) do update set studio = excluded.studio, label = excluded.label, status = excluded.status,
  max_attempts = excluded.max_attempts, deadline_seconds = excluded.deadline_seconds, description = excluded.description;
