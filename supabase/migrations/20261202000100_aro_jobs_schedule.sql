-- Background jobs, follow-up:
--   * A job's short status line follows its state (it said "Waiting for your
--     approval" while it was already running).
--   * The scheduled tick: every minute, pg_cron asks aro-jobs to fail jobs past
--     their deadline and to resume waiting ones (e.g. a retry after the model
--     was starting up). Free on Supabase (pg_cron + pg_net); skipped where those
--     extensions don't exist (tests).

create or replace function public.aro_job_move(p_id uuid, p_to text, p_note text default null)
returns boolean language plpgsql set search_path = public as $$
declare v_from text;
begin
  select state into v_from from aro_jobs where id = p_id for update;
  if v_from is null or not aro_job_allowed(v_from, p_to) then return false; end if;
  update aro_jobs set state = p_to, updated_at = now(),
         completed_at = case when aro_job_terminal(p_to) then now() else completed_at end,
         stage = case p_to
           when 'queued' then 'Queued'
           when 'waiting_for_dependency' then 'Waiting for the step before'
           when 'running' then case when v_from = 'queued' then 'Starting' else stage end
           when 'cancelled' then 'Cancelled'
           when 'failed' then 'Failed'
           else stage end
   where id = p_id and state = v_from;
  insert into aro_job_events (job_id, from_state, to_state, note) values (p_id, v_from, p_to, left(p_note, 500));
  return true;
end $$;

-- Schedules (or re-schedules) the tick for the aro-jobs function at p_url. Returns what it did.
create or replace function public.aro_jobs_schedule(p_url text)
returns text language plpgsql set search_path = public as $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') or not exists (select 1 from pg_extension where extname = 'pg_net') then
    return 'pg_cron or pg_net is not installed: nothing scheduled';
  end if;
  if p_url !~ '^https://[a-z0-9-]+\.supabase\.co/functions/v1/aro-jobs$' then
    return 'refused: not an aro-jobs function URL';
  end if;
  execute $sql$ select cron.unschedule(jobid) from cron.job where jobname = 'aro-jobs-tick' $sql$;
  execute format($sql$
    select cron.schedule('aro-jobs-tick', '* * * * *', %L)
  $sql$, format(
    $job$ select net.http_post(url := %L, headers := jsonb_build_object('content-type', 'application/json', 'x-aro-tick-token',
            (select tick_token from public.aro_job_settings where id = 1)), body := '{"action":"tick"}'::jsonb, timeout_milliseconds := 5000) $job$,
    p_url));
  -- The scheduler's own run log grows by a row a minute: keep a week.
  execute $sql$ select cron.unschedule(jobid) from cron.job where jobname = 'aro-jobs-log-cleanup' $sql$;
  execute $sql$ select cron.schedule('aro-jobs-log-cleanup', '17 3 * * *',
    $c$ delete from cron.job_run_details where end_time < now() - interval '7 days' $c$) $sql$;
  return 'scheduled every minute';
end $$;

revoke all on function public.aro_jobs_schedule(text) from public, anon, authenticated;
grant execute on function public.aro_jobs_schedule(text) to service_role;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron;
  end if;
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net with schema extensions;
  end if;
end $$;
