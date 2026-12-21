# Big jobs: "write the whole app and don't stop until you need me"

What ARO Code does so that a request like "I give you a website written in Next.js, write an entire app for it" ends with
the complete code. Code: `supabase/functions/aro-agent/big_jobs.ts`, `helpers.ts`, `stubs.ts`, `activity.ts`. Tests:
`tests/big_jobs_test.ts`, `tests/cost_test.ts`, `apps/mobile/test/repo_agent_auto_rounds_test.dart`.

## Recognising one

`isBigJob` finds requests for a whole app or website and for a conversion ("turn my Next.js site into Flutter"). The run
then gets the whole-app rules: list every page, component, API call and form of the source first, plan in phases, write
every file completely, commit after each phase, choose small things itself, and ask only for what the user must do (an
account, a key, a payment, a missing file). `nonStopSays` finds "don't stop", "until you need me" and similar; those runs
get the non-stop rules, and their plan needs no approval. Pull requests, merges, deletions and sensitive files still ask.

The source may be another repository of the user: `other_repo` lists and reads it, read-only, and only a repository the
user named themselves in the chat.

## Rounds that follow each other

One round of an edge function has a step limit and a time limit. The app and the website send `autoContinue: true`, and a
round that ends early says why:

```json
{ "type": "done", "status": "paused", "reason": "steps", "auto": true }
```

| reason | Goes on by itself |
| --- | --- |
| `steps`, `time` | Yes |
| `tokens` (the plan's allowance per run) | Only for a big job or a non-stop request |
| `loop` (the same call over and over) | No |

With `auto: true` the app sends `{ "continue": true, "state": … }` at once. The user sees one job: the time keeps counting
and the live line says "Carrying on…". It does not go on when the round had no tool call that worked, in GitHub (`@aro`)
runs, or after 40 rounds without a word from the user. A message the user queued is sent first. Stop works in a round and
between two rounds. The Workspace agent (aro-studio) does the same.

Each round counts as one ARO request in the user's plan, as a tap on Continue did. The screen must stay open: when the
phone drops the connection, the job pauses and shows Continue. Background runs ([ARO_CODE_BACKGROUND.md](ARO_CODE_BACKGROUND.md))
don't need the app.

## Not stopping early

- **Open plan steps.** A reply without tool calls while the plan has open steps is sent back with the list of them (at most
  twice in a row, six times per request). A real question or "I need your key" still reaches the user.
- **Unfinished code.** Before a commit, new lines such as `TODO: implement`, "rest of the code here", or a button that does
  nothing are listed and sent back. Lines that were already in the file don't count. After two refusals in a row the commit
  goes through and ARO has to say what is missing.
- **Questions.** In a non-stop run a question is sent back once: ARO chooses and says what it chose. If it asks again, the
  user gets it.
- **Plans** may have up to 24 steps.

## Several tasks at the same time

- Reads that ARO asks for in one reply (files, searches, pages) run at the same time.
- `work_in_parallel` gives 2 to 4 separate pieces of work to helpers. Each has its own instructions, reads anything, and
  writes only the files it was given; two helpers can't have the same file. They can't commit, run commands or ask the
  user. Their files are staged like ARO's own, checked for unfinished code, and committed by ARO after the usual review.
- Helpers use the same model as the run, and their tokens count towards the run and the user's plan.
