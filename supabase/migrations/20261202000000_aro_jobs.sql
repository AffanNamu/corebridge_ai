-- Background jobs (docs/ARO_PLATFORM_PLAN.md Phase 3, section 8).
--
-- Work that takes more than a moment runs as a job: ARO proposes a plan (one
-- or more jobs, some depending on others), the user approves it, and the
-- aro-jobs function runs each job step by step in the background. The phone
-- and the web read progress from here; results are saved as assets.
--
-- States: waiting_for_user_approval → queued (or waiting_for_dependency) →
-- running / planning / processing / reviewing → completed; any unfinished job
-- can end as failed or cancelled. Every change writes an event row.
--
-- Running a job needs a lease: claiming a job gives a one-time token and a
-- time limit; only the holder of the token may report progress or finish it.
-- A worker that dies simply lets the lease run out, and the job is claimed
-- again (up to max_attempts). Credits are reserved when a plan is approved,
-- kept when a job completes and given back when it fails or is cancelled.
--
-- Same security model as the other ARO tables: RLS on, no policies,
-- functions executable by service_role only.

-- Usage logging also records model calls made by jobs.
alter table public.aro_usage_events drop constraint if exists aro_usage_events_surface_check;
alter table public.aro_usage_events add constraint aro_usage_events_surface_check check (surface in ('chat', 'agent', 'job'));

-- ------------------------------------------------------------------ tables

create table public.aro_engines (
  id               text primary key check (id ~ '^[a-z0-9]+(\.[a-z0-9_]+)+$'),
  studio           text not null,
  label            text not null,
  status           text not null default 'off' check (status in ('live', 'preview', 'off')),
  credits_per_job  integer not null default 0 check (credits_per_job >= 0),
  max_attempts     integer not null default 3 check (max_attempts between 1 and 10),
  deadline_seconds integer not null default 900 check (deadline_seconds between 30 and 86400),
  description      text not null default ''
);

insert into public.aro_engines (id, studio, label, status, credits_per_job, max_attempts, deadline_seconds, description) values
  ('research.report', 'research', 'Research report', 'live', 0, 4, 1200,
   'Searches the web, reads the best sources, writes a cited report and checks its key claims (ARO Verified).'),
  ('text.document', 'research', 'Written document', 'live', 0, 4, 900,
   'Writes a document from a brief: an article, an essay, song lyrics, a video script, an outline.'),
  ('test.echo', 'test', 'Test engine (labelled, not AI)', 'off', 0, 3, 120,
   'Used only by automated tests.');

create table public.aro_job_plans (
  id              uuid primary key default gen_random_uuid(),
  user_id         text not null,
  conversation_id text check (conversation_id is null or length(conversation_id) <= 128),
  project_id      uuid references public.aro_projects (id) on delete set null,
  title           text not null check (length(title) between 1 and 200),
  summary         text not null default '' check (length(summary) <= 2000),
  -- Steps ARO can't do yet (shown honestly on the plan, never run).
  notes           jsonb not null default '[]'::jsonb,
  state           text not null default 'proposed' check (state in ('proposed', 'approved', 'cancelled')),
  created_at      timestamptz not null default now(),
  decided_at      timestamptz
);
create index aro_job_plans_user on public.aro_job_plans (user_id, created_at desc);

