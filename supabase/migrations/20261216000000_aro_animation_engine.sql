-- ARO Animation 1.0 (docs/ARO_ANIMATION.md): "make a 3D animation of …" becomes a finished MP4.
--
-- The video.blender engine writes a Blender script (or takes one ARO Code's Workspace checked), previews four frames,
-- renders the frames with Blender 4.2 EEVEE in the CPU sandbox in chunks (two at a time), joins them and saves the
-- video to the user's Library (aro-assets bucket, <user>/videos/<job>.mp4 with a .jpg poster and the .py script).
-- About $0.10-0.20 of sandbox time for 10 seconds of 1080p video.
--
-- Shipped OFF: it needs the sandbox image with Xvfb + Mesa (infra/sandbox/image/Dockerfile). To turn it on, point the
-- sandbox endpoint at that image, set ARO_CLOUD_BLENDER=on, then:
--   update public.aro_engines set status = 'live' where id = 'video.blender';

insert into public.aro_engines (id, studio, label, status, credits_per_job, max_attempts, deadline_seconds, description) values
  ('video.blender', 'video', '3D animation (ARO Animation 1.0)', 'off', 0, 3, 10800,
   'Builds a 3D scene in Blender from your description, animates it with a smooth camera move and renders an MP4 to your Library (Blender EEVEE).')
on conflict (id) do update set studio = excluded.studio, label = excluded.label,
  max_attempts = excluded.max_attempts, deadline_seconds = excluded.deadline_seconds, description = excluded.description;
