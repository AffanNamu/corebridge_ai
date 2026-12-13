-- ARO Connect, phase A (docs/ARO_CONNECT.md): the user's MCP tool servers are kept on the server like other connections
-- (sealed address and headers, kind 'mcp'), instead of on the device and in Firestore. Each server's tools are pinned:
-- ARO stores a fingerprint of every tool the user approved, and a tool whose definition changes (or a new tool) is not
-- offered to the model again until the user looks at it.

alter table public.aro_connections drop constraint if exists aro_connections_kind_check;
alter table public.aro_connections add constraint aro_connections_kind_check check (kind in ('source', 'deploy', 'service', 'mcp', 'api'));
alter table public.aro_connections drop constraint if exists aro_connections_auth_check;
alter table public.aro_connections add constraint aro_connections_auth_check check (auth in ('token', 'oauth', 'header', 'none'));
alter table public.aro_connections add column if not exists last_checked_at timestamptz;
alter table public.aro_connections add column if not exists last_error text check (last_error is null or length(last_error) <= 500);

create or replace function public.aro_connection_json(c aro_connections)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('id', c.id, 'provider', c.provider, 'kind', c.kind, 'host', c.host, 'auth', c.auth,
    'login', c.account_login, 'scopes', to_jsonb(c.scopes), 'status', c.status,
    'created_at', c.created_at, 'updated_at', c.updated_at, 'last_used_at', c.last_used_at,
    'last_checked_at', c.last_checked_at, 'last_error', c.last_error)
$$;

-- One tool of a connected server, as the user approved it.
create table public.aro_connector_ops (
  connection_id uuid not null references public.aro_connections (id) on delete cascade,
  user_id       text not null,
  op            text not null check (length(op) between 1 and 128),
  -- The class in use, and the one ARO's rules gave (so the app can show what the user changed).
  cls           text not null check (cls in ('read', 'write', 'admin', 'destructive', 'financial')),
  aro_cls       text not null check (aro_cls in ('read', 'write', 'admin', 'destructive', 'financial')),
  enabled       boolean not null default false,
  -- Fingerprint of the definition the server offers now, and of the one the user approved.
  def_hash      text not null check (def_hash ~ '^[0-9a-f]{64}$'),
  approved_hash text check (approved_hash is null or approved_hash ~ '^[0-9a-f]{64}$'),
  -- What the user sees when reviewing: cleaned description, hints, flags. Never secrets.
  definition    jsonb not null default '{}'::jsonb check (length(definition::text) <= 8000),
  updated_at    timestamptz not null default now(),
  primary key (connection_id, op)
);
create index aro_connector_ops_user on public.aro_connector_ops (user_id);
alter table public.aro_connector_ops enable row level security;
revoke all on table public.aro_connector_ops from anon, authenticated;
grant all on table public.aro_connector_ops to service_role;

create or replace function public.aro_connector_op_json(o aro_connector_ops)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('op', o.op, 'cls', o.cls, 'aro_cls', o.aro_cls, 'enabled', o.enabled, 'def_hash', o.def_hash,
    'state', case when o.approved_hash is null then 'new' when o.approved_hash <> o.def_hash then 'changed' else 'approved' end,
    'usable', o.enabled and o.approved_hash = o.def_hash, 'definition', o.definition, 'updated_at', o.updated_at)
$$;

create or replace function public.aro_connector_ops_list(p_user text, p_connection uuid)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(aro_connector_op_json(o) order by o.op), '[]'::jsonb)
    from aro_connector_ops o where o.connection_id = p_connection and o.user_id = p_user
$$;