create table public.aro_jobs (
  id              uuid primary key default gen_random_uuid(),
  -- Creation order (jobs made in one transaction share a timestamp).
  seq             bigint generated always as identity,
  user_id         text not null,
  plan_id         uuid references public.aro_job_plans (id) on delete cascade,
  project_id      uuid references public.aro_projects (id) on delete set null,
  conversation_id text,
  engine          text not null references public.aro_engines (id),
  title           text not null check (length(title) between 1 and 200),
  state           text not null check (state in ('waiting_for_user_approval', 'waiting_for_dependency', 'queued', 'planning',
                    'running', 'processing', 'reviewing', 'completed', 'failed', 'cancelled')),
  stage           text not null default '' check (length(stage) <= 200),
  progress        real not null default 0 check (progress between 0 and 1),
  input           jsonb not null default '{}'::jsonb,
  output          jsonb,
  -- The runner's own bookkeeping between steps (never shown to the user).
  step            text not null default '',
  step_state      jsonb not null default '{}'::jsonb,
  error_message   text check (error_message is null or length(error_message) <= 1000),
  quote_credits   integer not null default 0 check (quote_credits >= 0),
  reserved_credits integer not null default 0 check (reserved_credits >= 0),
  charged_credits integer not null default 0 check (charged_credits >= 0),
  attempt         integer not null default 0,
  max_attempts    integer not null default 3,
  lease_token     uuid,
  lease_until     timestamptz,
  deadline_at     timestamptz,
  asset_id        uuid references public.aro_assets (id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  started_at      timestamptz,
  completed_at    timestamptz
);
create index aro_jobs_user on public.aro_jobs (user_id, created_at desc);
create index aro_jobs_runnable on public.aro_jobs (state, lease_until) where state in ('queued', 'planning', 'running', 'processing', 'reviewing');
create index aro_jobs_plan on public.aro_jobs (plan_id);

create table public.aro_job_dependencies (
  job_id     uuid not null references public.aro_jobs (id) on delete cascade,
  depends_on uuid not null references public.aro_jobs (id) on delete cascade,
  primary key (job_id, depends_on),
  check (job_id <> depends_on)
);
create index aro_job_dependencies_on on public.aro_job_dependencies (depends_on);

create table public.aro_job_events (
  id         bigint generated always as identity primary key,
  job_id     uuid not null references public.aro_jobs (id) on delete cascade,
  from_state text,
  to_state   text not null,
  note       text,
  at         timestamptz not null default now()
);
create index aro_job_events_job on public.aro_job_events (job_id, id);

-- The token the scheduled tick sends (read by pg_cron, checked by aro-jobs).
create table public.aro_job_settings (
  id         integer primary key default 1 check (id = 1),
  tick_token text not null default (replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
);
insert into public.aro_job_settings (id) values (1);

alter table public.aro_engines enable row level security;
alter table public.aro_job_plans enable row level security;
alter table public.aro_jobs enable row level security;
alter table public.aro_job_dependencies enable row level security;
alter table public.aro_job_events enable row level security;
alter table public.aro_job_settings enable row level security;
revoke all on table public.aro_engines, public.aro_job_plans, public.aro_jobs, public.aro_job_dependencies,
  public.aro_job_events, public.aro_job_settings from anon, authenticated;
grant all on table public.aro_engines, public.aro_job_plans, public.aro_jobs, public.aro_job_dependencies,
  public.aro_job_events, public.aro_job_settings to service_role;

-- ------------------------------------------------------- state machine core

create or replace function public.aro_job_allowed(p_from text, p_to text)
returns boolean language sql immutable set search_path = public as $$
  select case p_from
    when 'waiting_for_user_approval' then p_to in ('queued', 'waiting_for_dependency', 'cancelled')
    when 'waiting_for_dependency' then p_to in ('queued', 'failed', 'cancelled')
    when 'queued' then p_to in ('planning', 'running', 'failed', 'cancelled')
    when 'planning' then p_to in ('running', 'processing', 'reviewing', 'completed', 'queued', 'failed', 'cancelled')
    when 'running' then p_to in ('planning', 'processing', 'reviewing', 'completed', 'queued', 'failed', 'cancelled')
    when 'processing' then p_to in ('running', 'reviewing', 'completed', 'queued', 'failed', 'cancelled')
    when 'reviewing' then p_to in ('running', 'processing', 'completed', 'queued', 'failed', 'cancelled')
    else false
  end
$$;

create or replace function public.aro_job_terminal(p_state text)
returns boolean language sql immutable as $$ select p_state in ('completed', 'failed', 'cancelled') $$;

-- Moves a job to p_to (compare-and-set on its current state) and logs the event. Returns false if not allowed.
create or replace function public.aro_job_move(p_id uuid, p_to text, p_note text default null)
returns boolean language plpgsql set search_path = public as $$
declare v_from text;
begin
  select state into v_from from aro_jobs where id = p_id for update;
  if v_from is null or not aro_job_allowed(v_from, p_to) then return false; end if;
  update aro_jobs set state = p_to, updated_at = now(),
         completed_at = case when aro_job_terminal(p_to) then now() else completed_at end
   where id = p_id and state = v_from;
  insert into aro_job_events (job_id, from_state, to_state, note) values (p_id, v_from, p_to, left(p_note, 500));
  return true;
end $$;

-- Ends an unfinished job as failed or cancelled: credits back, lease cleared,
-- and every job waiting on it ends too (they can never run).
create or replace function public.aro_job_end(p_id uuid, p_state text, p_note text)
returns boolean language plpgsql set search_path = public as $$
declare
  j aro_jobs;
  d record;
begin
  select * into j from aro_jobs where id = p_id for update;
  if j.id is null or aro_job_terminal(j.state) then return false; end if;
  if not aro_job_move(p_id, p_state, p_note) then return false; end if;
  if j.reserved_credits > 0 then
    perform aro_add_credits(j.user_id, j.reserved_credits, 'job_release', j.id::text);
  end if;
  update aro_jobs set reserved_credits = 0, lease_token = null, lease_until = null,
         error_message = case when p_state = 'failed' then left(p_note, 1000) else error_message end
   where id = p_id;
  for d in select dj.job_id, x.title from aro_job_dependencies dj join aro_jobs x on x.id = dj.job_id
            where dj.depends_on = p_id and not aro_job_terminal(x.state) loop
    perform aro_job_end(d.job_id, case when p_state = 'cancelled' then 'cancelled' else 'failed' end,
                        format('Could not start: "%s" did not finish.', j.title));
  end loop;
  return true;
end $$;

-- Jobs waiting on p_id whose dependencies are now all complete move to the queue.
create or replace function public.aro_job_release_dependents(p_id uuid)
returns void language plpgsql set search_path = public as $$
declare d record;
begin
  for d in select dj.job_id from aro_job_dependencies dj join aro_jobs x on x.id = dj.job_id
            where dj.depends_on = p_id and x.state = 'waiting_for_dependency' loop
    if not exists (select 1 from aro_job_dependencies dd join aro_jobs y on y.id = dd.depends_on
                    where dd.job_id = d.job_id and y.state <> 'completed') then
      perform aro_job_move(d.job_id, 'queued', 'Everything it needs is ready.');
    end if;
  end loop;
end $$;

create or replace function public.aro_job_json(j aro_jobs)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'id', j.id, 'plan_id', j.plan_id, 'project_id', j.project_id, 'conversation_id', j.conversation_id,
    'engine', j.engine, 'title', j.title, 'state', j.state, 'stage', j.stage, 'progress', j.progress,
    'error_message', j.error_message, 'quote_credits', j.quote_credits, 'charged_credits', j.charged_credits,
    'attempt', j.attempt, 'asset_id', j.asset_id, 'output', j.output,
    'created_at', j.created_at, 'updated_at', j.updated_at, 'started_at', j.started_at, 'completed_at', j.completed_at,
    'depends_on', (select coalesce(jsonb_agg(depends_on), '[]'::jsonb) from aro_job_dependencies where job_id = j.id))
$$;

create or replace function public.aro_job_plan_json(p aro_job_plans)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'id', p.id, 'title', p.title, 'summary', p.summary, 'notes', p.notes, 'state', p.state,
    'conversation_id', p.conversation_id, 'project_id', p.project_id, 'created_at', p.created_at,
    'total_credits', (select coalesce(sum(quote_credits), 0) from aro_jobs where plan_id = p.id),
    'jobs', (select coalesce(jsonb_agg(aro_job_json(j) order by j.seq), '[]'::jsonb) from aro_jobs j where j.plan_id = p.id))
