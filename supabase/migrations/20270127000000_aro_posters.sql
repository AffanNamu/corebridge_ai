-- Posters (docs/POSTERS.md): posters, flyers, invitations and covers whose words are right, drawn by ARO's own code
-- (aro-jobs/poster_engine.ts, _shared/poster/) and saved as a print picture and a PDF.
--
-- Apply after aro-jobs and ai-router are deployed. Needs nothing new on the sandbox.
-- To switch it off again: update public.aro_engines set status = 'off' where id = 'poster.make'; requests then go to ARO Image as before.

insert into public.aro_engines (id, studio, label, status, credits_per_job, max_attempts, deadline_seconds, description) values
  ('poster.make', 'image', 'Poster', 'preview', 0, 4, 900,
   'Designs a poster, flyer, invitation, book cover or album cover: ARO chooses the words, the picture and the colours, and code draws them, so every letter is right. Ready to print (PNG at 300 dots an inch on A4, and PDF), and changed afterwards in plain words. Only what the user said is on it.')
on conflict (id) do update set
  label = excluded.label, studio = excluded.studio, max_attempts = excluded.max_attempts,
  deadline_seconds = excluded.deadline_seconds, description = excluded.description;
