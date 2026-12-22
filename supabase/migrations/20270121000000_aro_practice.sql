-- ARO Live Conversations (docs/LIVE_CONVERSATIONS.md): practising a real conversation by voice with an avatar.
--
--   * A session holds the set-up, what ARO took from the user's preparation (brief), and the feedback afterwards.
--   * Turns are what was said, as text. Sound and camera pictures are never stored.
--   * keep_transcript: when the user turns it off, the turns are deleted as soon as the feedback is written.
--
-- Same security model as the other ARO tables: RLS on, no policies, functions for the service role only.

create table if not exists public.aro_practice_sessions (
  id              uuid primary key default gen_random_uuid(),
  user_id         text not null check (user_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  title           text not null check (length(title) between 1 and 160),
  scenario        text not null check (length(scenario) between 1 and 40),
  status          text not null default 'active' check (status in ('active', 'finished')),
  setup           jsonb not null check (jsonb_typeof(setup) = 'object' and length(setup::text) <= 12000),
  brief           jsonb not null default '{}'::jsonb check (jsonb_typeof(brief) = 'object' and length(brief::text) <= 60000),
  feedback        jsonb check (feedback is null or length(feedback::text) <= 60000),
  keep_transcript boolean not null default true,
  -- Practised again after this session; the chat and the project the preparation came from.
  parent_id       uuid references public.aro_practice_sessions (id) on delete set null,
  chat_id         text check (chat_id is null or length(chat_id) <= 128),
  project_id      uuid references public.aro_projects (id) on delete set null,
  -- How long they talked, and how many answers, also when the turns are gone.
  seconds         integer not null default 0 check (seconds >= 0),
  answers         integer not null default 0 check (answers >= 0),
  created_at      timestamptz not null default now(),
  last_activity   timestamptz not null default now()
);
create index if not exists aro_practice_sessions_user on public.aro_practice_sessions (user_id, last_activity desc);
create index if not exists aro_practice_sessions_project on public.aro_practice_sessions (project_id) where project_id is not null;
create index if not exists aro_practice_sessions_parent on public.aro_practice_sessions (parent_id) where parent_id is not null;

create table if not exists public.aro_practice_turns (
  id         bigint generated always as identity primary key,
  session_id uuid not null references public.aro_practice_sessions (id) on delete cascade,
  user_id    text not null,
  turn_id    uuid not null,
  n          integer not null,
  role       text not null check (role in ('user', 'partner')),
  text       text not null default '' check (length(text) <= 8000),
  -- user: { kind, speech_ms, heard_ms }; partner: { first_ms, total_ms, cut }
  data       jsonb not null default '{}'::jsonb check (length(data::text) <= 2000),
  created_at timestamptz not null default now(),
  unique (session_id, turn_id, role),
  unique (session_id, n)
);
create index if not exists aro_practice_turns_user on public.aro_practice_turns (user_id);

do $$
declare t text;
begin
  foreach t in array array['aro_practice_sessions', 'aro_practice_turns'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
  end loop;
end $$;

create or replace function public.aro_practice_json(s aro_practice_sessions)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('id', s.id, 'title', s.title, 'status', s.status, 'setup', s.setup, 'brief', s.brief, 'feedback', s.feedback,
    'keep_transcript', s.keep_transcript, 'parent_id', s.parent_id, 'chat_id', s.chat_id, 'project_id', s.project_id, 'seconds', s.seconds,
    'answers', s.answers, 'created_at', s.created_at, 'last_activity', s.last_activity)
$$;

-- For the list: without the brief, and only the feedback's summary.
create or replace function public.aro_practice_list(p_user text)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg((aro_practice_json(s) - 'brief' - 'feedback') || jsonb_build_object(
           'summary', left(coalesce(s.feedback->>'summary', ''), 300),
           'hard', (select count(*) from jsonb_array_elements(case when jsonb_typeof(s.feedback->'answers') = 'array' then s.feedback->'answers' else '[]'::jsonb end) a
                     where a->>'rating' in ('weak', 'unanswered'))) order by s.last_activity desc), '[]'::jsonb)
    from (select * from aro_practice_sessions where user_id = p_user order by last_activity desc limit 200) s
$$;

create or replace function public.aro_practice_get(p_user text, p_id uuid)
returns jsonb language sql stable set search_path = public as $$
  select aro_practice_json(s) || jsonb_build_object('turns', (
      select coalesce(jsonb_agg(jsonb_build_object('n', t.n, 'turn_id', t.turn_id, 'role', t.role, 'text', t.text, 'data', t.data, 'created_at', t.created_at) order by t.n), '[]'::jsonb)
        from aro_practice_turns t where t.session_id = s.id))
    from aro_practice_sessions s where s.id = p_id and s.user_id = p_user
$$;

-- p: { title, setup, brief, keep_transcript?, parent_id?, chat_id?, project_id? }
create or replace function public.aro_practice_start(p_user text, p jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  s aro_practice_sessions;
  v_parent uuid := nullif(p->>'parent_id', '')::uuid;
  v_project uuid := nullif(p->>'project_id', '')::uuid;
begin
  if (select count(*) from aro_practice_sessions where user_id = p_user) >= 200 then
    return jsonb_build_object('error', 'You have reached 200 practice conversations. Delete some first.');
  end if;
  if v_parent is not null and not exists (select 1 from aro_practice_sessions where id = v_parent and user_id = p_user) then v_parent := null; end if;
  if v_project is not null and not exists (select 1 from aro_projects where id = v_project and user_id = p_user) then
    return jsonb_build_object('error', 'Project not found.');
  end if;
  insert into aro_practice_sessions (user_id, title, scenario, setup, brief, keep_transcript, parent_id, chat_id, project_id)
  values (p_user, left(btrim(p->>'title'), 160), p->'setup'->>'scenario', p->'setup', coalesce(p->'brief', '{}'::jsonb), coalesce((p->>'keep_transcript')::boolean, true),
          v_parent, nullif(left(coalesce(p->>'chat_id', ''), 128), ''), v_project)
  returning * into s;
  return jsonb_build_object('session', aro_practice_json(s) || jsonb_build_object('turns', '[]'::jsonb));
end $$;

-- One exchange, all or nothing. Sending the same turn_id again changes nothing.
-- p: { turn_id, cut?, user?: { text, data }, partner: { text, data }, seconds? }
-- cut: what was heard of the partner's last words before the user interrupted.
create or replace function public.aro_practice_turn(p_user text, p_id uuid, p jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  s aro_practice_sessions;
  v_turn uuid := (p->>'turn_id')::uuid;
  v_n integer;
begin
  select * into s from aro_practice_sessions where id = p_id and user_id = p_user for update;
  if not found then return jsonb_build_object('error', 'This conversation was not found.'); end if;
  if s.status <> 'active' then return jsonb_build_object('error', 'This conversation has ended.'); end if;
  if exists (select 1 from aro_practice_turns where session_id = s.id and turn_id = v_turn) then return jsonb_build_object('ok', true, 'existing', true); end if;
  select coalesce(max(n), 0) into v_n from aro_practice_turns where session_id = s.id;
  if v_n >= 400 then return jsonb_build_object('error', 'This conversation is very long. End it to get your feedback, then start a new one.'); end if;
  if coalesce(p->>'cut', '') <> '' then
    update aro_practice_turns set text = left(p->>'cut', 8000), data = data || '{"cut": true}'::jsonb
     where session_id = s.id and n = v_n and role = 'partner';
  end if;
  if jsonb_typeof(p->'user') = 'object' then
    v_n := v_n + 1;
    insert into aro_practice_turns (session_id, user_id, turn_id, n, role, text, data)
    values (s.id, p_user, v_turn, v_n, 'user', left(coalesce(p->'user'->>'text', ''), 8000), coalesce(p->'user'->'data', '{}'::jsonb));
  end if;
  insert into aro_practice_turns (session_id, user_id, turn_id, n, role, text, data)
  values (s.id, p_user, v_turn, v_n + 1, 'partner', left(coalesce(p->'partner'->>'text', ''), 8000), coalesce(p->'partner'->'data', '{}'::jsonb));
  update aro_practice_sessions set
    last_activity = now(),
    seconds = greatest(seconds, least(coalesce((p->>'seconds')::integer, 0), 86400)),
    answers = (select count(*) from aro_practice_turns where session_id = s.id and role = 'user' and text <> '' and coalesce(data->>'kind', 'answer') = 'answer')
   where id = s.id;
  return jsonb_build_object('ok', true);
end $$;

-- Ends a conversation and keeps its feedback. The words go when the user does not keep them.
create or replace function public.aro_practice_finish(p_user text, p_id uuid, p_feedback jsonb, p_seconds integer default 0)
returns jsonb language plpgsql set search_path = public as $$
declare s aro_practice_sessions;
begin
  update aro_practice_sessions set status = 'finished', feedback = p_feedback, last_activity = now(), seconds = greatest(seconds, least(coalesce(p_seconds, 0), 86400))
   where id = p_id and user_id = p_user returning * into s;
  if not found then return jsonb_build_object('error', 'This conversation was not found.'); end if;
  if not s.keep_transcript then delete from aro_practice_turns where session_id = s.id; end if;
  return jsonb_build_object('ok', true);
end $$;

-- p: { title?, keep_transcript? }. Turning the transcript off after the end deletes it.
create or replace function public.aro_practice_update(p_user text, p_id uuid, p jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare s aro_practice_sessions;
begin
  update aro_practice_sessions set
    title = coalesce(nullif(left(btrim(coalesce(p->>'title', '')), 160), ''), title),
    keep_transcript = coalesce((p->>'keep_transcript')::boolean, keep_transcript)
   where id = p_id and user_id = p_user returning * into s;
  if not found then return jsonb_build_object('error', 'This conversation was not found.'); end if;
  if s.status = 'finished' and not s.keep_transcript then
    delete from aro_practice_turns where session_id = s.id;
    update aro_practice_sessions set feedback = jsonb_set(feedback, '{answers}', (
        select coalesce(jsonb_agg(a - 'quote'), '[]'::jsonb) from jsonb_array_elements(feedback->'answers') a))
     where id = s.id and jsonb_typeof(feedback->'answers') = 'array';
  end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.aro_practice_delete(p_user text, p_id uuid)
returns boolean language sql set search_path = public as $$
  with gone as (delete from aro_practice_sessions where id = p_id and user_id = p_user returning 1) select exists (select 1 from gone)
$$;

do $$
declare f text;
begin
  foreach f in array array['aro_practice_json(aro_practice_sessions)', 'aro_practice_list(text)', 'aro_practice_get(text, uuid)', 'aro_practice_start(text, jsonb)',
    'aro_practice_turn(text, uuid, jsonb)', 'aro_practice_finish(text, uuid, jsonb, integer)', 'aro_practice_update(text, uuid, jsonb)', 'aro_practice_delete(text, uuid)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- Deleting an account deletes its practice conversations too.
create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
    'aro_practice_turns', 'aro_practice_sessions',
    'aro_visual_turns', 'aro_visual_annotations', 'aro_visual_records', 'aro_visual_images', 'aro_visual_projects',
    'aro_vision_analyses', 'aro_vision_events',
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
    'aro_bridge_calls', 'aro_bridge_pairings', 'aro_bridges', 'aro_free_access', 'aro_conversation_memory'
  ]
$$;
