-- ARO Cloud Browser (platform stage 7, docs/ARO_SKILLS_PLATFORM.md): a browser.task can run on a computer in ARO's
-- cloud instead of the user's own. Nothing runs until a task asks for it: ARO makes a one-session token, starts one
-- RunPod worker (infra/cloud_browser) with it, and the worker runs ARO Bridge in its cloud mode with one headless
-- Chromium. It switches itself off after a few idle minutes or at its time limit, and ARO ends it when the task is done.
--
-- A cloud session is an aro_bridges row of kind 'cloud' with an end time. Past that time, or once ARO stops it, its
-- token no longer works, so the worker sees 401 and switches off. Cloud sessions never count toward the 5 computers a
-- user can pair, and the user's own browser tasks never pick a cloud session by mistake (the engine asks for it by id).

alter table public.aro_bridges add column if not exists kind text not null default 'computer';
alter table public.aro_bridges add column if not exists expires_at timestamptz;
alter table public.aro_bridges add column if not exists runpod_job text check (runpod_job is null or length(runpod_job) <= 200);
do $$ begin
  alter table public.aro_bridges add constraint aro_bridges_kind check (kind in ('computer', 'cloud'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.aro_bridges add constraint aro_bridges_cloud_ends check (kind = 'computer' or expires_at is not null);
exception when duplicate_object then null; end $$;
create index if not exists aro_bridges_cloud on public.aro_bridges (user_id, created_at desc) where kind = 'cloud';

-- A token works while its bridge is not removed and, for a cloud session, before its end time.
create or replace function public.aro_bridge_live(b public.aro_bridges)
returns boolean language sql stable as $$
  select b.revoked_at is null and (b.kind = 'computer' or b.expires_at > now())
$$;

-- Pairing: the limit of 5 counts the user's own computers only.
create or replace function public.aro_bridge_pair_start(p_user text, p_code_hash text, p_minutes integer default 10)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_expires timestamptz := now() + make_interval(mins => least(greatest(coalesce(p_minutes, 10), 1), 30));
begin
  if (select count(*) from aro_bridge_pairings where user_id = p_user and created_at > now() - interval '1 hour') >= 10 then
    return jsonb_build_object('error', 'Too many pairing codes this hour. Please wait a little and try again.');
  end if;
  if (select count(*) from aro_bridges where user_id = p_user and revoked_at is null and kind = 'computer') >= 5 then
    return jsonb_build_object('error', 'You already have 5 computers connected. Remove one first.');
  end if;
  delete from aro_bridge_pairings where expires_at < now() - interval '1 day';
  insert into aro_bridge_pairings (code_hash, user_id, expires_at) values (p_code_hash, p_user, v_expires);
  return jsonb_build_object('expires_at', v_expires);
end $$;

create or replace function public.aro_bridge_seen(p_token_hash text, p_tools jsonb default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  b aro_bridges;
begin
  update aro_bridges a
     set last_seen = now(),
         tools = case when p_tools is not null and jsonb_typeof(p_tools) = 'array' then p_tools else a.tools end
   where a.token_hash = p_token_hash and aro_bridge_live(a)
  returning * into b;
  if b.id is null then return null; end if;
  -- Calls nobody picked up in 5 minutes, or that never finished in 15, are given up.
  update aro_bridge_calls set status = 'expired', finished_at = now()
   where bridge_id = b.id and ((status = 'queued' and created_at < now() - interval '5 minutes')
                            or (status = 'running' and claimed_at < now() - interval '15 minutes'));
  delete from aro_bridge_calls where bridge_id = b.id and finished_at < now() - interval '1 day';
  return jsonb_build_object('id', b.id, 'user_id', b.user_id, 'name', b.name, 'kind', b.kind);
end $$;

create or replace function public.aro_bridge_claim(p_token_hash text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_bridge uuid;
  c        aro_bridge_calls;
begin
  select id into v_bridge from aro_bridges a where a.token_hash = p_token_hash and aro_bridge_live(a);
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
   where c.id = p_call and c.bridge_id = b.id and b.token_hash = p_token_hash and aro_bridge_live(b)
     and c.status = 'running';
  return found;
end $$;

create or replace function public.aro_bridge_enqueue(p_user text, p_bridge uuid, p_server text, p_tool text, p_args jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  b    aro_bridges;
  v_id uuid;
begin
  select * into b from aro_bridges a where a.id = p_bridge and a.user_id = p_user and aro_bridge_live(a);
  if b.id is null then
    return jsonb_build_object('error', case when exists (select 1 from aro_bridges where id = p_bridge and user_id = p_user and kind = 'cloud')
      then 'That cloud browser session has ended.' else 'That computer is no longer connected to ARO.' end);
  end if;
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

-- The list says which entries are cloud sessions; one that has ended is no longer shown.
create or replace function public.aro_bridge_list(p_user text)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', a.id, 'name', a.name, 'online', aro_bridge_online(a.last_seen), 'last_seen', a.last_seen,
           'created_at', a.created_at, 'tools', a.tools, 'kind', a.kind, 'expires_at', a.expires_at)
           order by a.created_at desc), '[]'::jsonb)
    from aro_bridges a where a.user_id = p_user and aro_bridge_live(a)
$$;

-- ARO starts a cloud session for a task. One at a time per user, at most 12 a day, each for 5 to 60 minutes (plus 10
-- minutes for the worker to start). Gives back the session that is already running (existing = true, another task's)
-- instead of a second one.
create or replace function public.aro_cloud_start(p_user text, p_token_hash text, p_minutes integer default 30)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_minutes integer := least(greatest(coalesce(p_minutes, 30), 5), 60);
  b         aro_bridges;
  v_id      uuid;
  v_expires timestamptz;
begin
  if p_user is null or length(p_user) = 0 then return jsonb_build_object('error', 'Sign in first.'); end if;
  -- Serialise starts per user so two runners can't start two sessions at the same moment.
  perform pg_advisory_xact_lock(hashtext('aro_cloud_start:' || p_user));
  -- A session whose worker has switched off (silent for 2 minutes, or never came up in 8) is ended first.
  update aro_bridges set revoked_at = now(), tools = '[]'::jsonb
   where user_id = p_user and kind = 'cloud' and revoked_at is null
     and ((last_seen is not null and last_seen < now() - interval '2 minutes')
       or (last_seen is null and created_at < now() - interval '8 minutes'));
  select * into b from aro_bridges a where a.user_id = p_user and a.kind = 'cloud' and aro_bridge_live(a)
   order by a.created_at desc limit 1;
  if b.id is not null then
    return jsonb_build_object('id', b.id, 'existing', true, 'online', aro_bridge_online(b.last_seen),
                              'expires_at', b.expires_at, 'runpod_job', b.runpod_job);
  end if;
  if (select count(*) from aro_bridges where user_id = p_user and kind = 'cloud' and created_at > now() - interval '1 day') >= 12 then
    return jsonb_build_object('error', 'You have used the cloud browser 12 times today. It will be ready again tomorrow, or connect your own computer.');
  end if;
  delete from aro_bridges where user_id = p_user and kind = 'cloud' and created_at < now() - interval '7 days';
  v_expires := now() + make_interval(mins => v_minutes + 10);
  insert into aro_bridges (user_id, name, token_hash, kind, expires_at)
  values (p_user, 'ARO Cloud Browser', p_token_hash, 'cloud', v_expires)
  returning id into v_id;
  return jsonb_build_object('id', v_id, 'existing', false, 'online', false, 'expires_at', v_expires);
end $$;

-- Remembers the RunPod job that runs the session, so ARO can cancel it.
create or replace function public.aro_cloud_attach(p_user text, p_bridge uuid, p_job text)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update aro_bridges set runpod_job = left(p_job, 200)
   where id = p_bridge and user_id = p_user and kind = 'cloud' and revoked_at is null;
  return found;
end $$;

-- Ends a cloud session: its token stops working at once (the worker sees 401 and switches off) and waiting calls are
-- given up. Gives back the RunPod job to cancel, if any.
create or replace function public.aro_cloud_stop(p_user text, p_bridge uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_job text;
begin
  update aro_bridges set revoked_at = now(), tools = '[]'::jsonb
   where id = p_bridge and user_id = p_user and kind = 'cloud' and revoked_at is null
  returning runpod_job into v_job;
  if not found then return jsonb_build_object('stopped', false); end if;
  update aro_bridge_calls set status = 'expired', finished_at = now() where bridge_id = p_bridge and status in ('queued', 'running');
  return jsonb_build_object('stopped', true, 'runpod_job', v_job);
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'aro_bridge_live(public.aro_bridges)', 'aro_bridge_pair_start(text, text, integer)', 'aro_bridge_seen(text, jsonb)',
    'aro_bridge_claim(text)', 'aro_bridge_finish(text, uuid, boolean, jsonb)', 'aro_bridge_enqueue(text, uuid, text, text, jsonb)',
    'aro_bridge_list(text)', 'aro_cloud_start(text, text, integer)', 'aro_cloud_attach(text, uuid, text)', 'aro_cloud_stop(text, uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