$$;

-- ----------------------------------------------------------------- plans

-- Approves a proposed plan: reserves its credits (all or nothing) and queues
-- the jobs that need nothing else; the rest wait for their dependencies.
create or replace function public.aro_job_plan_approve(p_user text, p_plan uuid)
returns jsonb language plpgsql set search_path = public as $$
declare
  p aro_job_plans;
  j record;
  v_total integer;
begin
  select * into p from aro_job_plans where id = p_plan and user_id = p_user for update;
  if p.id is null then return jsonb_build_object('error', 'Plan not found.'); end if;
  if p.state = 'approved' then return jsonb_build_object('plan', aro_job_plan_json(p)); end if;
  if p.state <> 'proposed' then return jsonb_build_object('error', 'This plan was cancelled.'); end if;
  if (select count(*) from aro_jobs where user_id = p_user and state in ('queued', 'planning', 'running', 'processing', 'reviewing', 'waiting_for_dependency'))
     + (select count(*) from aro_jobs where plan_id = p_plan) > 20 then
    return jsonb_build_object('error', 'You have too many jobs running. Wait for some to finish or cancel them.');
  end if;
  select coalesce(sum(quote_credits), 0) into v_total from aro_jobs where plan_id = p_plan;
  if v_total > 0 then
    begin
      perform aro_add_credits(p_user, -v_total, 'job_reserve', p_plan::text);
    exception when check_violation then
      return jsonb_build_object('error', format('This plan needs %s credits and you do not have enough.', v_total));
    end;
  end if;
  update aro_jobs set reserved_credits = quote_credits where plan_id = p_plan;
  for j in select x.id, e.deadline_seconds,
                  exists (select 1 from aro_job_dependencies d where d.job_id = x.id) as waits
             from aro_jobs x join aro_engines e on e.id = x.engine
            where x.plan_id = p_plan and x.state = 'waiting_for_user_approval' order by x.seq loop
    update aro_jobs set deadline_at = now() + make_interval(secs => j.deadline_seconds * 3) where id = j.id;
    perform aro_job_move(j.id, case when j.waits then 'waiting_for_dependency' else 'queued' end, 'Approved.');
  end loop;
  update aro_job_plans set state = 'approved', decided_at = now() where id = p_plan returning * into p;
  return jsonb_build_object('plan', aro_job_plan_json(p));
