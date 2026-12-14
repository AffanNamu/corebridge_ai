-- ARO Connect, phase G (docs/ARO_CONNECT.md): hardening.
--
-- Unusual-activity limits. Every call of a connected tool is counted by its class. A burst over a class's limit (for
-- example 5 deleting actions in 10 minutes) puts that class on hold for the user: ARO refuses those calls until the
-- hold ends or the user resumes it in Connected tools. Reads have a high limit, just to stop runaway loops. The
-- counting window restarts when a hold ends or the user resumes, so the burst that caused it isn't counted again.

create table if not exists public.aro_connect_activity (
  id            bigint generated always as identity primary key,
  user_id       text not null,
  connection_id uuid,
  cls           text not null check (cls in ('read', 'write', 'admin', 'destructive', 'financial')),
  at            timestamptz not null default now()
);
create index if not exists aro_connect_activity_user on public.aro_connect_activity (user_id, cls, at desc);
alter table public.aro_connect_activity enable row level security;
revoke all on table public.aro_connect_activity from anon, authenticated;
grant all on table public.aro_connect_activity to service_role;

create table if not exists public.aro_connect_holds (
  id         bigint generated always as identity primary key,
  user_id    text not null,
  cls        text not null check (cls in ('read', 'write', 'admin', 'destructive', 'financial')),
  calls      integer not null,
  minutes    integer not null,
  started_at timestamptz not null default now(),
  until      timestamptz not null,
  cleared_at timestamptz
);
create index if not exists aro_connect_holds_user on public.aro_connect_holds (user_id, cls, started_at desc);
alter table public.aro_connect_holds enable row level security;
revoke all on table public.aro_connect_holds from anon, authenticated;
grant all on table public.aro_connect_holds to service_role;

-- How many calls of a class in how many minutes, and how long the hold lasts.
create or replace function public.aro_connect_limit(p_cls text, out calls integer, out minutes integer, out hold_minutes integer)
language sql immutable as $$
  select case p_cls when 'read' then 300 when 'write' then 60 when 'admin' then 10 when 'destructive' then 5 else 10 end,
         case p_cls when 'financial' then 60 else 10 end,
         case p_cls when 'read' then 10 when 'write' then 15 when 'financial' then 60 else 30 end
$$;

-- Admits one call, or refuses it while the class is on hold. A call that would pass the limit starts a hold.
create or replace function public.aro_connect_activity_admit(p_user text, p_connection uuid, p_cls text)
returns jsonb language plpgsql set search_path = public as $$
declare
  v_lim record;
  v_hold aro_connect_holds;
  v_since timestamptz;
  v_n integer;
begin
  if p_cls not in ('read', 'write', 'admin', 'destructive', 'financial') then
    return jsonb_build_object('ok', false, 'cls', p_cls, 'reason', 'unknown class');
  end if;
  perform pg_advisory_xact_lock(hashtext('aro_connect_activity:' || p_user));
  select * into v_hold from aro_connect_holds
   where user_id = p_user and cls = p_cls and cleared_at is null and until > now()
   order by until desc limit 1;
  if found then
    return jsonb_build_object('ok', false, 'cls', p_cls, 'until', v_hold.until, 'calls', v_hold.calls, 'minutes', v_hold.minutes, 'new', false);
  end if;
  select * into v_lim from aro_connect_limit(p_cls);
  -- The window starts again when the last hold ended (or was lifted), so the burst that caused it isn't counted twice.
  select greatest(now() - make_interval(mins => v_lim.minutes), coalesce(max(coalesce(cleared_at, until)), '-infinity'::timestamptz))
    into v_since from aro_connect_holds where user_id = p_user and cls = p_cls;
  select count(*) into v_n from aro_connect_activity where user_id = p_user and cls = p_cls and at > v_since;
  if v_n >= v_lim.calls then
    insert into aro_connect_holds (user_id, cls, calls, minutes, until)
    values (p_user, p_cls, v_n + 1, v_lim.minutes, now() + make_interval(mins => v_lim.hold_minutes))
    returning * into v_hold;
    perform aro_audit_add(p_user, 'system', 'connect.hold', null, p_cls,
      jsonb_build_object('calls', v_n + 1, 'minutes', v_lim.minutes, 'until', v_hold.until, 'connection', p_connection));
    return jsonb_build_object('ok', false, 'cls', p_cls, 'until', v_hold.until, 'calls', v_n + 1, 'minutes', v_lim.minutes, 'new', true);
  end if;
  insert into aro_connect_activity (user_id, connection_id, cls) values (p_user, p_connection, p_cls);
  -- Only the last day is ever counted.
  if random() < 0.02 then delete from aro_connect_activity where user_id = p_user and at < now() - interval '1 day'; end if;
  return jsonb_build_object('ok', true);
end $$;

-- Holds in force, and the limits, for Connected tools.
create or replace function public.aro_connect_activity_status(p_user text)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'holds', coalesce((select jsonb_agg(jsonb_build_object('cls', h.cls, 'until', h.until, 'started_at', h.started_at, 'calls', h.calls, 'minutes', h.minutes)
                                        order by h.started_at desc)
                         from aro_connect_holds h where h.user_id = p_user and h.cleared_at is null and h.until > now()), '[]'::jsonb),
    'limits', (select jsonb_object_agg(c, jsonb_build_object('calls', l.calls, 'minutes', l.minutes, 'hold_minutes', l.hold_minutes))
                 from unnest(array['read', 'write', 'admin', 'destructive', 'financial']) c, lateral aro_connect_limit(c) l))
