-- @aro through ARO's GitHub App (aro-github): GitHub sends each event once or more (it retries when it doesn't hear
-- back in time), and aro-github hands long work on to itself. Each delivery and each hand-on is handled once.

create table if not exists public.aro_github_deliveries (
  id text primary key,
  created_at timestamptz not null default now()
);
alter table public.aro_github_deliveries enable row level security;

-- True the first time an id is seen (then it's handled); false for a repeat. Ids older than 3 days are dropped.
create or replace function public.aro_github_delivery_claim(p_id text)
returns boolean language plpgsql set search_path = public as $$
declare n int;
begin
  if p_id is null or length(p_id) not between 1 and 200 then return false; end if;
  delete from aro_github_deliveries where created_at < now() - interval '3 days';
  insert into aro_github_deliveries (id) values (p_id) on conflict (id) do nothing;
  get diagnostics n = row_count;
  return n = 1;
end $$;

revoke all on table public.aro_github_deliveries from public, anon, authenticated;
revoke all on function public.aro_github_delivery_claim(text) from public, anon, authenticated;
grant all on table public.aro_github_deliveries to service_role;
grant execute on function public.aro_github_delivery_claim(text) to service_role;
