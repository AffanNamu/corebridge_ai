-- GitHub one-tap connect (docs/GITHUB_APP.md): sign-in states for "Connect GitHub", refreshing a connection's
-- short-lived token by one request at a time, and finding the ARO user behind an @aro comment (webhooks).

-- A sign-in in progress: the random state GitHub sends back, stored as its SHA-256 only, single use, 15 minutes.
create table if not exists public.aro_oauth_states (
  state_hash text primary key,
  user_id    text not null,
  provider   text not null check (provider ~ '^[a-z_]{2,30}$'),
  created_at timestamptz not null default now()
);
create index if not exists aro_oauth_states_user on public.aro_oauth_states (user_id, created_at desc);
alter table public.aro_oauth_states enable row level security;
revoke all on table public.aro_oauth_states from anon, authenticated;
grant all on table public.aro_oauth_states to service_role;

create or replace function public.aro_oauth_state_create(p_user text, p_provider text)
returns text language plpgsql set search_path = public as $$
declare s text := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
begin
  delete from aro_oauth_states where created_at < now() - interval '15 minutes';
  if (select count(*) from aro_oauth_states where user_id = p_user) >= 10 then
    delete from aro_oauth_states where state_hash in (select state_hash from aro_oauth_states where user_id = p_user order by created_at limit 1);
  end if;
  insert into aro_oauth_states (state_hash, user_id, provider) values (encode(sha256(convert_to(s, 'UTF8')), 'hex'), p_user, p_provider);
  return s;
end $$;

-- The user a state belongs to (and the state is used up), or null when it is unknown, used or older than 15 minutes.
create or replace function public.aro_oauth_state_take(p_state text, p_provider text)
returns text language plpgsql set search_path = public as $$
declare u text;
begin
  delete from aro_oauth_states
   where state_hash = encode(sha256(convert_to(coalesce(p_state, ''), 'UTF8')), 'hex') and provider = p_provider
     and created_at > now() - interval '15 minutes'
  returning user_id into u;
  return u;
end $$;

-- Refreshing: one request refreshes, the others wait for its result (GitHub rotates the refresh token).
alter table public.aro_connections add column if not exists refreshing_until timestamptz;

create or replace function public.aro_connection_refresh_claim(p_user text, p_id uuid)
returns boolean language sql set search_path = public as $$
  update aro_connections set refreshing_until = now() + interval '30 seconds'
   where id = p_id and user_id = p_user and (refreshing_until is null or refreshing_until < now())
  returning true
$$;

create or replace function public.aro_connection_reseal(p_user text, p_id uuid, p_sealed text)
returns boolean language sql set search_path = public as $$
  update aro_connections set sealed_credential = p_sealed, refreshing_until = null, status = 'ok', updated_at = now()
   where id = p_id and user_id = p_user
  returning true
$$;

create or replace function public.aro_connection_refresh_release(p_user text, p_id uuid)
returns void language sql set search_path = public as $$
  update aro_connections set refreshing_until = null where id = p_id and user_id = p_user
$$;

-- A token refresh isn't a change the user made: not in the activity log.
create or replace function public.aro_connections_audit()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform aro_audit_add(new.user_id, 'user', 'connection.added', null, new.provider || ':' || new.host,
      jsonb_build_object('login', new.account_login, 'kind', new.kind, 'auth', new.auth, 'encrypted', true));
    return new;
  elsif tg_op = 'UPDATE' then
    if new.sealed_credential is distinct from old.sealed_credential and not (old.refreshing_until is not null and new.refreshing_until is null) then
      perform aro_audit_add(new.user_id, 'user', 'connection.updated', null, new.provider || ':' || new.host, jsonb_build_object('login', new.account_login));
    end if;
    return new;
  end if;
  perform aro_audit_add(old.user_id, 'user', 'connection.removed', null, old.provider || ':' || old.host, jsonb_build_object('login', old.account_login));
  return old;
end $$;

-- The ARO user who connected this GitHub account (an @aro comment's author), most recently connected first.
create or replace function public.aro_connection_owner(p_provider text, p_host text, p_account_id text)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('user_id', user_id, 'id', id, 'status', status) from aro_connections
   where provider = p_provider and host = p_host and account_id = p_account_id and kind = 'source'
   order by updated_at desc limit 1
$$;

create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
    'aro_oauth_states',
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
  foreach f in array array[
    'aro_oauth_state_create(text, text)', 'aro_oauth_state_take(text, text)', 'aro_connection_refresh_claim(text, uuid)',
    'aro_connection_reseal(text, uuid, text)', 'aro_connection_refresh_release(text, uuid)', 'aro_connection_owner(text, text, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