end $$;

-- Creates a plan of 1–5 jobs (p_plan: { title, summary?, conversation_id?, project_id?, notes?,
-- jobs: [{ engine, title, input, depends_on?: [index of an earlier job] }] }).
-- With p_approve the plan is approved at once (the user started it themselves).
create or replace function public.aro_job_plan_create(p_user text, p_plan jsonb, p_approve boolean default false)
returns jsonb language plpgsql set search_path = public as $$
declare
  p aro_job_plans;
  v_jobs jsonb := coalesce(p_plan->'jobs', '[]'::jsonb);
  v_ids uuid[] := '{}';
  v_job jsonb;
  v_engine aro_engines;
  v_id uuid;
  v_dep jsonb;
  v_project uuid := nullif(p_plan->>'project_id', '')::uuid;
  i integer := 0;
begin
  if jsonb_typeof(v_jobs) <> 'array' or jsonb_array_length(v_jobs) not between 1 and 5 then
    return jsonb_build_object('error', 'A plan has 1 to 5 steps.');
  end if;
  if v_project is not null and not exists (select 1 from aro_projects where id = v_project and user_id = p_user) then
    return jsonb_build_object('error', 'Project not found.');
  end if;
  if (select count(*) from aro_job_plans where user_id = p_user and state = 'proposed' and created_at > now() - interval '7 days') >= 20 then
    -- Old unanswered proposals make room.
    update aro_job_plans set state = 'cancelled', decided_at = now()
     where id in (select id from aro_job_plans where user_id = p_user and state = 'proposed' order by created_at limit 5);
  end if;
  insert into aro_job_plans (user_id, conversation_id, project_id, title, summary, notes)
  values (p_user, left(nullif(p_plan->>'conversation_id', ''), 128), v_project,
          left(coalesce(nullif(btrim(p_plan->>'title'), ''), 'Plan'), 200), left(coalesce(p_plan->>'summary', ''), 2000),
          case when jsonb_typeof(p_plan->'notes') = 'array' then p_plan->'notes' else '[]'::jsonb end)
  returning * into p;

  for v_job in select * from jsonb_array_elements(v_jobs) loop
    select * into v_engine from aro_engines where id = v_job->>'engine';
    if v_engine.id is null or v_engine.status = 'off' then
      raise exception 'aro: engine % is not available', coalesce(v_job->>'engine', '?') using errcode = 'P0001';
    end if;
    insert into aro_jobs (user_id, plan_id, project_id, conversation_id, engine, title, state, stage, input, quote_credits, max_attempts)
    values (p_user, p.id, v_project, p.conversation_id, v_engine.id,
            left(coalesce(nullif(btrim(v_job->>'title'), ''), v_engine.label), 200), 'waiting_for_user_approval', 'Waiting for your approval',
            coalesce(v_job->'input', '{}'::jsonb), v_engine.credits_per_job, v_engine.max_attempts)
    returning id into v_id;
    insert into aro_job_events (job_id, to_state, note) values (v_id, 'waiting_for_user_approval', 'Proposed.');
    for v_dep in select * from jsonb_array_elements(coalesce(v_job->'depends_on', '[]'::jsonb)) loop
      if jsonb_typeof(v_dep) = 'number' and (v_dep::text)::integer between 0 and i - 1 then
        insert into aro_job_dependencies (job_id, depends_on) values (v_id, v_ids[(v_dep::text)::integer + 1]) on conflict do nothing;
      end if;
    end loop;
    v_ids := v_ids || v_id;
    i := i + 1;
  end loop;

  if p_approve then return aro_job_plan_approve(p_user, p.id); end if;
  return jsonb_build_object('plan', aro_job_plan_json(p));
