-- ARO Video 1.1 (docs/VIDEO_PIPELINE.md): poster thumbnails and the engine's new name.
--
-- aro_asset_posters gives the poster path of each of the user's video assets (current version), so aro-assets can
-- sign them in one call for the Library. Only paths inside the user's own storage folder are returned.

create or replace function public.aro_asset_posters(p_user text, p_ids jsonb)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_object_agg(a.id, v.meta->>'poster_path'), '{}'::jsonb)
    from aro_assets a
    join aro_asset_versions v on v.asset_id = a.id and v.version = a.current_version
   where a.user_id = p_user
     and a.id::text in (select x from jsonb_array_elements_text(case when jsonb_typeof(p_ids) = 'array' then p_ids else '[]' end) x limit 50)
     and v.storage_bucket = 'aro-assets'
     and v.meta->>'poster_path' like p_user || '/videos/%.jpg'
$$;
revoke all on function public.aro_asset_posters(text, jsonb) from public, anon, authenticated;
grant execute on function public.aro_asset_posters(text, jsonb) to service_role;

update public.aro_engines
   set label = 'Motion video (ARO Video 1.1)',
       description = 'Directs a short motion-design video from a request (story, scenes, look), animates it and renders an MP4 to your Library. Remake any video in another shape.'
 where id = 'video.motion';
