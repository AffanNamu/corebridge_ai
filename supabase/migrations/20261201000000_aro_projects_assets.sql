-- Shared projects and assets (docs/ARO_PLATFORM_PLAN.md Phase 2, section 9).
--
--   * Projects group a user's work: chats (Firestore conversations point at a
--     project by id), assets and, later, jobs. Projects that lived in Firestore
--     are imported once; legacy_id keeps the old id so old links still work.
--   * Assets are every result: text, code, images, audio, video, 3D models,
--     documents. Each change is a new immutable version; the asset points at its
--     current one. Small text is stored inline; files live in Storage (private
--     bucket "aro-assets", or the existing "files" bucket for uploads).
--   * Links record where an asset came from ("derived_from", "uses", "variant_of"),
--     which is how one Studio's output feeds the next.
--
-- Same security model as the other ARO tables: RLS on, no policies, and the
-- functions are executable by service_role only (the aro-assets Edge Function,
-- after it verified the caller's Firebase ID token).

-- ------------------------------------------------------------------ tables

create table public.aro_projects (
  id          uuid primary key default gen_random_uuid(),
  user_id     text not null,
  name        text not null check (length(name) between 1 and 120),
  description text not null default '' check (length(description) <= 2000),
  legacy_id   text check (legacy_id is null or length(legacy_id) between 1 and 128),
  archived    boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (user_id, legacy_id)
);
create index aro_projects_user on public.aro_projects (user_id, updated_at desc);

create table public.aro_assets (
  id              uuid primary key default gen_random_uuid(),
  user_id         text not null,
  project_id      uuid references public.aro_projects (id) on delete set null,
  kind            text not null check (kind in ('text', 'code', 'image', 'audio', 'video', 'model3d', 'document', 'dataset', 'other')),
  title           text not null check (length(title) between 1 and 200),
  source          text not null check (source in ('chat', 'studio', 'upload', 'agent', 'artifact', 'job')),
  -- The record this asset mirrors (a Firestore artifact or file id), so mirroring is idempotent.
  source_ref      text check (source_ref is null or length(source_ref) between 1 and 200),
  current_version integer not null default 1 check (current_version >= 1),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  unique (user_id, source, source_ref)
);
create index aro_assets_user on public.aro_assets (user_id, updated_at desc);
create index aro_assets_project on public.aro_assets (project_id, updated_at desc);

create table public.aro_asset_versions (
  asset_id       uuid not null references public.aro_assets (id) on delete cascade,
  version        integer not null check (version >= 1),
  storage_bucket text check (storage_bucket in ('aro-assets', 'files')),
  storage_path   text check (storage_path is null or length(storage_path) between 3 and 500),
  inline_text    text check (inline_text is null or length(inline_text) <= 200000),
  mime           text not null default 'text/plain' check (length(mime) between 3 and 120),
  bytes          bigint not null default 0 check (bytes >= 0),
  sha256         text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  meta           jsonb not null default '{}'::jsonb,
  prompt         text check (prompt is null or length(prompt) <= 8000),
  job_id         uuid,
  created_at     timestamptz not null default now(),
  primary key (asset_id, version),
  check ((storage_path is null) = (storage_bucket is null)),
  check (storage_path is not null or inline_text is not null)
);

create table public.aro_asset_links (
  from_asset   uuid not null references public.aro_assets (id) on delete cascade,
  from_version integer not null,
  to_asset     uuid not null references public.aro_assets (id) on delete cascade,
  to_version   integer not null,
  relation     text not null check (relation in ('derived_from', 'uses', 'variant_of')),
  created_at   timestamptz not null default now(),
  primary key (from_asset, from_version, to_asset, to_version, relation),
  check (from_asset <> to_asset)
);
create index aro_asset_links_to on public.aro_asset_links (to_asset);

alter table public.aro_projects enable row level security;
alter table public.aro_assets enable row level security;
alter table public.aro_asset_versions enable row level security;
alter table public.aro_asset_links enable row level security;
revoke all on table public.aro_projects, public.aro_assets, public.aro_asset_versions, public.aro_asset_links from anon, authenticated;
grant all on table public.aro_projects, public.aro_assets, public.aro_asset_versions, public.aro_asset_links to service_role;

-- Private bucket for generated and saved files (only on Supabase; tests have no storage schema).
do $$
begin
  if exists (select 1 from pg_namespace where nspname = 'storage') then
    insert into storage.buckets (id, name, public, file_size_limit)
    values ('aro-assets', 'aro-assets', false, 52428800)
    on conflict (id) do nothing;
  end if;
end $$;

-- ---------------------------------------------------------------- projects

create or replace function public.aro_project_json(p aro_projects)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'id', p.id, 'name', p.name, 'description', p.description, 'legacy_id', p.legacy_id, 'archived', p.archived,
    'created_at', p.created_at, 'updated_at', p.updated_at,
    'asset_count', (select count(*) from aro_assets a where a.project_id = p.id))