exception when sqlstate 'P0001' then
  return jsonb_build_object('error', 'That kind of job is not available yet.');
end $$;

create or replace function public.aro_job_plan_cancel(p_user text, p_plan uuid)
returns jsonb language plpgsql set search_path = public as $$
declare
  p aro_job_plans;
  j record;
begin
  select * into p from aro_job_plans where id = p_plan and user_id = p_user for update;
  if p.id is null then return jsonb_build_object('error', 'Plan not found.'); end if;
  for j in select id from aro_jobs where plan_id = p_plan and not aro_job_terminal(state) order by seq loop
    perform aro_job_end(j.id, 'cancelled', 'Cancelled by you.');
  end loop;
  update aro_job_plans set state = case when state = 'proposed' then 'cancelled' else state end, decided_at = coalesce(decided_at, now())
   where id = p_plan returning * into p;
  return jsonb_build_object('plan', aro_job_plan_json(p));
end $$;

create or replace function public.aro_job_plan_get(p_user text, p_plan uuid)
returns jsonb language sql stable set search_path = public as $$
  select aro_job_plan_json(p) from aro_job_plans p where p.id = p_plan and p.user_id = p_user
$$;

-- ------------------------------------------------------------- user: jobs

create or replace function public.aro_job_cancel(p_user text, p_job uuid)
returns jsonb language plpgsql set search_path = public as $$
declare j aro_jobs;
begin
  select * into j from aro_jobs where id = p_job and user_id = p_user;
  if j.id is null then return jsonb_build_object('error', 'Job not found.'); end if;
  if aro_job_terminal(j.state) then return jsonb_build_object('error', 'This job has already finished.'); end if;
  perform aro_job_end(p_job, 'cancelled', 'Cancelled by you.');
  select * into j from aro_jobs where id = p_job;
  return jsonb_build_object('job', aro_job_json(j));
