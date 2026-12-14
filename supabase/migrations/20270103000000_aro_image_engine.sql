-- ARO Image 1.0: text to image and photo editing with FLUX.2 [klein] 4B (aro-jobs/image_engine.ts, docs/ARO_IMAGE.md).
--
-- Price: 10 credits per image (about US$0.045 at the cheapest pack). The GPU (24 GB serverless, $0.75 an hour) costs
-- about $0.002 for a warm image and up to about $0.05 when the worker has to start cold; the two safety checks cost
-- about $0.005. Refused requests and failed jobs cost nothing (credits back). Preview until switched to live.

insert into public.aro_engines (id, studio, label, status, credits_per_job, max_attempts, deadline_seconds, description) values
  ('image.generate', 'image', 'ARO Image 1.0: image from a description, or an edit of your photos', 'preview', 10, 3, 1800,
   'Makes a picture from a description, or edits and combines up to 4 of your photos. A few seconds when warm; the first image after a quiet spell takes a few minutes. Built on FLUX.2 [klein] 4B (Black Forest Labs, Apache-2.0). Every image is marked as AI-made.')
on conflict (id) do update set
  label = excluded.label, studio = excluded.studio, max_attempts = excluded.max_attempts,
  deadline_seconds = excluded.deadline_seconds, description = excluded.description;

-- Library thumbnails: video posters, 3D renders, and now the images themselves. Only paths inside the user's own folder.
create or replace function public.aro_asset_posters(p_user text, p_ids jsonb)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_object_agg(a.id, coalesce(v.meta->>'poster_path', v.meta->>'thumbnail_path')), '{}'::jsonb)
    from aro_assets a
    join aro_asset_versions v on v.asset_id = a.id and v.version = a.current_version
   where a.user_id = p_user
     and a.id::text in (select x from jsonb_array_elements_text(case when jsonb_typeof(p_ids) = 'array' then p_ids else '[]' end) x limit 50)
     and v.storage_bucket = 'aro-assets'
     and (v.meta->>'poster_path' like p_user || '/videos/%.jpg'
          or (v.meta->>'poster_path' is null and a.kind = 'model3d' and v.meta->>'thumbnail_path' like p_user || '/3d/%/thumbnail.png')
          or (v.meta->>'poster_path' is null and a.kind = 'image' and v.meta->>'thumbnail_path' like p_user || '/images/%/image.png'))
$$;
revoke all on function public.aro_asset_posters(text, jsonb) from public, anon, authenticated;
grant execute on function public.aro_asset_posters(text, jsonb) to service_role;
