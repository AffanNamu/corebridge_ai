-- Account deletion and contact messages (docs/legal/ARO_AI_PRIVACY.md, "Your choices and rights").
--
-- aro_account_delete removes every row ARO keeps about a user in Postgres and returns their files in the aro-assets and
-- files buckets, which the aro-account function then deletes through the Storage API (Postgres may not delete
-- storage objects directly). Firestore data and the Firebase sign-in are deleted by the app, which holds the user's token.
-- Running it twice is harmless.

create table if not exists public.aro_contact_messages (
  id          uuid        primary key default gen_random_uuid(),
  user_id     text        not null,
  email       text        check (email is null or length(email) <= 200),
  topic       text        not null check (topic in ('privacy', 'account', 'billing', 'bug', 'other')),
  message     text        not null check (length(message) between 1 and 5000),
  status      text        not null default 'open' check (status in ('open', 'answered')),
  created_at  timestamptz not null default now(),
  answered_at timestamptz
);
create index if not exists aro_contact_messages_open on public.aro_contact_messages (status, created_at desc);
create index if not exists aro_contact_messages_user on public.aro_contact_messages (user_id, created_at desc);
alter table public.aro_contact_messages enable row level security;
revoke all on public.aro_contact_messages from public, anon, authenticated;

-- Every table with a user_id column that belongs to one user. A test checks that no user table is missing from it.
create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
    'aro_job_plans', 'aro_jobs', 'aro_asset_links', 'aro_assets', 'aro_projects',
    'aro_memories', 'aro_memory_settings', 'aro_conversation_summaries', 'aro_kb_documents', 'aro_kb_chunks',
    'aro_agent_checkpoints', 'aro_agent_episodes', 'aro_agent_leases',
    'aro_api_keys', 'aro_token_counters', 'aro_rate_counters',
    'aro_usage_events', 'aro_usage_daily', 'aro_credit_ledger', 'aro_credit_balances',
    'aro_user_plans', 'aro_user_model_grants', 'aro_terms_acceptances', 'aro_contact_messages'
  ]
$$;

create or replace function public.aro_account_delete(p_user text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  t      text;
  n      bigint;
  rows   jsonb := '{}'::jsonb;
  files  jsonb := '[]'::jsonb;
begin
  if p_user is null or p_user !~ '^[A-Za-z0-9_-]{1,128}$' then
    raise exception 'invalid user id';
  end if;
  -- The user's files: everything under "<uid>/" in the aro-assets and files buckets (only where Supabase Storage exists).
  if to_regclass('storage.objects') is not null then
    execute $q$select coalesce(jsonb_agg(jsonb_build_object('bucket', bucket_id, 'name', name) order by bucket_id, name), '[]'::jsonb)
                 from storage.objects
                where bucket_id in ('aro-assets', 'files') and starts_with(name, $1 || '/')$q$
      into files using p_user;
  end if;
  foreach t in array aro_account_tables() loop
    if to_regclass('public.' || t) is null then continue; end if;
    -- aro_asset_links has no user_id: its rows go with the assets they link (on delete cascade).
    if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = t and column_name = 'user_id') then
      continue;
    end if;
    execute format('delete from public.%I where user_id = $1', t) using p_user;
    get diagnostics n = row_count;
    if n > 0 then rows := rows || jsonb_build_object(t, n); end if;
  end loop;
  return jsonb_build_object('rows', rows, 'files', files);
end $$;

-- Contact messages: at most 5 a day per user.
create or replace function public.aro_contact_create(p_user text, p_email text, p_topic text, p_message text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_id uuid;
begin
  if (select count(*) from aro_contact_messages where user_id = p_user and created_at > now() - interval '1 day') >= 5 then
    return jsonb_build_object('error', 'You have sent 5 messages today. We will answer them; please wait before sending more.');
  end if;
  insert into aro_contact_messages (user_id, email, topic, message)
  values (p_user, nullif(trim(p_email), ''), p_topic, trim(p_message))
  returning id into v_id;
  return jsonb_build_object('id', v_id);
end $$;

create or replace function public.aro_contact_list(p_status text default 'open', p_limit integer default 100)
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(to_jsonb(m) order by m.created_at desc), '[]'::jsonb)
    from (select * from aro_contact_messages
           where p_status is null or status = p_status
           order by created_at desc
           limit least(greatest(coalesce(p_limit, 100), 1), 500)) m
$$;

create or replace function public.aro_contact_answered(p_id uuid)
returns boolean language plpgsql security definer set search_path = public as $$
begin
  update aro_contact_messages set status = 'answered', answered_at = now() where id = p_id and status = 'open';
  return found;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'aro_account_tables()', 'aro_account_delete(text)', 'aro_contact_create(text, text, text, text)',
    'aro_contact_list(text, integer)', 'aro_contact_answered(uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
