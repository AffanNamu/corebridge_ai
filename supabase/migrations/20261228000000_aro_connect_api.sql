-- ARO Connect, phase D (docs/ARO_CONNECT.md): web APIs connected from an OpenAPI description or a GraphQL schema.
-- The connection itself is a row in aro_connections (kind 'api'; base address, keys or tokens sealed as for tool
-- servers), and its operations are pinned in aro_connector_ops like tool-server tools. This table keeps the operations
-- the user picked, compiled by ARO (method, path, parameters, the GraphQL document, input schema, class), plus where the
-- description came from so it can be read again. No secrets: those stay in the sealed credential.

create table if not exists public.aro_connectors (
  connection_id uuid primary key references public.aro_connections (id) on delete cascade,
  user_id       text not null,
  way           text not null check (way in ('openapi', 'graphql')),
  -- The description's address (OpenAPI) or the endpoint (GraphQL); null for an uploaded file.
  source_url    text check (source_url is null or (source_url ~ '^https://' and length(source_url) <= 1000)),
  title         text not null default '' check (length(title) <= 200),
  -- { ops: [...], auth: { type, in?, name?, oauth? } } as compiled by ARO; at most 64 operations.
  spec          jsonb not null check (jsonb_typeof(spec) = 'object' and length(spec::text) <= 600000),
  updated_at    timestamptz not null default now()
);
create index if not exists aro_connectors_user on public.aro_connectors (user_id);
alter table public.aro_connectors enable row level security;
revoke all on table public.aro_connectors from anon, authenticated;
grant all on table public.aro_connectors to service_role;

-- Saves an API's operations (the connection must be the user's own, of kind 'api').
create or replace function public.aro_connector_put(p_user text, p_connection uuid, p_way text, p_source text, p_title text, p_spec jsonb)
returns boolean language plpgsql set search_path = public as $$
begin
  if not exists (select 1 from aro_connections where id = p_connection and user_id = p_user and kind = 'api') then
    return false;
  end if;
  if jsonb_typeof(p_spec->'ops') <> 'array' or jsonb_array_length(p_spec->'ops') > 64 then
    raise exception 'too many operations';
  end if;
  insert into aro_connectors (connection_id, user_id, way, source_url, title, spec)
  values (p_connection, p_user, p_way, nullif(p_source, ''), left(coalesce(p_title, ''), 200), p_spec)
  on conflict (connection_id) do update set way = excluded.way, source_url = excluded.source_url, title = excluded.title,
    spec = excluded.spec, updated_at = now()
  where aro_connectors.user_id = p_user;
  return true;
end $$;

create or replace function public.aro_connector_get(p_user text, p_connection uuid)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('way', way, 'source_url', source_url, 'title', title, 'spec', spec, 'updated_at', updated_at)
    from aro_connectors where connection_id = p_connection and user_id = p_user
$$;

-- What the app lists next to each API connection (no operations).
create or replace function public.aro_connector_list(p_user text)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', connection_id, 'way', way, 'source_url', source_url, 'title', title,
    'ops', jsonb_array_length(spec->'ops'), 'auth', spec->'auth'->>'type', 'updated_at', updated_at) order by updated_at), '[]'::jsonb)
    from aro_connectors where user_id = p_user
$$;

create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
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
  foreach f in array array[
    'aro_connector_put(text, uuid, text, text, text, jsonb)', 'aro_connector_get(text, uuid)', 'aro_connector_list(text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
