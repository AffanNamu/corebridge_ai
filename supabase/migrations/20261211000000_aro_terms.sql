-- Terms users accept before using a service (supabase/functions/_shared/terms.ts). ARO 3D's terms (docs/legal/ARO_3D_TERMS.md)
-- carry Tencent's use restrictions and must be accepted before the first 3D model. One row per user, document and version:
-- a new version is accepted again. The row is kept as the record of what was accepted, when, and from which country.

create table if not exists public.aro_terms_acceptances (
  user_id     text        not null,
  doc         text        not null check (doc ~ '^[a-z0-9-]{1,40}$'),
  version     text        not null check (version ~ '^\d{4}-\d{2}-\d{2}$'),
  accepted_at timestamptz not null default now(),
  country     text        check (country is null or country ~ '^[A-Z]{2}$'),
  primary key (user_id, doc, version)
);
alter table public.aro_terms_acceptances enable row level security;
revoke all on public.aro_terms_acceptances from public, anon, authenticated;

create or replace function public.aro_terms_accept(p_user text, p_doc text, p_version text, p_country text default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  at timestamptz;
begin
  insert into aro_terms_acceptances (user_id, doc, version, country)
  values (p_user, p_doc, p_version, nullif(p_country, ''))
  on conflict (user_id, doc, version) do nothing;
  select accepted_at into at from aro_terms_acceptances where user_id = p_user and doc = p_doc and version = p_version;
  return jsonb_build_object('doc', p_doc, 'version', p_version, 'accepted_at', at);
end $$;

create or replace function public.aro_terms_accepted(p_user text, p_doc text, p_version text)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from aro_terms_acceptances where user_id = p_user and doc = p_doc and version = p_version)
$$;

revoke all on function public.aro_terms_accept(text, text, text, text) from public, anon, authenticated;
revoke all on function public.aro_terms_accepted(text, text, text) from public, anon, authenticated;
grant execute on function public.aro_terms_accept(text, text, text, text) to service_role;
grant execute on function public.aro_terms_accepted(text, text, text) to service_role;