$$;

-- Creates (p_id null) or updates a project. With p_legacy_id, an already imported
-- project is returned unchanged, so importing twice is harmless. Limit: 200 projects.
create or replace function public.aro_project_save(p_user text, p_id uuid, p_name text, p_description text, p_legacy_id text default null)
returns jsonb language plpgsql set search_path = public as $$
declare
  v aro_projects;
  v_name text := btrim(coalesce(p_name, ''));
begin
  if v_name = '' then return jsonb_build_object('error', 'Give the project a name.'); end if;
  if length(v_name) > 120 then return jsonb_build_object('error', 'Project names can be up to 120 characters.'); end if;
  if p_id is not null then
    update aro_projects set name = v_name, description = left(coalesce(p_description, ''), 2000), updated_at = now()
     where id = p_id and user_id = p_user returning * into v;
    if not found then return jsonb_build_object('error', 'Project not found.'); end if;
    return jsonb_build_object('project', aro_project_json(v));
  end if;
  if p_legacy_id is not null then
    select * into v from aro_projects where user_id = p_user and legacy_id = p_legacy_id;
    if found then return jsonb_build_object('project', aro_project_json(v), 'existing', true); end if;
  end if;
  if (select count(*) from aro_projects where user_id = p_user) >= 200 then
    return jsonb_build_object('error', 'You have reached 200 projects. Delete some first.');
  end if;
  insert into aro_projects (user_id, name, description, legacy_id)
  values (p_user, v_name, left(coalesce(p_description, ''), 2000), p_legacy_id) returning * into v;
  return jsonb_build_object('project', aro_project_json(v));
end $$;

create or replace function public.aro_project_list(p_user text)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(aro_project_json(p) order by p.updated_at desc), '[]'::jsonb)
    from aro_projects p where p.user_id = p_user and not p.archived
$$;

-- Deletes a project. Its assets stay in the Library, no longer in a project.
create or replace function public.aro_project_delete(p_user text, p_id uuid)
returns boolean language plpgsql set search_path = public as $$
begin
  delete from aro_projects where id = p_id and user_id = p_user;
  return found;
end $$;

-- ------------------------------------------------------------------ assets

create or replace function public.aro_asset_json(a aro_assets, p_full boolean default false)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'id', a.id, 'project_id', a.project_id, 'kind', a.kind, 'title', a.title, 'source', a.source, 'source_ref', a.source_ref,
    'current_version', a.current_version, 'created_at', a.created_at, 'updated_at', a.updated_at,
    'mime', v.mime, 'bytes', v.bytes, 'meta', v.meta, 'has_file', v.storage_path is not null,
    'preview', left(v.inline_text, 280))
    || case when p_full then jsonb_build_object(
      'text', v.inline_text, 'prompt', v.prompt,
      'versions', (select coalesce(jsonb_agg(jsonb_build_object('version', x.version, 'mime', x.mime, 'bytes', x.bytes,
                     'has_file', x.storage_path is not null, 'created_at', x.created_at) order by x.version desc), '[]'::jsonb)
                   from aro_asset_versions x where x.asset_id = a.id),
      'links', (select coalesce(jsonb_agg(jsonb_build_object('to_asset', l.to_asset, 'to_version', l.to_version, 'relation', l.relation,
                  'title', t.title, 'kind', t.kind)), '[]'::jsonb)
                from aro_asset_links l join aro_assets t on t.id = l.to_asset
                where l.from_asset = a.id and l.from_version = a.current_version))
    else '{}'::jsonb end
  from aro_asset_versions v where v.asset_id = a.id and v.version = a.current_version
$$;

