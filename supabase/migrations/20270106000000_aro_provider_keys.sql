-- Your own AI provider keys, kept on the server (docs/ARO_SKILLS_PLATFORM.md, stage 3).
--
-- Before this, the app kept a user's Claude, OpenAI, Gemini and Qwen keys in Firestore and sent them with every
-- request. Now a key is sealed (AES-256-GCM, _shared/secret_box.ts, bound to "provider-key:<user>:<provider>") and
-- stored here; the functions open it only to call that provider. The key is never returned to the app or the web:
-- they see the provider, the last four characters and when it was last used.
--
-- One key per user and provider: saving again replaces it. Removing deletes the row.
-- Locked like the other key tables: RLS on, no access for anon or authenticated, service role through these functions.

create table if not exists public.aro_provider_keys (
  user_id      text not null check (user_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  provider     text not null check (provider in ('claude', 'openai', 'gemini', 'qwen')),
  sealed_key   text not null check (sealed_key like 'v1.%' and length(sealed_key) < 4096),
  key_hint     text not null check (length(key_hint) between 1 and 8),
  profile      jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  last_used_at timestamptz,
  primary key (user_id, provider)
);

alter table public.aro_provider_keys enable row level security;
revoke all on table public.aro_provider_keys from anon, authenticated;
grant all on table public.aro_provider_keys to service_role;

-- Saves (or replaces) the user's key for a provider. Returns what the app may see.
create or replace function public.aro_provider_key_save(p_user text, p_provider text, p_sealed text, p_hint text, p_profile jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare k aro_provider_keys;
begin
  insert into aro_provider_keys (user_id, provider, sealed_key, key_hint, profile)
  values (p_user, p_provider, p_sealed, p_hint, coalesce(p_profile, '{}'::jsonb))
  on conflict (user_id, provider) do update
    set sealed_key = excluded.sealed_key, key_hint = excluded.key_hint, profile = excluded.profile,
        updated_at = now(), last_used_at = null
  returning * into k;
  return jsonb_build_object('provider', k.provider, 'hint', k.key_hint, 'profile', k.profile,
                            'created_at', k.created_at, 'updated_at', k.updated_at, 'last_used_at', k.last_used_at);
end $$;

-- The user's saved providers, without the sealed keys.
create or replace function public.aro_provider_key_list(p_user text)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('provider', provider, 'hint', key_hint, 'profile', profile,
           'created_at', created_at, 'updated_at', updated_at, 'last_used_at', last_used_at) order by provider), '[]'::jsonb)
    from aro_provider_keys where user_id = p_user
$$;

-- The sealed key for one provider (null when none), for the functions only. Records when it was last used, at most
-- once a minute so a busy chat doesn't write on every message.
create or replace function public.aro_provider_key_take(p_user text, p_provider text)
returns text language plpgsql set search_path = public as $$
declare v text;
begin
  update aro_provider_keys set last_used_at = now()
   where user_id = p_user and provider = p_provider
     and (last_used_at is null or last_used_at < now() - interval '1 minute');
  select sealed_key into v from aro_provider_keys where user_id = p_user and provider = p_provider;
  return v;
end $$;

create or replace function public.aro_provider_key_remove(p_user text, p_provider text)
returns boolean language plpgsql set search_path = public as $$
begin
  delete from aro_provider_keys where user_id = p_user and provider = p_provider;
  return found;
end $$;

do $$
declare f text;
begin
  foreach f in array array['aro_provider_key_save(text, text, text, text, jsonb)', 'aro_provider_key_list(text)',
                           'aro_provider_key_take(text, text)', 'aro_provider_key_remove(text, text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- Deleting an account deletes its provider keys too.
create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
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
