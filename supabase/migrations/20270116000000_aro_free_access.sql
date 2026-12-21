-- Free access: the admin and the testers the admin adds by email use everything without credits or plan
-- limits (docs/FREE_ACCESS.md). A tester is listed by email; the first request they make signed in with that
-- (verified) email links their account. Admins (ADMIN_UIDS) are added by the server on their first request.

create table if not exists public.aro_free_access (
  id          uuid primary key default gen_random_uuid(),
  email       text unique check (email is null or (email = lower(email) and length(email) between 3 and 320 and position('@' in email) > 1)),
  user_id     text unique,
  kind        text not null default 'tester' check (kind in ('tester', 'admin')),
  note        text check (note is null or length(note) <= 200),
  granted_by  text,
  granted_at  timestamptz not null default now(),
  expires_at  timestamptz,
  linked_at   timestamptz,
  last_seen_at timestamptz,
  check (email is not null or user_id is not null)
);
alter table public.aro_free_access enable row level security;
revoke all on public.aro_free_access from anon, authenticated;

create or replace function public.aro_is_free(p_user text)
returns boolean language sql stable set search_path = public as $$
  select exists (select 1 from aro_free_access where user_id = p_user and (expires_at is null or expires_at > now()));
$$;

-- An admin's request: keeps their row (kind admin). Returns true.
create or replace function public.aro_free_access_admin(p_user text, p_email text default null)
returns boolean language plpgsql set search_path = public as $$
declare v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
begin
  if exists (select 1 from aro_free_access where user_id = p_user and kind = 'admin') then
    update aro_free_access set last_seen_at = now() where user_id = p_user;
    return true;
  end if;
  delete from aro_free_access where user_id = p_user and (v_email is null or email is distinct from v_email);
  if v_email is not null and exists (select 1 from aro_free_access where email = v_email) then
    update aro_free_access set user_id = p_user, kind = 'admin', expires_at = null, linked_at = coalesce(linked_at, now()), last_seen_at = now()
     where email = v_email;
  else
    insert into aro_free_access (email, user_id, kind, note, granted_by, linked_at, last_seen_at)
    values (v_email, p_user, 'admin', 'Admin', 'ADMIN_UIDS', now(), now());
  end if;
  return true;
end $$;

-- A signed-in user with a verified email: links them to their listed email. True while their access lasts.
create or replace function public.aro_free_access_claim(p_user text, p_email text)
returns boolean language plpgsql set search_path = public as $$
declare v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
begin
  if v_email is not null then
    -- The email moved to a new account (deleted and signed up again): the access follows the email.
    if exists (select 1 from aro_free_access where email = v_email and user_id is distinct from p_user) then
      delete from aro_free_access where user_id = p_user and email is distinct from v_email and kind = 'tester';
      update aro_free_access set user_id = p_user, linked_at = now() where email = v_email and kind = 'tester';
    end if;
  end if;
  update aro_free_access set last_seen_at = now()
   where user_id = p_user and (last_seen_at is null or last_seen_at < now() - interval '1 hour');
  return aro_is_free(p_user);
end $$;

-- Admin: adds (p_on) or removes a tester by email. p_days null: no end date.
create or replace function public.aro_admin_free_access_set(p_admin text, p_email text, p_on boolean, p_note text default null, p_days integer default null)
returns jsonb language plpgsql set search_path = public as $$
declare v_email text := lower(trim(coalesce(p_email, '')));
begin
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 320 then
    return jsonb_build_object('error', 'Enter a valid email address.');
  end if;
  if p_days is not null and (p_days < 1 or p_days > 3660) then return jsonb_build_object('error', 'Days must be 1 to 3660.'); end if;
  if p_on then
    insert into aro_free_access (email, kind, note, granted_by, expires_at)
    values (v_email, 'tester', nullif(left(trim(coalesce(p_note, '')), 200), ''), p_admin,
            case when p_days is null then null else now() + make_interval(days => p_days) end)
    on conflict (email) do update set
      note = coalesce(excluded.note, aro_free_access.note),
      expires_at = case when aro_free_access.kind = 'admin' then null else excluded.expires_at end,
      granted_by = excluded.granted_by;
  else
    if exists (select 1 from aro_free_access where email = v_email and kind = 'admin') then
      return jsonb_build_object('error', 'That is an admin account. Admins are set in the server settings (ADMIN_UIDS).');
    end if;
    delete from aro_free_access where email = v_email;
  end if;
  perform aro_audit(p_admin, case when p_on then 'free_access_add' else 'free_access_remove' end,
                    jsonb_build_object('email', v_email, 'days', p_days));
  return aro_admin_free_access_list();
end $$;

create or replace function public.aro_admin_free_access_list()
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('people', coalesce(jsonb_agg(jsonb_build_object(
           'email', email, 'kind', kind, 'note', note, 'granted_at', granted_at, 'expires_at', expires_at,
           'linked', user_id is not null, 'last_seen_at', last_seen_at,
           'active', expires_at is null or expires_at > now()) order by kind, granted_at desc), '[]'::jsonb))
    from aro_free_access;
$$;

-- Deleting an account also removes its free-access row (an admin's comes back on their next request).
create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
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
    'aro_bridge_calls', 'aro_bridge_pairings', 'aro_bridges', 'aro_free_access'
  ]
$$;

-- Approving a plan: as before, except free-access users are charged nothing.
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
  -- Admins and testers on the free-access list: the jobs cost nothing (noted on the plan's jobs).
  if aro_is_free(p_user) then
    update aro_jobs set quote_credits = 0 where plan_id = p_plan and quote_credits > 0;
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

do $$
declare f text;
begin
  foreach f in array array[
    'aro_is_free(text)', 'aro_free_access_admin(text, text)', 'aro_free_access_claim(text, text)',
    'aro_admin_free_access_set(text, text, boolean, text, integer)', 'aro_admin_free_access_list()',
    'aro_job_plan_approve(text, uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