-- Records what a server offers now. New tools start switched off; a tool whose fingerprint changed gets ARO's class
-- back and is held until the user approves the new version; tools the server no longer offers are dropped.
-- p_ops: [{op, cls, def_hash, definition}]
create or replace function public.aro_connector_ops_sync(p_user text, p_connection uuid, p_ops jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  e jsonb;
  ops text[] := '{}';
begin
  if not exists (select 1 from aro_connections where id = p_connection and user_id = p_user and kind in ('mcp', 'api')) then
    return jsonb_build_object('error', 'Connection not found.');
  end if;
  if jsonb_typeof(p_ops) <> 'array' or jsonb_array_length(p_ops) > 64 then
    return jsonb_build_object('error', 'Too many tools.');
  end if;
  for e in select * from jsonb_array_elements(p_ops) loop
    ops := ops || (e->>'op');
    insert into aro_connector_ops (connection_id, user_id, op, cls, aro_cls, def_hash, definition)
    values (p_connection, p_user, e->>'op', e->>'cls', e->>'cls', e->>'def_hash', coalesce(e->'definition', '{}'::jsonb))
    on conflict (connection_id, op) do update set
      def_hash = excluded.def_hash, definition = excluded.definition, aro_cls = excluded.aro_cls,
      cls = excluded.aro_cls, updated_at = now()
    where aro_connector_ops.def_hash <> excluded.def_hash;
  end loop;
  delete from aro_connector_ops where connection_id = p_connection and user_id = p_user and not (op = any(ops));
  return jsonb_build_object('ops', aro_connector_ops_list(p_user, p_connection));
end $$;

-- The user's decisions: switch tools on or off, set their class, and approve the version they looked at.
-- A decision only applies when its fingerprint is the one stored now, so a tool that changed after the user loaded the
-- list is not approved by mistake. p_ops: [{op, def_hash, enabled, cls}]
create or replace function public.aro_connector_ops_review(p_user text, p_connection uuid, p_ops jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  e jsonb;
  n int := 0;
  stale int := 0;
  changed jsonb := '[]'::jsonb;
  o aro_connector_ops;
  target text;
begin
  select provider || ':' || host || ' ' || account_login into target from aro_connections
   where id = p_connection and user_id = p_user and kind in ('mcp', 'api');
  if target is null then return jsonb_build_object('error', 'Connection not found.'); end if;
  if jsonb_typeof(p_ops) <> 'array' or jsonb_array_length(p_ops) > 64 then
    return jsonb_build_object('error', 'Too many tools.');
  end if;
  for e in select * from jsonb_array_elements(p_ops) loop
    if coalesce(e->>'cls', '') not in ('read', 'write', 'admin', 'destructive', 'financial') then continue; end if;
    update aro_connector_ops set enabled = coalesce((e->>'enabled')::boolean, false), cls = e->>'cls',
           approved_hash = def_hash, updated_at = now()
     where connection_id = p_connection and user_id = p_user and op = e->>'op' and def_hash = e->>'def_hash'
    returning * into o;
    if found then
      n := n + 1;
      if o.cls <> o.aro_cls and jsonb_array_length(changed) < 20 then
        changed := changed || jsonb_build_object('op', left(o.op, 60), 'cls', o.cls, 'aro', o.aro_cls);
      end if;
    else
      stale := stale + 1;
    end if;
  end loop;
  perform aro_audit_add(p_user, 'user', 'connector.review', null, left(target, 200),
    jsonb_build_object('approved', n, 'stale', stale, 'class_changes', changed));
  return jsonb_build_object('approved', n, 'stale', stale, 'ops', aro_connector_ops_list(p_user, p_connection));
end $$;

-- Health: when the server was last reached, and what went wrong if it wasn't.
create or replace function public.aro_connection_checked(p_user text, p_id uuid, p_error text)
returns boolean language sql set search_path = public as $$
  update aro_connections set last_checked_at = now(), last_error = left(nullif(p_error, ''), 500)
   where id = p_id and user_id = p_user
  returning true
$$;

create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
    'aro_oauth_states', 'aro_connector_ops',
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
    'aro_connection_json(aro_connections)', 'aro_connector_op_json(aro_connector_ops)',
    'aro_connector_ops_list(text, uuid)', 'aro_connector_ops_sync(text, uuid, jsonb)',
    'aro_connector_ops_review(text, uuid, jsonb)', 'aro_connection_checked(text, uuid, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
