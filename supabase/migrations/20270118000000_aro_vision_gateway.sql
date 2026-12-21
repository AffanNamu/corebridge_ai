-- ARO Universal Vision Gateway (docs/VISION_GATEWAY.md): saved picture reports, counts of how pictures were handled, the
-- cost of the hosted model that reads them, and ARO Vision switched on.

-- What ARO Vision read in a picture: text only, never the picture. The picture and the question are stored as hashes.
create table if not exists public.aro_vision_analyses (
  user_id         text not null check (user_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  kind            text not null check (kind in ('read', 'compare')),
  image_hash      text not null check (image_hash ~ '^[0-9a-f]{64}$'),
  question_hash   text not null check (question_hash ~ '^[0-9a-f]{64}$'),
  config          text not null check (length(config) between 1 and 40),
  reader          text not null check (length(reader) <= 200),
  conversation_id text check (conversation_id is null or conversation_id ~ '^[A-Za-z0-9_-]{6,128}$'),
  analysis        jsonb not null check (length(analysis::text) <= 60000),
  created_at      timestamptz not null default now(),
  used_at         timestamptz not null default now(),
  primary key (user_id, kind, image_hash, question_hash, config)
);
create index if not exists aro_vision_analyses_chat on public.aro_vision_analyses (user_id, conversation_id, used_at desc);
create index if not exists aro_vision_analyses_age on public.aro_vision_analyses (used_at);

-- One row per message with pictures: how it was handled, never what the pictures show.
create table if not exists public.aro_vision_events (
  id         bigint generated always as identity primary key,
  user_id    text not null check (user_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  trace_id   text check (trace_id is null or length(trace_id) <= 64),
  surface    text not null check (surface in ('chat', 'code', 'studio')),
  route      text not null check (route in ('native', 'read', 'unavailable', 'failed')),
  state      text not null check (state in ('native_vision', 'text_only', 'unknown', 'temporarily_unavailable', 'unsupported_format')),
  source     text not null check (length(source) <= 40),
  provider   text not null check (length(provider) <= 40),
  model      text not null check (length(model) <= 200),
  reader     text check (reader is null or length(reader) <= 200),
  pictures   integer not null check (pictures between 0 and 100),
  read       integer not null default 0 check (read >= 0),
  cached     integer not null default 0 check (cached >= 0),
  closer     integer not null default 0 check (closer >= 0),
  ms         integer not null default 0 check (ms >= 0),
  created_at timestamptz not null default now()
);
create index if not exists aro_vision_events_day on public.aro_vision_events (created_at desc);
create index if not exists aro_vision_events_user on public.aro_vision_events (user_id);

alter table public.aro_vision_analyses enable row level security;
alter table public.aro_vision_events enable row level security;
revoke all on table public.aro_vision_analyses, public.aro_vision_events from anon, authenticated;
grant all on table public.aro_vision_analyses, public.aro_vision_events to service_role;

-- The user's own saved report, or null. Using it keeps it, and ties it to the chat it is used in.
create or replace function public.aro_vision_get(p_user text, p_kind text, p_image text, p_question text, p_config text, p_conversation text)
returns jsonb language sql set search_path = public as $$
  update aro_vision_analyses set used_at = now(), conversation_id = coalesce(p_conversation, conversation_id)
   where user_id = p_user and kind = p_kind and image_hash = p_image and question_hash = p_question and config = p_config
     and used_at > now() - interval '30 days'
  returning analysis
$$;

create or replace function public.aro_vision_save(p_user text, p_conversation text, p_kind text, p_image text, p_question text,
                                                  p_config text, p_reader text, p_analysis jsonb)
returns void language plpgsql set search_path = public as $$
begin
  insert into aro_vision_analyses (user_id, kind, image_hash, question_hash, config, reader, conversation_id, analysis)
  values (p_user, p_kind, p_image, p_question, p_config, left(p_reader, 200), p_conversation, p_analysis)
  on conflict (user_id, kind, image_hash, question_hash, config) do update
    set reader = excluded.reader, conversation_id = coalesce(excluded.conversation_id, aro_vision_analyses.conversation_id),
        analysis = excluded.analysis, used_at = now();
  -- Reports not used for 30 days are removed.
  if random() < 0.05 then perform aro_vision_prune(); end if;
end $$;

-- The newest report of each picture in a chat.
create or replace function public.aro_vision_recent(p_user text, p_conversation text, p_limit integer)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(analysis order by used_at desc), '[]'::jsonb) from (
    select * from (
      select distinct on (image_hash) analysis, used_at from aro_vision_analyses
       where user_id = p_user and conversation_id = p_conversation and kind = 'read' and used_at > now() - interval '30 days'
       order by image_hash, used_at desc
    ) newest order by used_at desc limit least(greatest(coalesce(p_limit, 4), 1), 10)
  ) r
$$;

create or replace function public.aro_vision_event_add(p_user text, p_event jsonb)
returns void language sql set search_path = public as $$
  insert into aro_vision_events (user_id, trace_id, surface, route, state, source, provider, model, reader, pictures, read, cached, closer, ms)
  values (p_user, left(p_event->>'trace_id', 64), p_event->>'surface', p_event->>'route', p_event->>'state', left(p_event->>'source', 40),
          left(p_event->>'provider', 40), left(p_event->>'model', 200), left(p_event->>'reader', 200),
          least(greatest(coalesce((p_event->>'pictures')::integer, 0), 0), 100), coalesce((p_event->>'read')::integer, 0),
          coalesce((p_event->>'cached')::integer, 0), coalesce((p_event->>'closer')::integer, 0), greatest(coalesce((p_event->>'ms')::integer, 0), 0))
$$;

-- For the admin screen: how pictures were handled over the last p_days days, all users together.
create or replace function public.aro_vision_stats(p_days integer)
returns jsonb language sql stable set search_path = public as $$
  with w as (select now() - make_interval(days => least(greatest(coalesce(p_days, 30), 1), 180)) as since),
       e as (select v.* from aro_vision_events v, w where v.created_at > w.since),
       u as (select a.* from aro_usage_events a, w where a.aro_model = 'aro-vision' and a.created_at > w.since)
  select jsonb_build_object(
    'days', least(greatest(coalesce(p_days, 30), 1), 180),
    'messages', (select count(*) from e),
    'pictures', (select coalesce(sum(pictures), 0) from e),
    'by_route', coalesce((select jsonb_object_agg(route, n) from (select route, count(*) n from e group by route) r), '{}'::jsonb),
    'native_percent', (select round(100.0 * count(*) filter (where route = 'native') / nullif(count(*), 0), 1) from e),
    'read_percent', (select round(100.0 * count(*) filter (where route = 'read') / nullif(count(*), 0), 1) from e),
    'pictures_read', (select coalesce(sum(read), 0) from e),
    'reused_percent', (select round(100.0 * sum(cached) / nullif(sum(read), 0), 1) from e),
    'closer_looks', (select coalesce(sum(closer), 0) from e),
    'read_ms', (select jsonb_build_object('median', round(percentile_cont(0.5) within group (order by ms)),
                                          'p95', round(percentile_cont(0.95) within group (order by ms)))
                  from e where route = 'read'),
    'readers', coalesce((select jsonb_agg(jsonb_build_object('reader', reader, 'messages', n) order by n desc)
                           from (select reader, count(*) n from e where reader is not null group by reader order by count(*) desc limit 10) r), '[]'::jsonb),
    'models_read_for', coalesce((select jsonb_agg(jsonb_build_object('provider', provider, 'model', model, 'state', state, 'messages', n) order by n desc)
                           from (select provider, model, state, count(*) n from e where route <> 'native'
                                  group by provider, model, state order by count(*) desc limit 10) m), '[]'::jsonb),
    'aro_vision_calls', (select count(*) from u),
    'aro_vision_failed', (select count(*) from u where status = 'error'),
    'aro_vision_cost_usd', (select round(coalesce(sum(cost_usd), 0), 4) from u),
    'aro_vision_cost_per_call_usd', (select round(avg(cost_usd), 6) from u where status = 'ok')
  )
$$;

create or replace function public.aro_vision_prune()
returns integer language plpgsql set search_path = public as $$
declare n integer; m integer;
begin
  delete from aro_vision_analyses where used_at < now() - interval '30 days';
  get diagnostics n = row_count;
  delete from aro_vision_events where created_at < now() - interval '180 days';
  get diagnostics m = row_count;
  return n + m;
end $$;

do $$
declare f text;
begin
  foreach f in array array['aro_vision_get(text, text, text, text, text, text)',
                           'aro_vision_save(text, text, text, text, text, text, text, jsonb)', 'aro_vision_recent(text, text, integer)',
                           'aro_vision_event_add(text, jsonb)', 'aro_vision_stats(integer)', 'aro_vision_prune()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- Deleting an account deletes its picture reports and counts too.
create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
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

-- The hosted model that reads pictures is billed per token: its cost counts against the daily budget.
create or replace function public.aro_log_usage(p_event jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_set     aro_cost_settings;
  v_in      integer := greatest(coalesce((p_event->>'input_tokens')::integer, 0), 0);
  v_out     integer := greatest(coalesce((p_event->>'output_tokens')::integer, 0), 0);
  v_ms      integer := greatest(coalesce((p_event->>'latency_ms')::integer, 0), 0);
  v_status  text := coalesce(p_event->>'status', 'ok');
  v_by      text := p_event->>'served_by';
  v_cost    numeric := 0;
  v_day     date := (now() at time zone 'utc')::date;
  v_before  numeric;
  v_after   numeric;
  v_alerts  jsonb := '[]'::jsonb;
  v_t       numeric;
begin
  select * into v_set from aro_cost_settings where id;
  -- What it cost *us*. Bring-your-own-key calls are paid by the user's key: a user's own OpenRouter key is
  -- provider 'openrouter'; ARO's own account serving an ARO model is provider 'aro', served_by 'openrouter',
  -- 'felo' or 'bedrock', and 'runpod' for the hosted model that reads pictures (ARO Vision).
  if v_status <> 'cache_hit' then
    if v_by = 'aro' then
      v_cost := v_ms / 1000.0 * v_set.gpu_usd_per_second;
    elsif v_by = 'fallback' then
      v_cost := (v_in * v_set.fallback_usd_per_mtok_in + v_out * v_set.fallback_usd_per_mtok_out) / 1e6;
    elsif v_by in ('openrouter', 'felo', 'bedrock', 'runpod') and p_event->>'provider' = 'aro' then
      -- ARO's own cloud accounts: the cost the function sends (OpenRouter's reported cost, or tokens × the
      -- account's price), else the backup model's token prices.
      if nullif(p_event->>'cost_usd', '') is not null then
        v_cost := greatest((p_event->>'cost_usd')::numeric, 0);
      else
        v_cost := (v_in * v_set.fallback_usd_per_mtok_in + v_out * v_set.fallback_usd_per_mtok_out) / 1e6;
      end if;
    end if;
  end if;

  insert into aro_usage_events (trace_id, user_id, surface, provider, model, served_by, aro_model,
                                input_tokens, output_tokens, cached_tokens, latency_ms, cost_usd, status)
  values ((p_event->>'trace_id')::uuid, p_event->>'user_id', p_event->>'surface', p_event->>'provider',
          p_event->>'model', v_by, p_event->>'aro_model', v_in, v_out,
          greatest(coalesce((p_event->>'cached_tokens')::integer, 0), 0), v_ms, v_cost, v_status);

  insert into aro_spend_daily (day) values (v_day) on conflict do nothing;
  select cost_usd into v_before from aro_spend_daily where day = v_day for update;
  update aro_spend_daily set cost_usd = cost_usd + v_cost, calls = calls + 1 where day = v_day
  returning cost_usd into v_after;

  if v_cost > 0 and v_set.daily_budget_usd > 0 then
    foreach v_t in array v_set.alert_thresholds loop
      if v_before < v_t * v_set.daily_budget_usd and v_after >= v_t * v_set.daily_budget_usd then
        insert into aro_budget_alerts (day, threshold, spent_usd) values (v_day, v_t, v_after)
        on conflict do nothing;
        if found then
          v_alerts := v_alerts || jsonb_build_object('threshold', v_t, 'spent_usd', round(v_after, 4),
                                                     'budget_usd', v_set.daily_budget_usd);
        end if;
      end if;
    end loop;
  end if;

  return jsonb_build_object('cost_usd', round(v_cost, 6), 'spent_today_usd', round(v_after, 6),
                            'budget_usd', v_set.daily_budget_usd, 'alerts', v_alerts);
end $$;

-- ARO Vision is on. 'planned' in the admin screen turns it off again.
update public.aro_models set status = 'preview', updated_at = now() where id = 'aro-vision' and status = 'planned';
update public.aro_models set tagline = 'Understands pictures, screenshots and documents, also for models that can''t see', updated_at = now()
 where id = 'aro-vision';
