-- Connected accounts on code hosts and deploy platforms (docs/DEVELOPER_PLATFORM_INTEGRATIONS.md, 3.5).
--
-- The credential (a token, later OAuth tokens) is sealed by the server with AES-256-GCM bound to the connection id
-- (_shared/secret_box.ts) before it gets here, and never goes back to the app: clients only see the account, host,
-- scopes and status. App users have no access to the table; only the server's functions do.
-- Adding, updating and removing a connection is written to the audit log by the database itself.

create table public.aro_connections (
  id                uuid primary key,
  user_id           text not null,
  provider          text not null check (provider ~ '^[a-z_]{2,30}$'),
  kind              text not null check (kind in ('source', 'deploy')),
  host              text not null check (host ~ '^[a-z0-9.-]{1,253}(:[0-9]{1,5})?$'),
  auth              text not null check (auth in ('token', 'oauth')),
  account_login     text not null default '' check (length(account_login) <= 200),
  account_id        text not null default '' check (length(account_id) <= 200),
  scopes            text[] not null default '{}',
  sealed_credential text not null check (length(sealed_credential) between 10 and 20000),
  status            text not null default 'ok' check (status in ('ok', 'needs_reauth')),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  last_used_at      timestamptz
);
create unique index aro_connections_account on public.aro_connections (user_id, provider, host, account_id);
create index aro_connections_user on public.aro_connections (user_id, created_at);
alter table public.aro_connections enable row level security;
revoke all on table public.aro_connections from anon, authenticated;
grant all on table public.aro_connections to service_role;

-- A build's copy of a credential remembers the connection it came from, so disconnecting also takes it away from
-- running builds (they stop with "the key is gone" instead of carrying on).
alter table public.aro_job_secrets add column if not exists connection_id uuid references public.aro_connections (id) on delete cascade;

create or replace function public.aro_connection_json(c aro_connections)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('id', c.id, 'provider', c.provider, 'kind', c.kind, 'host', c.host, 'auth', c.auth,
    'login', c.account_login, 'scopes', to_jsonb(c.scopes), 'status', c.status,
    'created_at', c.created_at, 'updated_at', c.updated_at, 'last_used_at', c.last_used_at)
$$;

-- The id of an existing connection to the same account, so reconnecting keeps its id (and running builds).
create or replace function public.aro_connection_find(p_user text, p_provider text, p_host text, p_account_id text)
returns uuid language sql stable set search_path = public as $$
  select id from aro_connections where user_id = p_user and provider = p_provider and host = p_host and account_id = coalesce(p_account_id, '')
$$;

-- Adds a connection, or updates the one with that id (same user only).
create or replace function public.aro_connection_save(
  p_user text, p_id uuid, p_provider text, p_kind text, p_host text, p_auth text,
  p_login text, p_account_id text, p_scopes jsonb, p_sealed text)
returns jsonb language plpgsql set search_path = public as $$
declare c aro_connections;
begin
  if exists (select 1 from aro_connections where id = p_id and user_id <> p_user) then
    return jsonb_build_object('error', 'Connection not found.');
  end if;
  if (select count(*) from aro_connections where user_id = p_user and id <> p_id) >= 20 then
    return jsonb_build_object('error', 'You have 20 connections. Remove one first.');
  end if;
  insert into aro_connections (id, user_id, provider, kind, host, auth, account_login, account_id, scopes, sealed_credential)
  values (p_id, p_user, p_provider, p_kind, lower(p_host), p_auth, coalesce(p_login, ''), coalesce(p_account_id, ''),
          coalesce(array(select jsonb_array_elements_text(case when jsonb_typeof(p_scopes) = 'array' then p_scopes else '[]'::jsonb end)), '{}'), p_sealed)
  on conflict (id) do update set account_login = excluded.account_login, scopes = excluded.scopes,
    sealed_credential = excluded.sealed_credential, auth = excluded.auth,
    -- p_account_id null: only sealed again with a new server key, so the status stays as it was.
    status = case when p_account_id is null then aro_connections.status else 'ok' end, updated_at = now()
  returning * into c;
  return jsonb_build_object('connection', aro_connection_json(c));
