-- The user's profile and their applications (platform stage 9, docs/ARO_SKILLS_PLATFORM.md sections 9.6 and 9.8;
-- code: _shared/profile/).
--
-- aro_profile: one row per user. The details ARO may use to fill in forms for them: name, contact details,
-- location, education, work history, skills, languages, links, approved standard answers and documents (Library
-- assets). Code checks the shape (_shared/profile/profile.ts); the database keeps it to one object of at most 64 KB.
-- A browser task uses it only after the user agrees, once per task, and ARO never adds to it by itself.
--
-- aro_applications: one row per application ARO worked on (a job, funding, registration or booking), with what
-- happened: submitted (the site confirmed), unknown (pressed, no confirmation), not submitted, or failed. The full
-- report stays the task's document in the Library (aro_jobs.asset_id). Only the server reads or writes these tables.

create table if not exists public.aro_profile (
  user_id    text primary key check (length(user_id) between 1 and 128),
  data       jsonb not null default '{}'::jsonb check (jsonb_typeof(data) = 'object' and octet_length(data::text) <= 65536),
  version    integer not null default 1,
  updated_at timestamptz not null default now()
);
alter table public.aro_profile enable row level security;

create table if not exists public.aro_applications (
  id           uuid primary key default gen_random_uuid(),
  user_id      text not null check (length(user_id) between 1 and 128),
  job_id       uuid references public.aro_jobs (id) on delete set null,
  skill        text not null check (skill in ('job-application', 'funding-opportunity-application', 'online-registration', 'appointment-booking')),
  title        text not null check (length(title) between 1 and 200),
  organisation text check (organisation is null or length(organisation) <= 200),
  url          text check (url is null or length(url) <= 2000),
  opportunity  text not null default 'uncertain' check (opportunity in ('open', 'upcoming', 'closed', 'uncertain')),
  eligibility  text not null default 'needs_checking' check (eligibility in ('likely_eligible', 'needs_checking')),
  status       text not null check (status in ('submitted', 'unknown', 'not_submitted', 'failed', 'withdrawn')),
  reference    text check (reference is null or length(reference) <= 120),
  deadline     date,
  notes        text check (notes is null or length(notes) <= 2000),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create unique index if not exists aro_applications_job on public.aro_applications (job_id) where job_id is not null;
create index if not exists aro_applications_user on public.aro_applications (user_id, created_at desc);
alter table public.aro_applications enable row level security;

-- { profile, version, updated_at }; an empty profile when there is none.
create or replace function public.aro_profile_get(p_user text)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(
    (select jsonb_build_object('profile', data, 'version', version, 'updated_at', updated_at) from aro_profile where user_id = p_user),
    jsonb_build_object('profile', '{}'::jsonb, 'version', 0, 'updated_at', null))
$$;

-- Saves the whole profile (code has checked it). p_version is the version the app edited: an older one is refused, so
-- two devices can't overwrite each other unseen.
create or replace function public.aro_profile_save(p_user text, p_data jsonb, p_version integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_now integer;
begin
  if p_user is null or length(p_user) not between 1 and 128 then return jsonb_build_object('error', 'Sign in first.'); end if;
  if p_data is null or jsonb_typeof(p_data) <> 'object' then return jsonb_build_object('error', 'The profile must be an object.'); end if;
  if octet_length(p_data::text) > 65536 then return jsonb_build_object('error', 'The profile is too long.'); end if;
  select version into v_now from aro_profile where user_id = p_user for update;
  if coalesce(v_now, 0) <> coalesce(p_version, 0) then
    return jsonb_build_object('error', 'Your profile changed on another device. Reload it and try again.', 'conflict', true);
  end if;
  insert into aro_profile (user_id, data) values (p_user, p_data)
  on conflict (user_id) do update set data = excluded.data, version = aro_profile.version + 1, updated_at = now();
  return aro_profile_get(p_user);
end $$;

create or replace function public.aro_profile_delete(p_user text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  delete from aro_profile where user_id = p_user;
  get diagnostics v_n = row_count;
  return v_n > 0;
end $$;

-- Records what a browser task did with an application (one row per task, updated if the task records again).
create or replace function public.aro_application_record(p_user text, p_job uuid, p_row jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  if not exists (select 1 from aro_jobs where id = p_job and user_id = p_user and engine = 'browser.task') then
    return jsonb_build_object('error', 'Browser task not found.');
  end if;
  if (select count(*) from aro_applications where user_id = p_user) >= 2000
     and not exists (select 1 from aro_applications where job_id = p_job) then
    return jsonb_build_object('error', 'You have 2,000 applications recorded. Remove some first.');
  end if;
  insert into aro_applications (user_id, job_id, skill, title, organisation, url, opportunity, eligibility, status, reference, deadline, notes)
  values (p_user, p_job, p_row->>'skill', left(p_row->>'title', 200), left(p_row->>'organisation', 200), left(p_row->>'url', 2000),
          coalesce(p_row->>'opportunity', 'uncertain'), coalesce(p_row->>'eligibility', 'needs_checking'), p_row->>'status',
          left(p_row->>'reference', 120), (p_row->>'deadline')::date, left(p_row->>'notes', 2000))
  on conflict (job_id) where job_id is not null do update set
    title = excluded.title, organisation = excluded.organisation, url = excluded.url, opportunity = excluded.opportunity,
    eligibility = excluded.eligibility, status = excluded.status, reference = excluded.reference, deadline = excluded.deadline,
    notes = excluded.notes, updated_at = now()
  returning id into v_id;
  return jsonb_build_object('id', v_id);
end $$;

-- The user's applications, newest first, with the task's report (asset) when there is one.
create or replace function public.aro_application_list(p_user text, p_limit integer default 100)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(row order by created_at desc), '[]'::jsonb) from (
    select a.created_at, jsonb_build_object('id', a.id, 'job_id', a.job_id, 'asset_id', j.asset_id, 'skill', a.skill, 'title', a.title,
             'organisation', a.organisation, 'url', a.url, 'opportunity', a.opportunity, 'eligibility', a.eligibility,
             'status', a.status, 'reference', a.reference, 'deadline', a.deadline, 'notes', a.notes,
             'created_at', a.created_at, 'updated_at', a.updated_at) as row
      from aro_applications a left join aro_jobs j on j.id = a.job_id
     where a.user_id = p_user
     order by a.created_at desc
     limit least(greatest(coalesce(p_limit, 100), 1), 500)
  ) x
$$;

-- The user changes what they know: the status (for example withdrawn, or submitted after checking), the
-- opportunity's state, the deadline or their notes.
create or replace function public.aro_application_update(p_user text, p_id uuid, p_patch jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from aro_applications where id = p_id and user_id = p_user) then
    return jsonb_build_object('error', 'Application not found.');
  end if;
  update aro_applications set
    status      = coalesce(p_patch->>'status', status),
    opportunity = coalesce(p_patch->>'opportunity', opportunity),
    deadline    = case when p_patch ? 'deadline' then (p_patch->>'deadline')::date else deadline end,
    notes       = case when p_patch ? 'notes' then left(p_patch->>'notes', 2000) else notes end,
    updated_at  = now()
  where id = p_id and user_id = p_user;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.aro_application_delete(p_user text, p_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  delete from aro_applications where id = p_id and user_id = p_user;
  get diagnostics v_n = row_count;
  return v_n > 0;
end $$;

revoke all on table public.aro_profile from public, anon, authenticated;
revoke all on table public.aro_applications from public, anon, authenticated;
revoke execute on function public.aro_profile_get(text) from public, anon, authenticated;
revoke execute on function public.aro_profile_save(text, jsonb, integer) from public, anon, authenticated;
revoke execute on function public.aro_profile_delete(text) from public, anon, authenticated;
revoke execute on function public.aro_application_record(text, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.aro_application_list(text, integer) from public, anon, authenticated;
revoke execute on function public.aro_application_update(text, uuid, jsonb) from public, anon, authenticated;
revoke execute on function public.aro_application_delete(text, uuid) from public, anon, authenticated;
grant execute on function public.aro_profile_get(text) to service_role;
grant execute on function public.aro_profile_save(text, jsonb, integer) to service_role;
grant execute on function public.aro_profile_delete(text) to service_role;
grant execute on function public.aro_application_record(text, uuid, jsonb) to service_role;
grant execute on function public.aro_application_list(text, integer) to service_role;
grant execute on function public.aro_application_update(text, uuid, jsonb) to service_role;
grant execute on function public.aro_application_delete(text, uuid) to service_role;

-- Account deletion covers both tables (applications first: they point at jobs).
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
    'aro_bridge_calls', 'aro_bridge_pairings', 'aro_bridges'
  ]
$$;