-- Saves an asset: a new asset, or a new version of an existing one (p->>'asset_id',
-- or the asset already mirroring p->>'source_ref'). A version identical to the
-- current one (same sha256) is not stored again.
--   p: { asset_id?, project_id?, kind, title, source, source_ref?,
--        version: { storage_bucket?, storage_path?, text?, mime, bytes?, sha256?, meta?, prompt?, job_id? },
--        links?: [{ to_asset, to_version?, relation }] }
-- Limits: 5,000 assets and 50,000 versions per user.
create or replace function public.aro_asset_save(p_user text, p jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  a aro_assets;
  v jsonb := coalesce(p->'version', '{}'::jsonb);
  v_project uuid := nullif(p->>'project_id', '')::uuid;
  v_path text := nullif(v->>'storage_path', '');
  v_bucket text := case when nullif(v->>'storage_path', '') is null then null else coalesce(nullif(v->>'storage_bucket', ''), 'aro-assets') end;
  v_text text := v->>'text';
  v_sha text := nullif(v->>'sha256', '');
  v_next integer;
  v_current_sha text;
  l jsonb;
  v_to aro_assets;
begin
  if v_path is null and v_text is null then return jsonb_build_object('error', 'An asset needs text or a file.'); end if;
  if v_path is not null and (left(v_path, length(p_user) + 1) <> p_user || '/' or v_path like '%..%') then
    return jsonb_build_object('error', 'That file does not belong to you.');
  end if;
  if v_text is not null and length(v_text) > 200000 then
    return jsonb_build_object('error', 'Text assets can be up to 200,000 characters; save it as a file instead.');
  end if;
  if v_project is not null and not exists (select 1 from aro_projects where id = v_project and user_id = p_user) then
    return jsonb_build_object('error', 'Project not found.');
  end if;

  if nullif(p->>'asset_id', '') is not null then
    select * into a from aro_assets where id = (p->>'asset_id')::uuid and user_id = p_user for update;
    if not found then return jsonb_build_object('error', 'Asset not found.'); end if;
  elsif nullif(p->>'source_ref', '') is not null then
    select * into a from aro_assets where user_id = p_user and source = p->>'source' and source_ref = p->>'source_ref' for update;
  end if;

  if a.id is not null then
    select sha256 into v_current_sha from aro_asset_versions where asset_id = a.id and version = a.current_version;
    if v_sha is not null and v_sha = v_current_sha then
      -- Same content: only the title or project may have changed.
      update aro_assets set title = coalesce(nullif(btrim(p->>'title'), ''), title),
             project_id = case when p ? 'project_id' then v_project else project_id end, updated_at = now()
       where id = a.id returning * into a;
      return jsonb_build_object('asset', aro_asset_json(a), 'unchanged', true);
    end if;
    if (select count(*) from aro_asset_versions x join aro_assets y on y.id = x.asset_id where y.user_id = p_user) >= 50000 then
      return jsonb_build_object('error', 'You have reached the version limit. Delete some assets first.');
    end if;
    v_next := a.current_version + 1;
  else
    if (select count(*) from aro_assets where user_id = p_user) >= 5000 then
      return jsonb_build_object('error', 'Your Library is full (5,000 assets). Delete some first.');
    end if;
    begin
      insert into aro_assets (user_id, project_id, kind, title, source, source_ref)
      values (p_user, v_project, p->>'kind', left(coalesce(nullif(btrim(p->>'title'), ''), 'Untitled'), 200),
              coalesce(p->>'source', 'chat'), nullif(p->>'source_ref', ''))
      returning * into a;
    exception when check_violation then
      return jsonb_build_object('error', 'Unknown asset kind or source.');
    end;
    v_next := 1;
  end if;

  insert into aro_asset_versions (asset_id, version, storage_bucket, storage_path, inline_text, mime, bytes, sha256, meta, prompt, job_id)
  values (a.id, v_next, v_bucket, v_path, v_text, coalesce(nullif(v->>'mime', ''), 'text/plain'),
          coalesce((v->>'bytes')::bigint, coalesce(octet_length(v_text), 0)), v_sha, coalesce(v->'meta', '{}'::jsonb),
          left(v->>'prompt', 8000), nullif(v->>'job_id', '')::uuid);
  update aro_assets set current_version = v_next,
         title = coalesce(nullif(btrim(p->>'title'), ''), title),
         project_id = case when p ? 'project_id' then v_project else project_id end,
         updated_at = now()
   where id = a.id returning * into a;

  for l in select * from jsonb_array_elements(coalesce(p->'links', '[]'::jsonb)) loop
    select * into v_to from aro_assets where id = nullif(l->>'to_asset', '')::uuid and user_id = p_user;
    continue when v_to.id is null or v_to.id = a.id;
    insert into aro_asset_links (from_asset, from_version, to_asset, to_version, relation)
    values (a.id, v_next, v_to.id, coalesce((l->>'to_version')::integer, v_to.current_version), coalesce(l->>'relation', 'derived_from'))
    on conflict do nothing;
  end loop;
  if v_project is not null then update aro_projects set updated_at = now() where id = v_project; end if;
  return jsonb_build_object('asset', aro_asset_json(a), 'version', v_next);
end $$;

-- Lists assets, newest first. p_filter: { project_id?, kind?, query?, limit? (1..200), before? (updated_at) }.
create or replace function public.aro_asset_list(p_user text, p_filter jsonb default '{}'::jsonb)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(aro_asset_json(a) order by a.updated_at desc), '[]'::jsonb)
    from (select * from aro_assets a
           where a.user_id = p_user
             and (nullif(p_filter->>'project_id', '') is null or a.project_id = (p_filter->>'project_id')::uuid)
             and (nullif(p_filter->>'kind', '') is null or a.kind = p_filter->>'kind')
             and (nullif(p_filter->>'query', '') is null or a.title ilike '%' || replace(replace(p_filter->>'query', '%', '\%'), '_', '\_') || '%')
             and (nullif(p_filter->>'before', '') is null or a.updated_at < (p_filter->>'before')::timestamptz)
           order by a.updated_at desc
           limit least(greatest(coalesce((p_filter->>'limit')::integer, 50), 1), 200)) a
