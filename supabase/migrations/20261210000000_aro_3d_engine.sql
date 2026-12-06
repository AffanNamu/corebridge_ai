-- ARO 3D 1.0: one photo becomes a game-ready 3D model (aro-jobs/model3d_engine.ts, docs/ARO_3D.md).
--
-- Price: 80 credits per model. The GPU costs about US$0.07 for a warm run and up to about $0.20 for a cold start
-- with a share of failed runs; 80 credits bring in at least NGN 614 (500-credit pack, after payment fees), about
-- US$0.36, so every finished model is profitable even in the worst case (docs/ARO_3D.md, "Price and profit").
-- Failed jobs return their credits. Preview: it shows as a preview in the app until it is switched to live.

insert into public.aro_engines (id, studio, label, status, credits_per_job, max_attempts, deadline_seconds, description) values
  ('3d.from_image', '3d', 'ARO 3D 1.0: 3D model from a photo', 'preview', 80, 2, 2700,
   'Turns one photo into a game-ready 3D model (GLB with detail levels and collision). About 3 minutes; the first run after idle adds about 5. Built on open models (TripoSG).')
on conflict (id) do update set
  label = excluded.label, studio = excluded.studio, max_attempts = excluded.max_attempts,
  deadline_seconds = excluded.deadline_seconds, description = excluded.description;

-- Library thumbnails: video posters, and now the render of each 3D model (meta.thumbnail_path). Only paths inside
-- the user's own folder are returned.
create or replace function public.aro_asset_posters(p_user text, p_ids jsonb)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_object_agg(a.id, coalesce(v.meta->>'poster_path', v.meta->>'thumbnail_path')), '{}'::jsonb)
    from aro_assets a
    join aro_asset_versions v on v.asset_id = a.id and v.version = a.current_version
   where a.user_id = p_user
     and a.id::text in (select x from jsonb_array_elements_text(case when jsonb_typeof(p_ids) = 'array' then p_ids else '[]' end) x limit 50)
     and v.storage_bucket = 'aro-assets'
     and (v.meta->>'poster_path' like p_user || '/videos/%.jpg'
          or (v.meta->>'poster_path' is null and a.kind = 'model3d' and v.meta->>'thumbnail_path' like p_user || '/3d/%/thumbnail.png'))
$$;
revoke all on function public.aro_asset_posters(text, jsonb) from public, anon, authenticated;
grant execute on function public.aro_asset_posters(text, jsonb) to service_role;
