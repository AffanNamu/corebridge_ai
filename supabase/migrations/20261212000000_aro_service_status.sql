-- Pausing a GPU service when it cannot run (supabase/functions/_shared/gpu_status.ts). When RunPod runs out of money, or no
-- GPU can start, a 3D job would otherwise wait in RunPod's queue until its 45-minute deadline. Instead the job is stopped
-- (credits back), the service is paused for a short while so new requests are refused at once and nothing is charged, and
-- the owner is alerted (at most once an hour per service).

create table if not exists public.aro_service_status (
  service      text primary key check (service ~ '^[a-z0-9_.-]{1,40}$'),
  paused_until timestamptz,
  reason       text,
  detail       jsonb not null default '{}'::jsonb,
  alerted_at   timestamptz,
  updated_at   timestamptz not null default now()
);
alter table public.aro_service_status enable row level security;
revoke all on public.aro_service_status from public, anon, authenticated;

-- Pauses `p_service` for `p_minutes` (never shortens a longer pause). `alert` is true when the owner has not been alerted
-- about this service in the last hour; the caller then sends the alert.
create or replace function public.aro_service_pause(p_service text, p_minutes int, p_reason text, p_detail jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  r aro_service_status;
  alert boolean;
begin
  insert into aro_service_status (service) values (p_service) on conflict (service) do nothing;
  select * into r from aro_service_status where service = p_service for update;
  alert := r.alerted_at is null or r.alerted_at < now() - interval '1 hour';
  update aro_service_status set
    paused_until = greatest(coalesce(paused_until, now()), now() + make_interval(mins => greatest(1, least(p_minutes, 720)))),
    reason = left(p_reason, 200),
    detail = coalesce(p_detail, '{}'::jsonb),
    alerted_at = case when alert then now() else alerted_at end,
    updated_at = now()
  where service = p_service
  returning * into r;
  return jsonb_build_object('service', r.service, 'paused_until', r.paused_until, 'reason', r.reason, 'alert', alert);
end $$;

-- The pause in force, or null.
create or replace function public.aro_service_paused(p_service text)
returns jsonb language sql stable security definer set search_path = public as $$
  select jsonb_build_object('service', service, 'paused_until', paused_until, 'reason', reason,
                            'retry_after_s', greatest(1, ceil(extract(epoch from paused_until - now())))::int)
    from aro_service_status where service = p_service and paused_until > now()
$$;

-- For the admin dashboard: every service's last pause.
create or replace function public.aro_service_list()
returns jsonb language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('service', service, 'paused', coalesce(paused_until > now(), false),
           'paused_until', paused_until, 'reason', reason, 'detail', detail, 'alerted_at', alerted_at, 'updated_at', updated_at)
           order by service), '[]'::jsonb)
    from aro_service_status
$$;

create or replace function public.aro_service_resume(p_service text)
returns boolean language sql security definer set search_path = public as $$
  update aro_service_status set paused_until = null, updated_at = now() where service = p_service returning true
$$;

do $$
declare f text;
begin
  foreach f in array array['aro_service_pause(text, int, text, jsonb)', 'aro_service_paused(text)', 'aro_service_list()', 'aro_service_resume(text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
