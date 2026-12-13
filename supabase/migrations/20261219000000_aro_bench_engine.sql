-- ARO Code model test bench (docs/MODEL_BENCH.md, aro-jobs/bench_engine.ts): runs the real coding agent on small
-- made-up projects with each model being considered, and reports what it got right, how long it took and what it
-- cost, plus how many tasks a monthly plan can include. Admin only: aro-jobs refuses it for anyone else and hides
-- it from their engine list. Costs nothing in ARO credits; the model calls are billed by each model's provider
-- (keys in Supabase secrets named BENCH_*).

insert into public.aro_engines (id, studio, label, status, credits_per_job, max_attempts, deadline_seconds, description) values
  ('bench.models', 'admin', 'ARO Code model test', 'preview', 0, 3, 14400,
   'Admin tool: the same small coding tasks for each model, with a report of right answers, time, cost and plan maths.')
on conflict (id) do update set studio = excluded.studio, label = excluded.label, max_attempts = excluded.max_attempts,
  deadline_seconds = excluded.deadline_seconds, description = excluded.description;
