-- Browser tasks in the background (platform stage 7, docs/ARO_SKILLS_PLATFORM.md section 9.4): the browser.task job
-- engine (aro-jobs/browser_engine.ts) works a website in the browser on the user's own computer, through ARO Bridge,
-- one checkpointed step at a time, and waits for the user where code says it must (a new site, a send, a declaration,
-- a human check, card or sign-in fields).
--
-- 1. A call to the user's computer can carry a key (idem_key). Sending the same key again gives back the first call
--    instead of a new one, so a step that is run again after a timeout or a restart never presses Send twice.
-- 2. aro_bridge_call_get also says whether the computer picked the call up (claimed), so ARO can tell "never ran"
--    from "ran, result unknown" when a call expires.
-- 3. The engine row. No credits: the job's model calls count against the user's plan like a Workspace chat, and the
--    browser runs on their own computer. Preview until a run on a real computer with Google Chrome has passed.

alter table public.aro_bridge_calls add column if not exists idem_key text check (idem_key is null or length(idem_key) <= 200);
create unique index if not exists aro_bridge_calls_idem on public.aro_bridge_calls (user_id, idem_key) where idem_key is not null;

-- Queues a call once per key. The same key gives back the first call (and existing = true), whatever its status.
create or replace function public.aro_bridge_enqueue_once(p_user text, p_bridge uuid, p_server text, p_tool text, p_args jsonb, p_key text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id  uuid;
  v_out jsonb;
begin
  if p_key is null or length(p_key) < 8 or length(p_key) > 200 then
    return jsonb_build_object('error', 'A call key is needed.');
  end if;
  select id into v_id from aro_bridge_calls where user_id = p_user and idem_key = p_key;
  if v_id is not null then return jsonb_build_object('id', v_id, 'existing', true); end if;
  v_out := aro_bridge_enqueue(p_user, p_bridge, p_server, p_tool, p_args);
  if v_out ? 'error' then return v_out; end if;
  begin
    update aro_bridge_calls set idem_key = p_key where id = (v_out->>'id')::uuid;
  exception when unique_violation then
    -- Another runner queued the same key at the same moment: keep theirs, drop this one before the computer sees it.
    delete from aro_bridge_calls where id = (v_out->>'id')::uuid and status = 'queued';
    select id into v_id from aro_bridge_calls where user_id = p_user and idem_key = p_key;
    return jsonb_build_object('id', v_id, 'existing', true);
  end;
  return v_out || jsonb_build_object('existing', false);
end $$;

create or replace function public.aro_bridge_call_get(p_user text, p_call uuid)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('status', status, 'result', result, 'server', server, 'tool', tool, 'claimed', claimed_at is not null)
    from aro_bridge_calls where id = p_call and user_id = p_user
$$;

revoke execute on function public.aro_bridge_enqueue_once(text, uuid, text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.aro_bridge_enqueue_once(text, uuid, text, text, jsonb, text) to service_role;

insert into public.aro_engines (id, studio, label, status, credits_per_job, max_attempts, deadline_seconds, description) values
  ('browser.task', 'workspace', 'Browser task on your computer', 'preview', 0, 6, 3600,
   'Works a website in the browser on your computer (ARO Bridge, add browser) step by step, and keeps going when you close the app. It asks before opening a new site, sending a form or ticking a declaration, and stops for you at human checks and card or sign-in fields. It never sends the same form twice.')
on conflict (id) do update set
  label = excluded.label, studio = excluded.studio, max_attempts = excluded.max_attempts,
  deadline_seconds = excluded.deadline_seconds, description = excluded.description;
