-- ARO Showcase 1.0 (docs/ARO_SHOWCASE.md): a 3D model filmed like a car advert. The sandbox finds and rigs the wheels
-- (ARO 3D Studio's vehicle auto-rig), then films the car driving on a road under a real HDRI sky, or turning on a studio
-- turntable, with three.js in headless Chromium. The film goes to the user's Library (aro-assets bucket,
-- <user>/videos/<job>.mp4 with a .jpg poster; the rigged model at <user>/models/<job>-rigged.glb).
-- About $0.03-0.06 of sandbox time for 8 seconds of 720p film.
--
-- Shipped OFF: it needs the sandbox image with three.js and the showcase page (infra/sandbox/image/Dockerfile). To turn
-- it on, point the sandbox endpoint at that image, set ARO_SHOWCASE=on, then:
--   update public.aro_engines set status = 'live' where id = 'video.showcase';

insert into public.aro_engines (id, studio, label, status, credits_per_job, max_attempts, deadline_seconds, description) values
  ('video.showcase', 'video', 'Showcase film (ARO Showcase 1.0)', 'off', 0, 3, 3600,
   'Films a 3D model like a car advert: the wheels are found and rigged, then the car drives on a road at sunset, by day or at night, or turns on a studio turntable.')
on conflict (id) do update set studio = excluded.studio, label = excluded.label,
  max_attempts = excluded.max_attempts, deadline_seconds = excluded.deadline_seconds, description = excluded.description;

-- A job's sources also carry the file behind each asset (a 3D model to film), so engines can read it from storage.
create or replace function public.aro_job_sources(j aro_jobs)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('asset_id', a.id, 'version', a.current_version, 'title', a.title, 'kind', a.kind,
           'text', left(v.inline_text, 20000), 'storage_path', v.storage_path, 'mime', v.mime) order by s.ord), '[]'::jsonb)
    from (
      select x.asset_id as id, 0 as ord from aro_job_dependencies d join aro_jobs x on x.id = d.depends_on
       where d.job_id = j.id and x.asset_id is not null
      union
      select (e.value)::uuid, e.ordinality::integer
        from jsonb_array_elements_text(case when jsonb_typeof(j.input->'from_assets') = 'array' then j.input->'from_assets' else '[]'::jsonb end)
             with ordinality e
       where e.value ~ '^[0-9a-f-]{36}$'
    ) s
    join aro_assets a on a.id = s.id and a.user_id = j.user_id
    join aro_asset_versions v on v.asset_id = a.id and v.version = a.current_version
$$;
