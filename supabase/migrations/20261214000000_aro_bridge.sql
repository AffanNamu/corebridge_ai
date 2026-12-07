-- ARO Bridge: lets ARO Code use tools that only run on the user's own computer (Blender through blender-mcp,
-- other local MCP servers). The user runs the small aro-bridge program; it pairs once with a short code shown in the
-- app, then asks ARO for work (outbound only, so no open ports and no tunnels). When the agent calls one of the
-- bridge's tools, the call waits in aro_bridge_calls until the bridge claims it and sends the result back.
--
-- The bridge only runs the servers the user configured on their computer; ARO can call their tools, never add commands.
-- Codes and tokens are stored as SHA-256 hashes (computed by the aro-bridge function). All functions: service_role only.

create table if not exists public.aro_bridges (
  id          uuid        primary key default gen_random_uuid(),
  user_id     text        not null,
  name        text        not null check (length(name) between 1 and 60),
  token_hash  text        not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  tools       jsonb       not null default '[]'::jsonb,
  created_at  timestamptz not null default now(),
  last_seen   timestamptz,
  revoked_at  timestamptz
);
create index if not exists aro_bridges_user on public.aro_bridges (user_id, created_at desc);

create table if not exists public.aro_bridge_pairings (
  code_hash   text        primary key check (code_hash ~ '^[0-9a-f]{64}$'),
  user_id     text        not null,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  used_at     timestamptz
);
create index if not exists aro_bridge_pairings_user on public.aro_bridge_pairings (user_id, created_at desc);

create table if not exists public.aro_bridge_calls (
  id          uuid        primary key default gen_random_uuid(),
  user_id     text        not null,
  bridge_id   uuid        not null references public.aro_bridges(id) on delete cascade,
  server      text        not null check (length(server) between 1 and 60),
  tool        text        not null check (length(tool) between 1 and 128),
  args        jsonb       not null default '{}'::jsonb,
  status      text        not null default 'queued' check (status in ('queued', 'running', 'done', 'failed', 'expired')),
  result      jsonb,
  created_at  timestamptz not null default now(),
  claimed_at  timestamptz,
  finished_at timestamptz
);
create index if not exists aro_bridge_calls_queue on public.aro_bridge_calls (bridge_id, status, created_at);
create index if not exists aro_bridge_calls_user on public.aro_bridge_calls (user_id, created_at desc);

alter table public.aro_bridges enable row level security;
alter table public.aro_bridge_pairings enable row level security;
alter table public.aro_bridge_calls enable row level security;
revoke all on public.aro_bridges, public.aro_bridge_pairings, public.aro_bridge_calls from public, anon, authenticated;

-- A bridge counts as online when it asked for work in the last minute (it asks about every 20 seconds).
create or replace function public.aro_bridge_online(p_last_seen timestamptz)
returns boolean language sql stable as $$
  select p_last_seen is not null and p_last_seen > now() - interval '60 seconds'
$$;

