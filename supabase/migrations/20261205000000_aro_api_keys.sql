-- ARO API keys: let tools that can't sign in with Firebase (the @aro GitHub Action) act for a user.
-- Only a SHA-256 hash of each key is stored; the key itself is shown once when it is created.
-- Keys work only for the coding agent (aro-agent); they can't create other keys. RLS on, service_role only.

create table public.aro_api_keys (
  id           uuid primary key default gen_random_uuid(),
  user_id      text not null,
  name         text not null check (length(name) between 1 and 60),
  prefix       text not null check (length(prefix) between 8 and 20),
  key_hash     text not null unique check (key_hash ~ '^[0-9a-f]{64}$'),
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);
create index aro_api_keys_user on public.aro_api_keys (user_id, created_at desc);

alter table public.aro_api_keys enable row level security;
revoke all on table public.aro_api_keys from anon, authenticated;
grant all on table public.aro_api_keys to service_role;

create or replace function public.aro_api_key_create(p_user text, p_name text, p_hash text, p_prefix text)
returns jsonb language plpgsql set search_path = public as $$
declare k aro_api_keys;
begin
  if (select count(*) from aro_api_keys where user_id = p_user and revoked_at is null) >= 10 then
    return jsonb_build_object('error', 'You have 10 active keys. Revoke one first.');
  end if;
  insert into aro_api_keys (user_id, name, prefix, key_hash)
  values (p_user, left(coalesce(nullif(btrim(p_name), ''), 'API key'), 60), p_prefix, p_hash) returning * into k;
  return jsonb_build_object('key', jsonb_build_object('id', k.id, 'name', k.name, 'prefix', k.prefix, 'created_at', k.created_at));
end $$;

create or replace function public.aro_api_key_list(p_user text)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'prefix', prefix, 'created_at', created_at,
           'last_used_at', last_used_at) order by created_at desc), '[]'::jsonb)
    from aro_api_keys where user_id = p_user and revoked_at is null
$$;

create or replace function public.aro_api_key_revoke(p_user text, p_id uuid)
returns boolean language plpgsql set search_path = public as $$
begin
  update aro_api_keys set revoked_at = now() where id = p_id and user_id = p_user and revoked_at is null;
  return found;
end $$;

-- The user a key belongs to (null when unknown or revoked); records when it was last used.
create or replace function public.aro_api_key_verify(p_hash text)
returns text language plpgsql set search_path = public as $$
declare v_user text;
begin
  update aro_api_keys set last_used_at = now()
   where key_hash = p_hash and revoked_at is null
  returning user_id into v_user;
  return v_user;
end $$;

do $$
declare f text;
begin
  foreach f in array array['aro_api_key_create(text, text, text, text)', 'aro_api_key_list(text)', 'aro_api_key_revoke(text, uuid)', 'aro_api_key_verify(text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
