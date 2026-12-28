# Several jobs at once, with proof

How ARO runs big work in the background, stays free to talk, and shows what it made. Based on the owner's engineering
note "An AI agent that runs several jobs and shows its work".

## What happens to a message

| The message | What ARO does | Where |
|---|---|---|
| A question about running work: "how is my build going?" | Answers from the job board at once, without a model | `_shared/job_desk.ts` |
| A change to a running build: "tell the shop build to use green" | Passes it on in the owner's exact words; the build reads it at its next round (about two minutes at most) and updates its plan first | `aro_job_note_add`, `aro-jobs` action `job_note` |
| "Pause the build" / "continue the build" | Holds it once the current step is saved; goes on from the same place | the same table, kind `pause` |
| New work | A plan or a job as before | `ai-router` orchestrator, Studios |

Only clear sentences count. If two builds could be meant, ARO asks which one. "Stop" is never done from a sentence,
because it ends the job for good. This works in the chat and in **Ask ARO** inside every Studio.

One build works on a repository at a time. While it does, the start button becomes **Add to the running build**.

## Pictures as proof (a rule in code)

`aro-jobs/proof.ts`, `aro-jobs/code_engine.ts`:

- Pictures come only from `check_in_browser`: the build's own branch, opened in a real browser, computer and phone.
- Each picture carries the commit it shows. If a page is changed after its picture and before the push, that picture no longer counts.
- A build that changed visible files can't finish without a picture. It is sent back to look, twice at most. After that it finishes with a plain sentence saying nobody has seen those pages.
- The worker's own faults are found first: measured faults from the browser, and ARO Vision looking at the pictures.
- At the end the newest picture of each page is kept next to the job, six at most.

Images, films, posters, boards, chips, 3D models and research reports already end in the thing itself, which the person sees.

## The brief

Every build has one, shown under "What ARO works by" ("Rules" in the app) and given to the worker: the goal in the owner's
words, what it owns, its limits, and what finished means.

## Money

A build stops and asks when its model use reaches its limit: $1 unless the owner picks $0.50, $3 or $10. The card warns
from 80%. "Go on" gives it the same amount again; "End it here" ends it and keeps what was pushed. The plan's daily
allowance and ARO's own daily limit still apply. The limit counts recorded model use, not the minutes of the browser machine.

## Where a job stands

`plainState` turns the database's states into the words people see, the same in the app, on the website and in the chat, for
the jobs of every Studio: **Working, Needs you, Waiting its turn, Paused, Ready to check, Done**, and the two other endings
**Not finished** and **Stopped**. A build is "Ready to check" until the owner presses **Looks good**. "What should change?"
starts the next build from its branch.

## Safety that was already there

One sealed key per build; only its own repository and its own branch; no merging; approval before risky tools; every action
in the activity log; text found in files or pages is information, not orders. See `ARO_CODE_BACKGROUND.md`.

## Tests

`supabase/functions/tests/several_jobs_test.ts`, `apps/mobile/test/background_tasks_test.dart`.

## Not there yet

- Migration `20270129000000_aro_job_notes.sql` must be applied before notes, pause and "Looks good" work live.
- Only code builds take notes and pauses. The other jobs run for minutes and can be stopped.
- The final pictures are chosen by rule (newest of each page). No second model compares them with the request.
- No message to the phone when a job needs the owner.
- A day's money limit chosen by the owner, and one page that adds up what all jobs used.
- The fixed set of about 20 real requests run again after every change.
