-- Live-test previews (aro-preview function, docs/ARO_CLIPS.md "Seeing the output").
--
-- Files in Storage are private. To show the owner what a live test made, an operator with database access creates a
-- one-time ticket for one file of the live-test user; aro-preview trades it for a 2-minute signed download link.
-- Only files under "aro-live-test/" can be ticketed, a ticket works once and only for 10 minutes, and nobody but the
-- service role can read or create tickets.

create table if not exists public.aro_preview_tickets (
  id uuid primary key default gen_random_uuid(),
  path text not null check (path ~ '^aro-live-test/[A-Za-z0-9._/-]{1,255}$' and path !~ '\.\.'),
  created_at timestamptz not null default now(),
  used_at timestamptz
);
alter table public.aro_preview_tickets enable row level security;
revoke all on table public.aro_preview_tickets from anon, authenticated;
grant all on table public.aro_preview_tickets to service_role;

-- The ticket's file path, once: null when the ticket is unknown, used or older than 10 minutes.
create or replace function public.aro_preview_take(p_id uuid) returns text
language sql security definer set search_path = public as $$
  update public.aro_preview_tickets set used_at = now()
  where id = p_id and used_at is null and created_at > now() - interval '10 minutes'
  returning path;
$$;
revoke all on function public.aro_preview_take(uuid) from public, anon, authenticated;
grant execute on function public.aro_preview_take(uuid) to service_role;
