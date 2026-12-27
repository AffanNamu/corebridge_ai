-- Electronics and chips (docs/ELECTRONICS_AND_CHIPS.md): designs that real tools judge (aro-jobs/electronics_engine.ts,
-- _shared/electronics/). The model writes the design; Verilator, Icarus Verilog, Yosys, SymbiYosys, nextpnr and ngspice
-- in the code sandbox decide whether it is right.
--
-- Apply this LAST: after the sandbox runs an image that has the tools, and after aro-jobs and ai-router are deployed.
-- To switch it off again: update public.aro_engines set status = 'off' where id = 'electronics.design';
-- (the chat then answers such requests itself).
-- The deadline is long because a big design is made and proven block by block. No credits while it is a preview.

insert into public.aro_engines (id, studio, label, status, credits_per_job, max_attempts, deadline_seconds, description) values
  ('electronics.design', 'electronics', 'Electronics design', 'preview', 0, 4, 10800,
   'Designs a circuit or a digital chip block from your brief and tests it with real tools: circuits in ngspice with part tolerances, temperatures and part loads; digital designs in SystemVerilog, simulated, turned into gates, proven and placed on an FPGA type. Tested in software only, never built or measured.')
on conflict (id) do update set
  label = excluded.label, studio = excluded.studio, max_attempts = excluded.max_attempts,
  deadline_seconds = excluded.deadline_seconds, description = excluded.description;

-- The result sheet of an electronics design: a picture in the user's own folder beside a text asset, or null.
create or replace function public.aro_electronics_picture(p_user text, p_meta jsonb)
returns text language sql immutable set search_path = public as $$
  select p_meta->>'poster_path'
   where split_part(p_meta->>'poster_path', '/', 1) = p_user and p_meta->>'poster_path' ~ '^[^/]+/electronics/[0-9a-f-]{36}/plot\.(png|jpg)$'
$$;

-- Library thumbnails: as in 20270103000000, and now the result sheet of an electronics design (a text asset with a
-- picture beside it). Only paths inside the user's own folder.
create or replace function public.aro_asset_posters(p_user text, p_ids jsonb)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_object_agg(a.id, coalesce(v.meta->>'poster_path', v.meta->>'thumbnail_path')), '{}'::jsonb)
    from aro_assets a
    join aro_asset_versions v on v.asset_id = a.id and v.version = a.current_version
   where a.user_id = p_user
     and a.id::text in (select x from jsonb_array_elements_text(case when jsonb_typeof(p_ids) = 'array' then p_ids else '[]' end) x limit 50)
     and ((v.storage_bucket = 'aro-assets'
           and (v.meta->>'poster_path' like p_user || '/videos/%.jpg'
                or (v.meta->>'poster_path' is null and a.kind = 'model3d' and v.meta->>'thumbnail_path' like p_user || '/3d/%/thumbnail.png')
                or (v.meta->>'poster_path' is null and a.kind = 'image' and (v.meta->>'thumbnail_path' like p_user || '/images/%/image.png' or v.meta->>'thumbnail_path' like p_user || '/images/%/preview.jpg'))))
          or (a.kind = 'text' and public.aro_electronics_picture(p_user, v.meta) is not null))
$$;
revoke all on function public.aro_asset_posters(text, jsonb) from public, anon, authenticated;
grant execute on function public.aro_asset_posters(text, jsonb) to service_role;

-- Deleting an asset, as in 20261201000000, and now the result sheet and the files of a board go with their report.
create or replace function public.aro_asset_delete(p_user text, p_id uuid)
returns jsonb language plpgsql set search_path = public as $$
declare v_files jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object('bucket', x.bucket, 'path', x.path)), '[]'::jsonb) into v_files from (
    select v.storage_bucket as bucket, v.storage_path as path
      from aro_asset_versions v join aro_assets a on a.id = v.asset_id
     where a.id = p_id and a.user_id = p_user and v.storage_path is not null
       -- A file still used by another asset (an upload mirrored twice) stays.
       and not exists (select 1 from aro_asset_versions o join aro_assets oa on oa.id = o.asset_id
                        where o.storage_path = v.storage_path and oa.id <> p_id)
    union
    -- The sheet, and beside it the files of a circuit board. A path without a file is no error for the storage.
    select 'aro-assets', f.path
      from aro_asset_versions v join aro_assets a on a.id = v.asset_id
      cross join lateral (values (aro_electronics_picture(p_user, v.meta)), (regexp_replace(aro_electronics_picture(p_user, v.meta), 'plot\.(png|jpg)$', 'board.zip')), (regexp_replace(aro_electronics_picture(p_user, v.meta), 'plot\.(png|jpg)$', 'circuit.sch'))) f(path)
     where a.id = p_id and a.user_id = p_user and a.kind = 'text' and aro_electronics_picture(p_user, v.meta) is not null
       and not exists (select 1 from aro_asset_versions o where o.asset_id <> p_id and o.meta->>'poster_path' = v.meta->>'poster_path')
  ) x;
  delete from aro_assets where id = p_id and user_id = p_user;
  if not found then return jsonb_build_object('error', 'Asset not found.'); end if;
  return jsonb_build_object('deleted', true, 'files', v_files);
end $$;
do $$
declare f text;
begin
  foreach f in array array['aro_electronics_picture(text, jsonb)', 'aro_asset_delete(text, uuid)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