-- The app asks for a pairing code (valid 10 minutes). At most 10 codes an hour, and 5 bridges per user.
create or replace function public.aro_bridge_pair_start(p_user text, p_code_hash text, p_minutes integer default 10)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_expires timestamptz := now() + make_interval(mins => least(greatest(coalesce(p_minutes, 10), 1), 30));
begin
  if (select count(*) from aro_bridge_pairings where user_id = p_user and created_at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('error', 'Too many pairing codes this hour. Please wait a little and try again.');
  end if;
  if (select count(*) from aro_bridges where user_id = p_user and revoked_at is null) >= 5 then
    return jsonb_build_object('error', 'You already have 5 computers connected. Remove one first.');
  end if;
  delete from aro_bridge_pairings where expires_at < now() - interval '1 day';
  insert into aro_bridge_pairings (code_hash, user_id, expires_at) values (p_code_hash, p_user, v_expires);
  return jsonb_build_object('expires_at', v_expires);
end $$;

-- The bridge program trades the code for its own token (the code works once).
create or replace function public.aro_bridge_pair_finish(p_code_hash text, p_token_hash text, p_name text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_user text;
  v_id   uuid;
begin
  update aro_bridge_pairings set used_at = now()
   where code_hash = p_code_hash and used_at is null and expires_at > now()
  returning user_id into v_user;
  if v_user is null then
    return jsonb_build_object('error', 'That code is wrong or has expired. Get a new one in ARO: Connected tools → Connect your computer.');
  end if;
  insert into aro_bridges (user_id, name, token_hash, last_seen)
  values (v_user, left(coalesce(nullif(trim(p_name), ''), 'My computer'), 60), p_token_hash, now())
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'user_id', v_user);
end $$;

-- The bridge checks in (and reports its tools when they change). Returns null for an unknown or removed bridge.
create or replace function public.aro_bridge_seen(p_token_hash text, p_tools jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  b aro_bridges;
begin
  update aro_bridges
     set last_seen = now(),
         tools = case when p_tools is not null and jsonb_typeof(p_tools) = 'array' then p_tools else tools end
   where token_hash = p_token_hash and revoked_at is null
  returning * into b;
  if b.id is null then return null; end if;
  -- Calls nobody picked up in 5 minutes, or that never finished in 15, are given up.
  update aro_bridge_calls set status = 'expired', finished_at = now()
   where bridge_id = b.id and ((status = 'queued' and created_at < now() - interval '5 minutes')
                            or (status = 'running' and claimed_at < now() - interval '15 minutes'));
  delete from aro_bridge_calls where bridge_id = b.id and finished_at < now() - interval '1 day';
  return jsonb_build_object('id', b.id, 'user_id', b.user_id, 'name', b.name);
end $$;

-- The bridge takes the oldest waiting call (if any).
create or replace function public.aro_bridge_claim(p_token_hash text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_bridge uuid;
  c        aro_bridge_calls;
begin
  select id into v_bridge from aro_bridges where token_hash = p_token_hash and revoked_at is null;
  if v_bridge is null then return null; end if;
  select * into c from aro_bridge_calls
   where bridge_id = v_bridge and status = 'queued' and created_at > now() - interval '5 minutes'
   order by created_at limit 1 for update skip locked;
  if c.id is null then return null; end if;
  update aro_bridge_calls set status = 'running', claimed_at = now() where id = c.id;
  return jsonb_build_object('id', c.id, 'server', c.server, 'tool', c.tool, 'args', c.args);
end $$;

create or replace function public.aro_bridge_finish(p_token_hash text, p_call uuid, p_ok boolean, p_result jsonb)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update aro_bridge_calls c set status = case when p_ok then 'done' else 'failed' end, result = p_result, finished_at = now()
    from aro_bridges b
   where c.id = p_call and c.bridge_id = b.id and b.token_hash = p_token_hash and b.revoked_at is null
     and c.status = 'running';
  return found;
end $$;

-- The agent queues a call for one of the user's online bridges (at most 10 waiting or running per bridge).
create or replace function public.aro_bridge_enqueue(p_user text, p_bridge uuid, p_server text, p_tool text, p_args jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  b    aro_bridges;
  v_id uuid;
begin
  select * into b from aro_bridges where id = p_bridge and user_id = p_user and revoked_at is null;
  if b.id is null then return jsonb_build_object('error', 'That computer is no longer connected to ARO.'); end if;
  if not aro_bridge_online(b.last_seen) then
    return jsonb_build_object('error', format('%s is offline. Start aro-bridge on it and try again.', b.name));
  end if;
  if (select count(*) from aro_bridge_calls where bridge_id = b.id and status in ('queued', 'running')) >= 10 then
    return jsonb_build_object('error', format('%s is busy with 10 tool calls. Wait for them to finish.', b.name));
  end if;
  insert into aro_bridge_calls (user_id, bridge_id, server, tool, args)
  values (p_user, b.id, p_server, p_tool, coalesce(p_args, '{}'::jsonb))
  returning id into v_id;
  return jsonb_build_object('id', v_id);
end $$;

create or replace function public.aro_bridge_call_get(p_user text, p_call uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('status', status, 'result', result, 'server', server, 'tool', tool)
    from aro_bridge_calls where id = p_call and user_id = p_user
$$;

create or replace function public.aro_bridge_list(p_user text)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', id, 'name', name, 'online', aro_bridge_online(last_seen), 'last_seen', last_seen,
           'created_at', created_at, 'tools', tools) order by created_at desc), '[]'::jsonb)
    from aro_bridges where user_id = p_user and revoked_at is null
$$;

-- Removing a computer: its token stops working at once and its waiting calls are given up.
create or replace function public.aro_bridge_revoke(p_user text, p_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update aro_bridges set revoked_at = now(), tools = '[]'::jsonb where id = p_id and user_id = p_user and revoked_at is null;
  if not found then return false; end if;
  update aro_bridge_calls set status = 'expired', finished_at = now() where bridge_id = p_id and status in ('queued', 'running');
  return true;
end $$;

-- Account deletion covers the bridge tables too.
create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
    'aro_job_plans', 'aro_jobs', 'aro_asset_links', 'aro_assets', 'aro_projects',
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
    'aro_bridge_online(timestamptz)', 'aro_bridge_pair_start(text, text, integer)', 'aro_bridge_pair_finish(text, text, text)',
    'aro_bridge_seen(text, jsonb)', 'aro_bridge_claim(text)', 'aro_bridge_finish(text, uuid, boolean, jsonb)',
    'aro_bridge_enqueue(text, uuid, text, text, jsonb)', 'aro_bridge_call_get(text, uuid)', 'aro_bridge_list(text)',
    'aro_bridge_revoke(text, uuid)', 'aro_account_tables()'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
