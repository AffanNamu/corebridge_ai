-- 3D models in more formats (docs/ARO_CODE_WORKSPACE.md, "Game and print formats").
--
-- A model3d asset's current version keeps its GLB as the file, and lists other formats of the same model in
-- meta.files: [{ format: 'fbx' | 'obj' | 'stl', path, bytes, mime }] (files next to model.glb in <user>/3d/<id>/).
-- meta.converting: { job_id, formats, started } while the sandbox converts it (aro-assets model_convert).

-- The current version's file and meta of one of the user's 3D models.
create or replace function public.aro_asset_model(p_user text, p_id uuid)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object('asset_id', a.id, 'title', a.title, 'version', v.version, 'bucket', v.storage_bucket,
                            'path', v.storage_path, 'meta', coalesce(v.meta, '{}'::jsonb))
    from aro_assets a join aro_asset_versions v on v.asset_id = a.id and v.version = a.current_version
   where a.id = p_id and a.user_id = p_user and a.kind = 'model3d'
$$;

-- Adds formats to the current version (a format already there is replaced) and sets or clears `converting`.
-- p_patch: { files?: [...], converting?: {...} | null }
create or replace function public.aro_asset_model_meta(p_user text, p_id uuid, p_patch jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  a aro_assets;
  v_meta jsonb;
  v_files jsonb;
begin
  select * into a from aro_assets where id = p_id and user_id = p_user and kind = 'model3d' for update;
  if a.id is null then return jsonb_build_object('error', 'Model not found.'); end if;
  if p_patch ? 'files' and (jsonb_typeof(p_patch->'files') <> 'array' or jsonb_array_length(p_patch->'files') > 6) then
    return jsonb_build_object('error', 'Invalid files.');
  end if;
  select coalesce(meta, '{}'::jsonb) into v_meta from aro_asset_versions where asset_id = a.id and version = a.current_version;
  if p_patch ? 'files' then
    select coalesce(jsonb_agg(f order by f->>'format'), '[]'::jsonb) into v_files from (
      select distinct on (e->>'format') e as f
        from jsonb_array_elements(coalesce(v_meta->'files', '[]'::jsonb) || (p_patch->'files')) with ordinality t(e, n)
       where jsonb_typeof(e) = 'object' and e->>'format' in ('fbx', 'obj', 'stl')
       order by e->>'format', n desc) s;
    v_meta := v_meta || jsonb_build_object('files', v_files);
  end if;
  if p_patch ? 'converting' then
    v_meta := case when jsonb_typeof(p_patch->'converting') = 'object' then v_meta || jsonb_build_object('converting', p_patch->'converting')
                   else v_meta - 'converting' end;
  end if;
  update aro_asset_versions set meta = v_meta where asset_id = a.id and version = a.current_version;
  update aro_assets set updated_at = now() where id = a.id;
  return jsonb_build_object('asset_id', a.id, 'meta', v_meta);
end $$;

do $$
declare f text;
begin
  foreach f in array array['aro_asset_model(text, uuid)', 'aro_asset_model_meta(text, uuid, jsonb)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