end $$;

-- p_filter: { conversation_id?, active? (unfinished only), limit? (1..100) }
create or replace function public.aro_job_list(p_user text, p_filter jsonb default '{}'::jsonb)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(aro_job_json(j) order by j.seq desc), '[]'::jsonb)
    from (select * from aro_jobs j
           where j.user_id = p_user and j.state <> 'waiting_for_user_approval'
             and (nullif(p_filter->>'conversation_id', '') is null or j.conversation_id = p_filter->>'conversation_id')
             and (coalesce((p_filter->>'active')::boolean, false) = false or not aro_job_terminal(j.state))
           order by j.seq desc
           limit least(greatest(coalesce((p_filter->>'limit')::integer, 50), 1), 100)) j
$$;

create or replace function public.aro_job_get(p_user text, p_job uuid)
returns jsonb language sql stable set search_path = public as $$
  select aro_job_json(j) || jsonb_build_object('events',
    (select coalesce(jsonb_agg(jsonb_build_object('from', e.from_state, 'to', e.to_state, 'note', e.note, 'at', e.at) order by e.id), '[]'::jsonb)
       from aro_job_events e where e.job_id = j.id))
    from aro_jobs j where j.id = p_job and j.user_id = p_user
$$;

create or replace function public.aro_engine_list()
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'studio', studio, 'label', label, 'status', status,
    'credits_per_job', credits_per_job, 'description', description) order by id), '[]'::jsonb)
    from aro_engines where status <> 'off'
$$;

-- ------------------------------------------------------------ runner side

-- Claims a runnable job (p_job, or the oldest one): queued, or unfinished with an
-- expired lease. Returns it with a fresh lease token, or null. A job out of
-- attempts is failed instead.
create or replace function public.aro_job_claim(p_job uuid default null, p_lease_seconds integer default 150)
returns jsonb language plpgsql set search_path = public as $$
declare
  j aro_jobs;
  v_token uuid := gen_random_uuid();
begin
  loop
    select * into j from aro_jobs
     where (p_job is null or id = p_job)
       and (state = 'queued' or (state in ('planning', 'running', 'processing', 'reviewing') and (lease_until is null or lease_until < now())))
     order by seq limit 1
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
    'lease_token', j.lease_token, 'max_attempts', j.max_attempts);
end $$;

-- Reports progress while holding the lease (and renews it).
-- p_patch: { state?, stage?, progress?, step?, step_state? }. False = the lease is gone (stop working).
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
    lease_until = now() + make_interval(secs => least(greatest(p_lease_seconds, 30), 900)),
    updated_at = now()
   where id = p_job;
  return true;
end $$;

-- Finishes a job: saves its result as an asset (when given), keeps the credits, releases dependents.
create or replace function public.aro_job_complete(p_job uuid, p_token uuid, p_output jsonb, p_asset jsonb default null)
returns jsonb language plpgsql set search_path = public as $$
declare
  j aro_jobs;
  v_saved jsonb;
  v_asset uuid;
begin
  select * into j from aro_jobs where id = p_job and lease_token = p_token for update;
  if j.id is null or aro_job_terminal(j.state) then return jsonb_build_object('error', 'The job is no longer running.'); end if;
  if p_asset is not null then
    v_saved := aro_asset_save(j.user_id, p_asset || jsonb_build_object('source', 'job', 'source_ref', j.id::text, 'project_id', j.project_id));
    v_asset := nullif(v_saved->'asset'->>'id', '')::uuid;
  end if;
  if not aro_job_move(p_job, 'completed', 'Done.') then return jsonb_build_object('error', 'The job could not be completed from its state.'); end if;
  update aro_jobs set output = coalesce(p_output, '{}'::jsonb) || case when v_saved ? 'error' then jsonb_build_object('asset_error', v_saved->>'error') else '{}'::jsonb end,
         asset_id = v_asset, progress = 1, stage = 'Done', charged_credits = reserved_credits, reserved_credits = 0,
         lease_token = null, lease_until = null, step_state = '{}'::jsonb
   where id = p_job returning * into j;
  perform aro_job_release_dependents(p_job);
  return jsonb_build_object('job', aro_job_json(j));
