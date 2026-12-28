-- What the owner says to a job while it runs (docs/SEVERAL_JOBS.md): a new idea, a correction, or "pause".
-- Their exact words are kept in order. The job reads the ones after the last it has read, so none is lost when a round
-- is cut off, and none is told twice.

create table if not exists public.aro_job_notes (
  id         bigint generated always as identity primary key,
  job_id     uuid not null references public.aro_jobs (id) on delete cascade,
  user_id    text not null,
  kind       text not null default 'note' check (kind in ('note', 'pause')),
  body       text not null check (length(body) between 1 and 4000),
  created_at timestamptz not null default now()
);
create index if not exists aro_job_notes_job on public.aro_job_notes (job_id, id);
alter table public.aro_job_notes enable row level security;
revoke all on public.aro_job_notes from public, anon, authenticated;

-- Adds a note to a job of this user that hasn't ended. Only builds read notes; the other jobs are over in minutes.
create or replace function public.aro_job_note_add(p_user text, p_job uuid, p_body text, p_kind text default 'note')
returns jsonb language plpgsql set search_path = public as $$
declare
  j aro_jobs;
  v_id bigint;
begin
  select * into j from aro_jobs where id = p_job and user_id = p_user for update;
  if j.id is null then return jsonb_build_object('error', 'Job not found.'); end if;
  if j.engine <> 'code.project' then return jsonb_build_object('error', 'This kind of job can''t take changes while it runs.'); end if;
  if aro_job_terminal(j.state) then return jsonb_build_object('error', 'This job has ended. Start a new one for the change.'); end if;
  if exists (select 1 from aro_job_plans p where p.id = j.plan_id and p.state <> 'approved') then
    return jsonb_build_object('error', 'This job hasn''t started yet.');
  end if;
  if p_kind not in ('note', 'pause') or coalesce(length(btrim(p_body)), 0) not between 1 and 4000 then
    return jsonb_build_object('error', 'Write what should change (4,000 characters at most).');
  end if;
  if (select count(*) from aro_job_notes n where n.job_id = p_job) >= 100 then
    return jsonb_build_object('error', 'This job has had 100 messages already. Let it finish, then start a new one.');
  end if;
  insert into aro_job_notes (job_id, user_id, kind, body) values (p_job, p_user, p_kind, btrim(p_body)) returning id into v_id;
  return jsonb_build_object('job', aro_job_json(j), 'note_id', v_id);
end $$;

create or replace function public.aro_job_notes_after(p_job uuid, p_after bigint default 0)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'kind', n.kind, 'body', n.body) order by n.id), '[]'::jsonb)
    from (select * from aro_job_notes where job_id = p_job and id > coalesce(p_after, 0) order by id limit 20) n
$$;

-- The owner has looked at a finished job: "ready to check" becomes "done".
create or replace function public.aro_job_accept(p_user text, p_job uuid)
returns jsonb language plpgsql set search_path = public as $$
declare
  j aro_jobs;
begin
  select * into j from aro_jobs where id = p_job and user_id = p_user for update;
  if j.id is null then return jsonb_build_object('error', 'Job not found.'); end if;
  if j.state <> 'completed' then return jsonb_build_object('error', 'This job isn''t finished yet.'); end if;
  if j.output->>'accepted_at' is null then
    update aro_jobs set output = coalesce(output, '{}'::jsonb) || jsonb_build_object('accepted_at', now()) where id = p_job returning * into j;
  end if;
  return jsonb_build_object('job', aro_job_json(j));
end $$;

revoke all on function public.aro_job_note_add(text, uuid, text, text), public.aro_job_notes_after(uuid, bigint), public.aro_job_accept(text, uuid) from public, anon, authenticated;
grant execute on function public.aro_job_note_add(text, uuid, text, text), public.aro_job_notes_after(uuid, bigint), public.aro_job_accept(text, uuid) to service_role;

-- Deleting an account deletes these too.
create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
    'aro_job_notes',
    'aro_practice_turns', 'aro_practice_sessions',
    'aro_visual_turns', 'aro_visual_annotations', 'aro_visual_records', 'aro_visual_images', 'aro_visual_projects',
    'aro_vision_analyses', 'aro_vision_events',
    'aro_applications', 'aro_profile',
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
    'aro_bridge_calls', 'aro_bridge_pairings', 'aro_bridges', 'aro_free_access', 'aro_conversation_memory'
  ]
$$;
