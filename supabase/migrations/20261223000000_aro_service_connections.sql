-- Service connections (docs/SERVICE_CONNECTIONS.md): the user's own Supabase projects and Firebase rules, kept like
-- code hosts (sealed, per user), with kind 'service'.
alter table public.aro_connections drop constraint if exists aro_connections_kind_check;
alter table public.aro_connections add constraint aro_connections_kind_check check (kind in ('source', 'deploy', 'service'));