$$;

-- The user resumes a class (or every class with p_cls null). Returns how many holds were lifted.
create or replace function public.aro_connect_activity_resume(p_user text, p_cls text)
returns integer language plpgsql set search_path = public as $$
declare v_n integer;
begin
  update aro_connect_holds set cleared_at = now()
   where user_id = p_user and cleared_at is null and until > now() and (p_cls is null or cls = p_cls);
  get diagnostics v_n = row_count;
  if v_n > 0 then
    perform aro_audit_add(p_user, 'user', 'connect.resume', null, coalesce(p_cls, 'all'), '{}'::jsonb);
  end if;
  return v_n;
end $$;

revoke all on function public.aro_connect_limit(text) from public, anon, authenticated;
revoke all on function public.aro_connect_activity_admit(text, uuid, text) from public, anon, authenticated;
revoke all on function public.aro_connect_activity_status(text) from public, anon, authenticated;
revoke all on function public.aro_connect_activity_resume(text, text) from public, anon, authenticated;
grant execute on function public.aro_connect_limit(text) to service_role;
grant execute on function public.aro_connect_activity_admit(text, uuid, text) to service_role;
grant execute on function public.aro_connect_activity_status(text) to service_role;
grant execute on function public.aro_connect_activity_resume(text, text) to service_role;

-- An account's data (export and deletion) includes its activity counts and holds.
create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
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

-- Scheduled review of the curated catalogue. One row per catalogue entry: what the last look saw, and the sign-in
-- server first seen (the baseline). A different one marks the entry 'changed' until someone at ARO accepts it.
create table if not exists public.aro_catalog_checks (
  id         text primary key check (id ~ '^[a-z0-9-]{1,60}$'),
  state      text not null default 'unchecked' check (state in ('ok', 'changed', 'unreachable', 'unchecked')),
  detail     text not null default '',
  seen       jsonb,
  baseline   jsonb,
  failures   integer not null default 0,
  checked_at timestamptz,
  changed_at timestamptz
);
alter table public.aro_catalog_checks enable row level security;
revoke all on table public.aro_catalog_checks from anon, authenticated;
grant all on table public.aro_catalog_checks to service_role;

-- Records one look. Returns the entry's state.
create or replace function public.aro_catalog_check_put(p_id text, p_ok boolean, p_seen jsonb, p_detail text)
returns text language plpgsql set search_path = public as $$
declare r aro_catalog_checks;
begin
  insert into aro_catalog_checks (id) values (p_id) on conflict (id) do nothing;
  select * into r from aro_catalog_checks where id = p_id for update;
  if not p_ok then
    update aro_catalog_checks set failures = failures + 1, checked_at = now(), detail = left(coalesce(p_detail, ''), 300),
           state = case when state = 'changed' then 'changed' when failures + 1 >= 2 then 'unreachable' else state end
     where id = p_id returning * into r;
    return r.state;
  end if;
  update aro_catalog_checks set failures = 0, checked_at = now(), detail = left(coalesce(p_detail, ''), 300), seen = p_seen,
         baseline = coalesce(baseline, p_seen),
         state = case when coalesce(baseline, p_seen) = p_seen then 'ok' else 'changed' end,
         changed_at = case when coalesce(baseline, p_seen) <> p_seen and state <> 'changed' then now() else changed_at end
   where id = p_id returning * into r;
  return r.state;
end $$;

-- After someone at ARO has looked at a changed entry: what was seen becomes the baseline again.
create or replace function public.aro_catalog_check_accept(p_id text)
returns boolean language plpgsql set search_path = public as $$
begin
  update aro_catalog_checks set baseline = seen, state = 'ok', changed_at = null where id = p_id and seen is not null;
  return found;
end $$;

create or replace function public.aro_catalog_checks_get()
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'state', state, 'detail', detail, 'checked_at', checked_at, 'baseline', baseline)
                            order by id), '[]'::jsonb)
    from aro_catalog_checks
$$;

-- Schedules (or re-schedules) the daily review for the aro-connect function at p_url, with the scheduler's token.
create or replace function public.aro_connect_review_schedule(p_url text)
returns text language plpgsql set search_path = public as $$
begin
  if not exists (select 1 from pg_extension where extname = 'pg_cron') or not exists (select 1 from pg_extension where extname = 'pg_net') then
    return 'pg_cron or pg_net is not installed: nothing scheduled';
  end if;
  if p_url !~ '^https://[a-z0-9-]+\.supabase\.co/functions/v1/aro-connect$' then
    return 'refused: not an aro-connect function URL';
  end if;
  execute $sql$ select cron.unschedule(jobid) from cron.job where jobname = 'aro-connect-catalog-review' $sql$;
  execute format($sql$
    select cron.schedule('aro-connect-catalog-review', '23 4 * * *', %L)
  $sql$, format(
    $job$ select net.http_post(url := %L, headers := jsonb_build_object('content-type', 'application/json', 'x-aro-tick-token',
            (select tick_token from public.aro_job_settings where id = 1)), body := '{"action":"catalog_review"}'::jsonb, timeout_milliseconds := 5000) $job$,
    p_url));
  return 'scheduled daily at 04:23 UTC';
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'aro_catalog_check_put(text, boolean, jsonb, text)', 'aro_catalog_check_accept(text)', 'aro_catalog_checks_get()',
    'aro_connect_review_schedule(text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
