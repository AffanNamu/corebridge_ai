-- ARO Image 2.0 (image.best): large, very detailed new pictures (aro-jobs/image_engine.ts, infra/image_worker/best.py, docs/ARO_IMAGE.md).
--
-- Price: 20 credits per image (about US$0.09 at the cheapest pack). Refused requests and failed jobs cost nothing (credits back).
--
-- Apply after aro-jobs, ai-router and aro-assets are deployed and the endpoint is tested; it is offered once the secret
-- ARO_IMAGE_BEST_ENDPOINT_ID is set. To switch it off: update public.aro_engines set status = 'off' where id = 'image.best'.

insert into public.aro_engines (id, studio, label, status, credits_per_job, max_attempts, deadline_seconds, description) values
  ('image.best', 'image', 'ARO Image 2.0: the best quality', 'preview', 20, 3, 1800,
   'Makes a large picture (about 4 megapixels) with many things in their right places, real textures and clear faces. One to two minutes when warm; the first one after a quiet spell takes longer. Built on HiDream-O1-Image (HiDream.ai, MIT) and FLUX.2 [klein] 4B (Black Forest Labs, Apache-2.0). Every image is marked as AI-made.')
on conflict (id) do update set
  label = excluded.label, studio = excluded.studio, max_attempts = excluded.max_attempts,
  deadline_seconds = excluded.deadline_seconds, description = excluded.description;

-- Library thumbnails: also the small copy of an ARO Image 2.0 picture. The function is changed in place, not written again, because
-- 20270122000000 and 20270125000000 (which know this copy too) may be applied before or after this one.
do $do$
declare
  d   text := pg_get_functiondef('public.aro_asset_posters(text, jsonb)'::regprocedure);
  old constant text := $q$v.meta->>'thumbnail_path' like p_user || '/images/%/image.png'$q$;
begin
  if position('/preview.jpg' in d) = 0 then
    if position(old in d) = 0 then raise exception 'aro_asset_posters is not the function this change expects'; end if;
    execute replace(d, old, '(' || old || $q$ or v.meta->>'thumbnail_path' like p_user || '/images/%/preview.jpg')$q$);
  end if;
end $do$;
