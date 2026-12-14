-- ARO Connect, phase B (docs/ARO_CONNECT.md): signing in to tool servers with OAuth instead of pasting a key.
-- A sign-in in progress keeps its sealed details (PKCE verifier, server, sign-in server) with its state; ARO's own
-- client registration at each sign-in server is shared by all users (it belongs to ARO, not to one user).

alter table public.aro_oauth_states add column if not exists sealed_detail text
  check (sealed_detail is null or length(sealed_detail) <= 8000);

-- Starts a sign-in: the state is chosen by the caller (its details are sealed with its hash bound in).
create or replace function public.aro_oauth_state_put(p_user text, p_provider text, p_state text, p_detail text)
returns boolean language plpgsql set search_path = public as $$
begin
  if p_state is null or length(p_state) < 32 or length(p_state) > 128 then return false; end if;
  delete from aro_oauth_states where created_at < now() - interval '15 minutes';
  if (select count(*) from aro_oauth_states where user_id = p_user) >= 10 then
    delete from aro_oauth_states where state_hash in (select state_hash from aro_oauth_states where user_id = p_user order by created_at limit 1);
  end if;
  insert into aro_oauth_states (state_hash, user_id, provider, sealed_detail)
  values (encode(sha256(convert_to(p_state, 'UTF8')), 'hex'), p_user, p_provider, p_detail);
  return true;
end $$;

-- Finishes a sign-in: the user and sealed details, once; null when unknown, used or older than 15 minutes.
create or replace function public.aro_oauth_state_take_detail(p_state text, p_provider text)
returns jsonb language plpgsql set search_path = public as $$
declare u text; d text;
begin
  delete from aro_oauth_states
   where state_hash = encode(sha256(convert_to(coalesce(p_state, ''), 'UTF8')), 'hex') and provider = p_provider
     and created_at > now() - interval '15 minutes'
  returning user_id, sealed_detail into u, d;
  if u is null then return null; end if;
  return jsonb_build_object('user_id', u, 'detail', d);
end $$;

-- ARO's client at each sign-in server, for one redirect address: a Client ID Metadata Document URL (cimd), a
-- registration made by ARO (dcr, its secret sealed) or one entered by the owner (preregistered).
create table if not exists public.aro_oauth_clients (
  issuer            text not null check (issuer ~ '^https://' and length(issuer) <= 500),
  redirect_uri      text not null check (redirect_uri ~ '^https://' and length(redirect_uri) <= 500),
  client_id         text not null check (length(client_id) between 1 and 500),
  method            text not null check (method in ('cimd', 'dcr', 'preregistered')),
  auth_method       text not null check (auth_method in ('none', 'client_secret_basic', 'client_secret_post')),
  sealed_secret     text check (sealed_secret is null or length(sealed_secret) <= 4000),
  secret_expires_at timestamptz,
  registered_at     timestamptz not null default now(),
  primary key (issuer, redirect_uri)
);
alter table public.aro_oauth_clients enable row level security;
revoke all on table public.aro_oauth_clients from anon, authenticated;
grant all on table public.aro_oauth_clients to service_role;

create or replace function public.aro_oauth_client_get(p_issuer text, p_redirect text)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('client_id', client_id, 'method', method, 'auth_method', auth_method, 'sealed_secret', sealed_secret,
    'secret_expires_at', secret_expires_at, 'registered_at', registered_at)
    from aro_oauth_clients where issuer = p_issuer and redirect_uri = p_redirect
$$;

create or replace function public.aro_oauth_client_put(
  p_issuer text, p_redirect text, p_client_id text, p_method text, p_auth_method text, p_sealed_secret text, p_secret_expires_at timestamptz
) returns boolean language sql set search_path = public as $$
  insert into aro_oauth_clients (issuer, redirect_uri, client_id, method, auth_method, sealed_secret, secret_expires_at)
  values (p_issuer, p_redirect, p_client_id, p_method, p_auth_method, p_sealed_secret, p_secret_expires_at)
  on conflict (issuer, redirect_uri) do update set client_id = excluded.client_id, method = excluded.method,
    auth_method = excluded.auth_method, sealed_secret = excluded.sealed_secret, secret_expires_at = excluded.secret_expires_at,
    registered_at = now()
  returning true
$$;

-- A sign-in server can forget a registration: drop it so the next sign-in registers again.
create or replace function public.aro_oauth_client_forget(p_issuer text, p_redirect text)
returns boolean language sql set search_path = public as $$
  delete from aro_oauth_clients where issuer = p_issuer and redirect_uri = p_redirect returning true
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'aro_oauth_state_put(text, text, text, text)', 'aro_oauth_state_take_detail(text, text)',
    'aro_oauth_client_get(text, text)',
    'aro_oauth_client_put(text, text, text, text, text, text, timestamptz)', 'aro_oauth_client_forget(text, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
