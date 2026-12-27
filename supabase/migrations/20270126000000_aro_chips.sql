-- Chip layouts (docs/CHIP_LAYOUT.md): the drawn silicon (GDSII) of a digital design that ARO finished and tested
-- (aro-jobs/chip_engine.ts, _shared/electronics/chip_design.ts, chip_runner.py). No model is asked: the open chip tools draw,
-- and their measurements decide.
--
-- Apply this LAST: after 20270122000000 (designs) and 20270125000000 (boards, the same machine and the same place for files), after the
-- machine at BOARD_SANDBOX_URL runs an image with the chip tools, and after aro-jobs, ai-router and export-artifact are deployed.
-- To switch it off again: update public.aro_engines set status = 'off' where id = 'electronics.chip';

insert into public.aro_engines (id, studio, label, status, credits_per_job, max_attempts, deadline_seconds, description) values
  ('electronics.chip', 'electronics', 'Chip layout', 'preview', 0, 4, 7200,
   'Draws a digital design that ARO finished and tested as silicon in the open SKY130 process (130 nm): cells, wires and layers up to the layout file (GDSII), checked against the rules of the factory, for speed in nine conditions, and with the design''s own tests on the finished gates. One block with one clock. Checked in software only, never made or measured.')
on conflict (id) do update set
  label = excluded.label, studio = excluded.studio, max_attempts = excluded.max_attempts,
  deadline_seconds = excluded.deadline_seconds, description = excluded.description;
