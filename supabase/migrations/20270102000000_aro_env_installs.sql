-- ARO environments, E1 (docs/ARO_ENVIRONMENTS.md 3): every tool a sandbox job installed or checked for ARO Code, from
-- the managed catalogue (supabase/functions/_shared/tooling/catalog.json). One row per tool per job, plus an audit
-- entry (env.install), so the user and support can see what ran where, from which source, with which checksum.
-- Additive only: a new table and two functions; nothing existing changes.

create table if not exists public.aro_env_installs (
  id         bigint generated always as identity primary key,
  user_id    text not null,
  session_id text,
  job_id     text,
  tool       text not null check (tool ~ '^[a-z][a-z0-9-]{0,31}$'),
  version    text not null check (length(version) between 1 and 40),
  status     text not null check (status in ('installed', 'present', 'failed')),
  verified   boolean not null default false,
  source     text check (source is null or source ~ '^https://'),
  sha256     text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  place      text not null default 'sandbox' check (place in ('sandbox', 'workspace', 'bridge')),
  detail     jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists aro_env_installs_user on public.aro_env_installs (user_id, created_at desc);
alter table public.aro_env_installs enable row level security;
revoke all on table public.aro_env_installs from anon, authenticated;
grant all on table public.aro_env_installs to service_role;

-- p_records: the sandbox job's `installs` list (at most 12 are kept). Tools found already present are stored but not
-- audited (nothing was downloaded). Kept 180 days.
create or replace function public.aro_env_install_add(p_user text, p_session text, p_job text, p_records jsonb)
returns integer language plpgsql set search_path = public as $$
declare r jsonb; n integer := 0;
begin
  if jsonb_typeof(p_records) <> 'array' then return 0; end if;
  for r in select value from jsonb_array_elements(p_records) limit 12 loop
    if coalesce(r->>'id', '') !~ '^[a-z][a-z0-9-]{0,31}$' or coalesce(r->>'status', '') not in ('installed', 'present', 'failed')
       or length(coalesce(r->>'version', '')) not between 1 and 40 then
      continue;
    end if;
    insert into aro_env_installs (user_id, session_id, job_id, tool, version, status, verified, source, sha256, detail)
    values (p_user, left(p_session, 100), left(p_job, 100), r->>'id', r->>'version', r->>'status', coalesce((r->>'verified')::boolean, false),
            case when r->>'source' ~ '^https://' then left(r->>'source', 500) end,
            case when r->>'sha256' ~ '^[0-9a-f]{64}$' then r->>'sha256' end,
            jsonb_strip_nulls(jsonb_build_object('check', left(r->>'check', 200), 'error', left(r->>'error', 300),
              'bytes', r->'bytes', 'seconds', r->'seconds', 'path', left(r->>'path', 200))));
    n := n + 1;
    if r->>'status' <> 'present' then
      perform aro_audit_add(p_user, 'aro', 'env.install', null, left((r->>'id') || ' ' || (r->>'version'), 300),
        jsonb_strip_nulls(jsonb_build_object('status', r->>'status', 'verified', coalesce((r->>'verified')::boolean, false),
          'sha256', r->>'sha256', 'source', left(r->>'source', 300), 'job', left(p_job, 100), 'session', left(p_session, 100),
          'error', left(r->>'error', 300))));
    end if;
  end loop;
  if random() < 0.01 then delete from aro_env_installs where created_at < now() - interval '180 days'; end if;
  return n;
end $$;

-- p_filter: { session?, limit? (1..200) }
create or replace function public.aro_env_installs_list(p_user text, p_filter jsonb default '{}'::jsonb)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('at', i.created_at, 'tool', i.tool, 'version', i.version, 'status', i.status,
                                               'verified', i.verified, 'source', i.source, 'sha256', i.sha256, 'job_id', i.job_id,
                                               'session_id', i.session_id, 'detail', i.detail) order by i.id desc), '[]'::jsonb)
    from (select * from aro_env_installs
           where user_id = p_user
             and (nullif(p_filter->>'session', '') is null or session_id = p_filter->>'session')
           order by id desc
           limit least(greatest(coalesce((p_filter->>'limit')::integer, 50), 1), 200)) i
$$;

-- Account deletion removes these rows too.
create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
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

do $$
declare f text;
begin
  foreach f in array array['aro_env_install_add(text, text, text, jsonb)', 'aro_env_installs_list(text, jsonb)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
