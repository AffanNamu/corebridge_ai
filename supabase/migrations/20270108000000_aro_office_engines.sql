-- Office files (platform stage 6, docs/ARO_SKILLS_PLATFORM.md): Excel workbooks and PowerPoint decks
-- (aro-jobs/office_engine.ts, _shared/office/).
--
-- The model describes the file; ARO's own writers build it in the edge function (no sandbox, no GPU), work out every
-- formula, measure the text on every slide, check the file opens, and give the model one turn to fix any formula that
-- errors or slide that overflows. Cost: one or two model calls, like a written document, so no credits.
-- Preview until a live run has passed.

insert into public.aro_engines (id, studio, label, status, credits_per_job, max_attempts, deadline_seconds, description) values
  ('sheet.xlsx', 'research', 'Excel workbook', 'preview', 0, 3, 900,
   'Builds an Excel workbook from your brief: tables with formats, frozen headers and filters, and live formulas. Every formula is worked out and checked before the file is saved, and the values show even in viewers that do not recalculate.'),
  ('slides.pptx', 'research', 'Slide deck', 'preview', 0, 3, 900,
   'Builds a PowerPoint deck from your brief: title, section, bullet, two-column and table slides in a light or dark look, with speaker notes. The text on every slide is measured so it fits, and the file is checked before it is saved.')
on conflict (id) do update set
  label = excluded.label, studio = excluded.studio, max_attempts = excluded.max_attempts,
  deadline_seconds = excluded.deadline_seconds, description = excluded.description;
