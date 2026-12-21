-- Conversation memory (docs/MEMORY_AND_COMPACTION.md): a long chat's older messages compacted into notes, one row
-- per conversation, so ARO remembers the start of a conversation however long it gets.

create table if not exists public.aro_conversation_memory (
  user_id         text not null,
  conversation_id text not null check (conversation_id ~ '^[A-Za-z0-9_-]{6,128}$'),
  summary         text not null check (length(summary) <= 8000),
  last_hash       text not null check (last_hash ~ '^[0-9a-f]{64}$'),
  covered         integer not null check (covered > 0),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  primary key (user_id, conversation_id)
);
create index if not exists aro_conversation_memory_age on public.aro_conversation_memory (updated_at);
alter table public.aro_conversation_memory enable row level security;
revoke all on table public.aro_conversation_memory from anon, authenticated;
grant all on table public.aro_conversation_memory to service_role;

create or replace function public.aro_conversation_memory_get(p_user text, p_conversation text)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('summary', summary, 'last_hash', last_hash, 'covered', covered)
    from aro_conversation_memory where user_id = p_user and conversation_id = p_conversation
$$;

create or replace function public.aro_conversation_memory_save(p_user text, p_conversation text, p_summary text, p_last_hash text, p_covered integer)
returns void language plpgsql set search_path = public as $$
begin
  insert into aro_conversation_memory (user_id, conversation_id, summary, last_hash, covered)
  values (p_user, p_conversation, left(p_summary, 8000), p_last_hash, p_covered)
  on conflict (user_id, conversation_id) do update
    set summary = excluded.summary, last_hash = excluded.last_hash, covered = excluded.covered, updated_at = now();
  -- Notes hold conversation content: a chat untouched for 180 days loses them.
  if random() < 0.02 then
    delete from aro_conversation_memory where updated_at < now() - interval '180 days';
  end if;
end $$;

-- Deleting an account also removes its conversation memory.
create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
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

do $$
declare f text;
begin
  foreach f in array array['aro_conversation_memory_get(text, text)', 'aro_conversation_memory_save(text, text, text, text, integer)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
