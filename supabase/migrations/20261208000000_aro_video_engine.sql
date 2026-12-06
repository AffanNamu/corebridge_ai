-- ARO Video 1.0 (docs/VIDEO_PIPELINE.md): "make a video about …" becomes a finished MP4.
--
-- The video.motion engine directs a storyboard with ARO 1.5, animates it with ARO's motion kit and
-- renders it in the code sandbox with HyperFrames (Apache-2.0); the MP4 lands in the private
-- aro-assets bucket under the user's folder and is saved as a video asset. Free while it runs on the
-- CPU sandbox (a render costs about a cent of sandbox time).

insert into public.aro_engines (id, studio, label, status, credits_per_job, max_attempts, deadline_seconds, description) values
  ('video.motion', 'video', 'Motion video (ARO Video 1.0)', 'live', 0, 3, 1200,
   'Directs a short motion-design video from a request (story, scenes, look), animates it and renders an MP4 to your Library.')
on conflict (id) do update set studio = excluded.studio, label = excluded.label, status = excluded.status,
  max_attempts = excluded.max_attempts, deadline_seconds = excluded.deadline_seconds, description = excluded.description;