end $$;

-- p_kind: 'source', 'deploy' or null for both.
create or replace function public.aro_connection_list(p_user text, p_kind text default null)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(aro_connection_json(c) order by c.created_at), '[]'::jsonb)
    from aro_connections c where c.user_id = p_user and (p_kind is null or c.kind = p_kind)
$$;

-- The sealed credential, for the server only (and only the owner's). Marks the connection as used.
create or replace function public.aro_connection_secret(p_user text, p_id uuid)
returns jsonb language plpgsql set search_path = public as $$
declare c aro_connections;
begin
  update aro_connections set last_used_at = now()
   where id = p_id and user_id = p_user and (last_used_at is null or last_used_at < now() - interval '1 minute');
  select * into c from aro_connections where id = p_id and user_id = p_user;
  if c.id is null then return null; end if;
  return aro_connection_json(c) || jsonb_build_object('sealed', c.sealed_credential);
end $$;

create or replace function public.aro_connection_mark(p_user text, p_id uuid, p_status text)
returns boolean language sql set search_path = public as $$
  update aro_connections set status = p_status, updated_at = now() where id = p_id and user_id = p_user and p_status in ('ok', 'needs_reauth')
  returning true
$$;

-- Removes a connection; builds holding a copy of its credential lose it (on delete cascade).
create or replace function public.aro_connection_delete(p_user text, p_id uuid)
returns boolean language plpgsql set search_path = public as $$
begin
  delete from aro_connections where id = p_id and user_id = p_user;
  return found;
end $$;

create or replace function public.aro_connections_audit()
returns trigger language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    perform aro_audit_add(new.user_id, 'user', 'connection.added', null, new.provider || ':' || new.host,
      jsonb_build_object('login', new.account_login, 'kind', new.kind, 'auth', new.auth, 'encrypted', true));
    return new;
  elsif tg_op = 'UPDATE' then
    if new.sealed_credential is distinct from old.sealed_credential then
      perform aro_audit_add(new.user_id, 'user', 'connection.updated', null, new.provider || ':' || new.host, jsonb_build_object('login', new.account_login));
    end if;
    return new;
  end if;
  perform aro_audit_add(old.user_id, 'user', 'connection.removed', null, old.provider || ':' || old.host, jsonb_build_object('login', old.account_login));
  return old;
end $$;
drop trigger if exists aro_connections_audit on public.aro_connections;
create trigger aro_connections_audit after insert or update or delete on public.aro_connections
  for each row execute function public.aro_connections_audit();

-- A build's copy of a credential, now with the connection it came from.
create or replace function public.aro_job_secret_put(p_user text, p_job uuid, p_sealed text, p_connection uuid)
returns boolean language plpgsql set search_path = public as $$
begin
  if not exists (select 1 from aro_jobs where id = p_job and user_id = p_user and not aro_job_terminal(state)) then return false; end if;
  if p_connection is not null and not exists (select 1 from aro_connections where id = p_connection and user_id = p_user) then return false; end if;
  insert into aro_job_secrets (job_id, user_id, sealed, connection_id) values (p_job, p_user, p_sealed, p_connection)
    on conflict (job_id) do update set sealed = excluded.sealed, connection_id = excluded.connection_id, created_at = now();
  return true;
end $$;

-- ------------------------------------------------------------------ account deletion covers the new table

create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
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
    'aro_connection_json(aro_connections)', 'aro_connection_find(text, text, text, text)',
    'aro_connection_save(text, uuid, text, text, text, text, text, text, jsonb, text)', 'aro_connection_list(text, text)',
    'aro_connection_secret(text, uuid)', 'aro_connection_mark(text, uuid, text)', 'aro_connection_delete(text, uuid)',
    'aro_connections_audit()', 'aro_job_secret_put(text, uuid, text, uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
