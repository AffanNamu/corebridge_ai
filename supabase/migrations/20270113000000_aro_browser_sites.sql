-- Site rules for ARO's browser (platform stage 7, docs/ARO_SKILLS_PLATFORM.md; code: _shared/browser/sites.ts).
--
-- One row per site and list. user_id null: ARO's own list (added by ARO Group, for example a site whose terms forbid
-- automated use, after checking them); otherwise the user's own rule, set in the app or on the web.
--
--   allow   open the site without the "new site" card (the user's list only; sends still ask every time)
--   ask     ask before every step on the site
--   read    look and follow links only
--   block   never open or use the site
--
-- The strictest rule for a site wins (code, not the database, decides). Only the server reads or writes this table.

create table if not exists public.aro_browser_sites (
  id         uuid primary key default gen_random_uuid(),
  user_id    text check (user_id is null or length(user_id) between 1 and 128),
  host       text not null check (length(host) <= 253 and host ~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$'),
  rule       text not null check (rule in ('allow', 'ask', 'read', 'block')),
  reason     text check (reason is null or length(reason) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint aro_browser_sites_aro_no_allow check (user_id is not null or rule <> 'allow')
);
create unique index if not exists aro_browser_sites_key on public.aro_browser_sites (coalesce(user_id, ''), host);
alter table public.aro_browser_sites enable row level security;

-- The user's rules and ARO's stored list: [{ host, rule, by: 'you' | 'aro', reason }].
create or replace function public.aro_browser_sites_get(p_user text)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('host', host, 'rule', rule, 'by', case when user_id is null then 'aro' else 'you' end,
           'reason', reason, 'updated_at', updated_at) order by user_id nulls first, host), '[]'::jsonb)
    from aro_browser_sites where user_id is null or user_id = p_user
$$;

-- Sets the user's rule for a site (one per site; at most 200).
create or replace function public.aro_browser_site_set(p_user text, p_host text, p_rule text)
returns jsonb language plpgsql security definer set search_path = public as $$
begin
  if p_user is null or length(p_user) not between 1 and 128 then return jsonb_build_object('error', 'Sign in first.'); end if;
  if p_rule is null or p_rule not in ('allow', 'ask', 'read', 'block') then return jsonb_build_object('error', 'Choose allow, ask, read or block.'); end if;
  if p_host is null or length(p_host) > 253 or p_host !~ '^[a-z0-9-]+(\.[a-z0-9-]+)+$' then return jsonb_build_object('error', 'That is not a website address.'); end if;
  if not exists (select 1 from aro_browser_sites where user_id = p_user and host = p_host)
     and (select count(*) from aro_browser_sites where user_id = p_user) >= 200 then
    return jsonb_build_object('error', 'You can keep up to 200 site rules. Remove one first.');
  end if;
  insert into aro_browser_sites (user_id, host, rule) values (p_user, p_host, p_rule)
  on conflict (coalesce(user_id, ''), host) do update set rule = excluded.rule, updated_at = now();
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.aro_browser_site_remove(p_user text, p_host text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_n integer;
begin
  delete from aro_browser_sites where user_id = p_user and host = p_host;
  get diagnostics v_n = row_count;
  return v_n > 0;
end $$;

revoke all on table public.aro_browser_sites from public, anon, authenticated;
revoke execute on function public.aro_browser_sites_get(text) from public, anon, authenticated;
revoke execute on function public.aro_browser_site_set(text, text, text) from public, anon, authenticated;
revoke execute on function public.aro_browser_site_remove(text, text) from public, anon, authenticated;
grant execute on function public.aro_browser_sites_get(text) to service_role;
grant execute on function public.aro_browser_site_set(text, text, text) to service_role;
grant execute on function public.aro_browser_site_remove(text, text) to service_role;

-- Deleting an account deletes its site rules too (ARO's own rows have no user and stay).
create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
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