$$;

-- One asset with its versions and links (the current version's text in full).
create or replace function public.aro_asset_get(p_user text, p_id uuid)
returns jsonb language sql stable set search_path = public as $$
  select aro_asset_json(a, true) from aro_assets a where a.id = p_id and a.user_id = p_user
$$;

-- Where a version's file lives, for a signed download link. null when it has no file.
create or replace function public.aro_asset_file(p_user text, p_id uuid, p_version integer default null)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('bucket', v.storage_bucket, 'path', v.storage_path, 'mime', v.mime, 'title', a.title)
    from aro_assets a join aro_asset_versions v on v.asset_id = a.id and v.version = coalesce(p_version, a.current_version)
   where a.id = p_id and a.user_id = p_user and v.storage_path is not null
$$;

-- Renames an asset or moves it to another project (p_patch: { title?, project_id? (null = none) }).
create or replace function public.aro_asset_update(p_user text, p_id uuid, p_patch jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  a aro_assets;
  v_project uuid := nullif(p_patch->>'project_id', '')::uuid;
begin
  if v_project is not null and not exists (select 1 from aro_projects where id = v_project and user_id = p_user) then
    return jsonb_build_object('error', 'Project not found.');
  end if;
  update aro_assets
     set title = left(coalesce(nullif(btrim(p_patch->>'title'), ''), title), 200),
         project_id = case when p_patch ? 'project_id' then v_project else project_id end,
         updated_at = now()
   where id = p_id and user_id = p_user returning * into a;
  if not found then return jsonb_build_object('error', 'Asset not found.'); end if;
  return jsonb_build_object('asset', aro_asset_json(a));
end $$;

-- Deletes an asset and all its versions; returns the files to remove from Storage.
create or replace function public.aro_asset_delete(p_user text, p_id uuid)
returns jsonb language plpgsql set search_path = public as $$
declare v_files jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('bucket', v.storage_bucket, 'path', v.storage_path)), '[]'::jsonb) into v_files
    from aro_asset_versions v join aro_assets a on a.id = v.asset_id
   where a.id = p_id and a.user_id = p_user and v.storage_path is not null
     -- A file still used by another asset (an upload mirrored twice) stays.
     and not exists (select 1 from aro_asset_versions o join aro_assets oa on oa.id = o.asset_id
                      where o.storage_path = v.storage_path and oa.id <> p_id);
  delete from aro_assets where id = p_id and user_id = p_user;
  if not found then return jsonb_build_object('error', 'Asset not found.'); end if;
  return jsonb_build_object('deleted', true, 'files', v_files);
end $$;

-- The asset mirroring a record elsewhere (a Firestore artifact or file), or null.
create or replace function public.aro_asset_by_ref(p_user text, p_source text, p_ref text)
returns uuid language sql stable set search_path = public as $$
  select id from aro_assets where user_id = p_user and source = p_source and source_ref = p_ref
$$;

do $$
declare f text;
begin
  foreach f in array array[
    'aro_asset_by_ref(text, text, text)', 'aro_project_json(aro_projects)', 'aro_project_save(text, uuid, text, text, text)', 'aro_project_list(text)',
    'aro_project_delete(text, uuid)', 'aro_asset_json(aro_assets, boolean)', 'aro_asset_save(text, jsonb)',
    'aro_asset_list(text, jsonb)', 'aro_asset_get(text, uuid)', 'aro_asset_file(text, uuid, integer)',
    'aro_asset_update(text, uuid, jsonb)', 'aro_asset_delete(text, uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
