-- ARO Connect, phase E (docs/ARO_CONNECT.md): custom connectors. Calls the user writes in a form (or takes from a
-- template for a self-hosted tool) are stored like an API description's operations, with way 'custom'. The spec also
-- keeps the calls themselves ({ via: 'cloud' | 'bridge', service?, template?, calls }) so the form can be edited later.
-- A custom connector "via bridge" runs on the user's computer through ARO Bridge: its address and key stay there, and
-- ARO keeps only the service's name. No secrets are stored here.

alter table public.aro_connectors drop constraint if exists aro_connectors_way_check;
alter table public.aro_connectors add constraint aro_connectors_way_check check (way in ('openapi', 'graphql', 'custom'));

-- What the app lists next to each API connection, now with where a custom connector runs.
create or replace function public.aro_connector_list(p_user text)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', connection_id, 'way', way, 'source_url', source_url, 'title', title,
    'ops', jsonb_array_length(spec->'ops'), 'auth', spec->'auth'->>'type',
    'via', spec->'custom'->>'via', 'service', spec->'custom'->>'service', 'template', spec->'custom'->>'template',
    'updated_at', updated_at) order by updated_at), '[]'::jsonb)
    from aro_connectors where user_id = p_user
$$;

revoke all on function public.aro_connector_list(text) from public, anon, authenticated;
grant execute on function public.aro_connector_list(text) to service_role;