end $$;

-- A step failed. With p_retry and attempts left, the job goes back to the queue; otherwise it fails.
create or replace function public.aro_job_fail(p_job uuid, p_token uuid, p_message text, p_retry boolean default true)
returns jsonb language plpgsql set search_path = public as $$
declare j aro_jobs;
begin
  select * into j from aro_jobs where id = p_job and lease_token = p_token for update;
  if j.id is null or aro_job_terminal(j.state) then return jsonb_build_object('error', 'The job is no longer running.'); end if;
  if p_retry and j.attempt < j.max_attempts then
    perform aro_job_move(p_job, 'queued', left(p_message, 500));
    update aro_jobs set lease_token = null, lease_until = null, error_message = left(p_message, 1000), stage = 'Waiting to try again'
     where id = p_job returning * into j;
  else
    perform aro_job_end(p_job, 'failed', p_message);
    select * into j from aro_jobs where id = p_job;
  end if;
  return jsonb_build_object('job', aro_job_json(j));
end $$;

-- The worker ran out of time between steps: give the job back without using up an attempt.
create or replace function public.aro_job_yield(p_job uuid, p_token uuid)
returns boolean language plpgsql set search_path = public as $$
begin
  update aro_jobs set lease_token = null, lease_until = null, attempt = greatest(attempt - 1, 0), updated_at = now()
   where id = p_job and lease_token = p_token and not aro_job_terminal(state);
  return found;
end $$;

-- Fails jobs that ran past their deadline (credits back). Returns how many.
create or replace function public.aro_jobs_expire()
returns integer language plpgsql set search_path = public as $$
declare
  j record;
  n integer := 0;
begin
  for j in select id from aro_jobs where deadline_at < now() and state in ('queued', 'planning', 'running', 'processing', 'reviewing', 'waiting_for_dependency') loop
    if aro_job_end(j.id, 'failed', 'It took too long and was stopped. Your credits were returned.') then n := n + 1; end if;
  end loop;
  return n;
end $$;

-- Jobs with work to do for the scheduled tick (ids only, oldest first).
create or replace function public.aro_jobs_runnable(p_limit integer default 5)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(id), '[]'::jsonb) from (
    select id from aro_jobs
     where state = 'queued' or (state in ('planning', 'running', 'processing', 'reviewing') and (lease_until is null or lease_until < now()))
     order by seq limit least(greatest(p_limit, 1), 20)) r
$$;

create or replace function public.aro_jobs_tick_ok(p_token text)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from aro_job_settings where id = 1 and length(coalesce(p_token, '')) >= 32 and tick_token = p_token)
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'aro_job_allowed(text, text)', 'aro_job_terminal(text)', 'aro_job_move(uuid, text, text)', 'aro_job_end(uuid, text, text)',
    'aro_job_release_dependents(uuid)', 'aro_job_json(aro_jobs)', 'aro_job_plan_json(aro_job_plans)',
    'aro_job_plan_approve(text, uuid)', 'aro_job_plan_create(text, jsonb, boolean)', 'aro_job_plan_cancel(text, uuid)',
    'aro_job_plan_get(text, uuid)', 'aro_job_cancel(text, uuid)', 'aro_job_list(text, jsonb)', 'aro_job_get(text, uuid)',
    'aro_engine_list()', 'aro_job_claim(uuid, integer)', 'aro_job_progress(uuid, uuid, jsonb, integer)',
    'aro_job_complete(uuid, uuid, jsonb, jsonb)', 'aro_job_fail(uuid, uuid, text, boolean)', 'aro_job_yield(uuid, uuid)', 'aro_jobs_expire()',
    'aro_jobs_runnable(integer)', 'aro_jobs_tick_ok(text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
