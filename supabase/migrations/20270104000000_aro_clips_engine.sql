-- ARO Clips 1.0: a long video the user uploaded becomes vertical shorts (aro-jobs/clips_engine.ts, docs/ARO_CLIPS.md).
--
-- One plan per request (aro-jobs kit_submit, kit "clips"): video.clips finds the moments (the CPU sandbox hears every
-- word with Whisper small, finds the shot changes and the faces; ARO picks the parts), then one video.clip job per short
-- reframes that part to 1080x1920 around the faces, burns in word-by-word captions and masters the sound to -14 LUFS.
--
-- Price: 20 credits to find the moments, 5 per short (3 shorts = 35 credits, about US$0.16 at the cheapest pack). Cost:
-- the CPU sandbox reads about 3 seconds of video per second of work, so a 10-minute video is about 3-4 minutes of sandbox
-- time (about $0.02) plus one model call; each 30-second short is about 30 seconds (under $0.005). A 60-minute video
-- costs about $0.12 to scan. A short that can't be made, or a failed scan, costs the user nothing (credits back).
-- Preview until the live test has passed.

insert into public.aro_engines (id, studio, label, status, credits_per_job, max_attempts, deadline_seconds, description) values
  ('video.clips', 'video', 'ARO Clips 1.0: find the best moments in a video', 'preview', 20, 3, 3600,
   'Listens to your whole video (speech to text with a time for every word, in about 99 languages), finds the shot changes and the faces, and picks the parts that work as shorts on their own. The transcript and the picks go to your Library. Videos up to 60 minutes.'),
  ('video.clip', 'video', 'ARO Clips 1.0: one vertical short', 'preview', 5, 3, 1800,
   'Turns one chosen part of your video into a 9:16 short: each shot framed on the faces (or shown whole on a blurred copy when people would be cut off), word-by-word captions, and the sound evened out to -14 LUFS.')
on conflict (id) do update set
  label = excluded.label, studio = excluded.studio, max_attempts = excluded.max_attempts,
  deadline_seconds = excluded.deadline_seconds, description = excluded.description;
