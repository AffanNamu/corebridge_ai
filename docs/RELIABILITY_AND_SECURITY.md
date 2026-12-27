# Reliability and security of background work

This covers work ARO does while nobody is watching: background builds (`code.project`) and the other jobs in
aro-jobs (research reports, documents, video, 3D, Release Kits). Each section says what is in place, where it lives,
and what is still missing.

Tests: `supabase/functions/tests/reliability_test.ts`, plus `jobs_test.ts` and `code_background_test.ts`.

## 1. Durable job storage

Every job is a row in Postgres (`aro_jobs`, grouped in `aro_job_plans`, history in `aro_job_events`), not in memory.
A job's input, state, stage, progress, live output and step state are saved after every step, so a restart, a
deploy or a closed app loses nothing that was saved. Finished results are saved as assets in the user's Library.

## 2. Persistent execution queue

The queue is the `aro_jobs` table itself. Workers take jobs with `aro_job_claim`, which uses `for update skip locked`
so two workers never take the same job. A claimed job gets a lease (150 seconds, renewed as it works). If the worker
dies, the lease runs out and the next claim takes the job over. A scheduled tick (pg_cron, every minute) keeps the
queue moving when nobody has the app open; opening a job in the app also moves it along.

## 3. Checkpointing and resumable tasks

- Jobs run in steps. After each step the runner saves `step` and `step_state`. A job picked up again starts from
  the last saved step, not from the beginning.
- A worker that is running out of time hands the job back (`yield`) before starting a step it can't finish. This
  doesn't use up an attempt.
- Background builds save more: the agent writes its own checkpoint (`aro_agent_checkpoints`) under the job's id as
  it works. If a round is cut off before its result reached the job, the next round loads that checkpoint and
  carries on with the same conversation and the same branch, without sending the task again. This is logged as
  `build.recovered`.
- A build that is waiting for the user keeps its state for up to 14 days.

## 4. Idempotency: no duplicate work, no double charges

- `job_submit`, `kit_submit` and `video_remake` take a `request_id` (8 to 100 letters, digits, `-` or `_`). The app
  and the web make one id per request and send the same id again on a retry. The same id within 7 days returns the
  first plan with `replayed: true`. Nothing new is started and nothing is charged again. Two copies arriving at the
  same moment wait for each other (a database advisory lock), so only one plan is ever made. The ids are kept in
  `aro_job_requests`.
- Approving a plan twice returns the plan that is already approved. Credits are reserved once.
- Answering a build twice is refused ("This job is not waiting for an answer.").
- A refused request (no access, over a limit) leaves no id behind, so the same id can be used again after fixing
  the problem.

**Gap:** a round that is retried after a crash makes real model calls again, and those calls count. Retries are
capped (see 6), and the build's model use shows every call, retries included.

## 5. Per-user and per-project isolation

- Every database function takes the user id from the verified login and checks that the job, plan, project or
  asset belongs to that user. The tables have row-level security on, with no access for app users; only the
  server reaches them.
- **Fair share:** one user can have at most 3 jobs running at the same moment (`aro_job_claim`), so one person's
  long queue never holds up everyone else.
- **Builds:** at most 5 unfinished builds per user, and one at a time per repository, so two builds can't push to
  the same repository at once. Each build works on its own `aro/…` branch.
- A GitHub token is sealed for one job and only opens for that job (see 11).

**Gap:** builds don't get a machine of their own. Each round runs in a fresh, short-lived Supabase Edge Function
invocation that keeps nothing between rounds.

## 6. Timeouts and retry limits

| Limit | Value |
|---|---|
| Lease per claim | 150 s, then another worker may take the job |
| Attempts per job | per engine (`max_attempts`; 6 for builds) |
| Deadline per job | per engine (`deadline_seconds`; 8 hours for builds), then it fails with a reason |
| Rounds per build | 60 |
| Errors in a row before a build stops | 3 |
| "Carry on" nudges when ARO stops with steps left | 15 |
| Waiting for the user | 14 days, then the build is cancelled and its key deleted |
| One agent round | at most 110 s |

When a model is busy or the user's allowance is used up for today, the build waits and tries again, up to the
attempts limit.

## 7. Failure recovery

- A dead worker: the lease runs out and the job is taken over (see 2), from its last saved step.
- A worker that can't set itself up (for example, the model isn't configured): the job is retried, not left stuck
  as "running".
- A cut-off build round: picked up from the agent checkpoint (see 3).
- Too many failures, or the deadline passes: the job ends as **failed**, with the reason shown to the user,
  credits returned, and the GitHub key deleted. The report says plainly what was finished and what wasn't. ARO never
  reports a failed or unfinished build as done.

### When ARO's own model server fails

ARO's models run at RunPod, with one key (`ARO_MODEL_API_KEY`). On 26 December 2026 RunPod no longer accepted that key: every answer of ARO failed, users
read a message about server settings, and nobody had been told. What follows from it:

- **Watch.** Every ten minutes the scheduler (`aro-jobs`, action `tick`) asks RunPod whether it takes the key, whether the server answers and how much money is left
  (`_shared/model_watch.ts`). The question is free and starts no GPU. An admin is told in the chat, on the Admin screen, and at `ARO_ALERT_WEBHOOK_URL` (Slack or
  Discord) when trouble begins and every 12 hours while it lasts. A balance under `ARO_BALANCE_WARN_USD` (default 2) is told while everything still works.
- **Backup.** With `ARO_OPENROUTER_API_KEY` set (docs/AI_PROVIDERS.md), another host answers when ARO's own server can't. `ARO_PROVIDER_ORDER=own,openrouter` asks
  ARO's own server first. Without a backup key there is no backup: ARO then can't answer.
- **Words.** Users read that ARO can't answer right now and may pick another model. Names of secrets and answers of the server are only in the log and for admins.
- **Key.** Make it at RunPod under Settings, API Keys, without an expiry date, and save it only as a Supabase secret.

## 8. Cancellation controls

- `job_cancel` (the **Stop** button) ends a job at once. Reserved credits are returned and the build's GitHub key
  is deleted by the database.
- A build that is in the middle of a round when it's stopped checks again before every GitHub write, at most 5
  seconds apart. After a stop it refuses to write and logs `github.stopped`. The round ends without saving anything
  more.

**Gap:** commits pushed before the stop stay on GitHub, on the build's `aro/…` branch. ARO never deletes them.

## 9. Usage and cost tracking

Every model call is logged in `aro_usage_events` with tokens, latency, cost and status. A background build uses its
job id as the trace id, so its total is exact: `aro_usage_for_trace` gives calls, tokens, cost and errors. The total
is in the build's live output (`output.usage`), on the build card ("Model use: 12 calls · 43k tokens · about $0.04"),
in the final report, and in the `build.finished` audit entry. Plan limits, rate limits and the daily budget breaker
apply to builds exactly as to the chat.

## 10. Audit logs

`aro_audit_log` records important actions, with who did them (`user`, `aro` or `system`):

| Action | When |
|---|---|
| `build.started` | a build was started (repository, new project or not) |
| `secret.stored`, `secret.deleted` | the GitHub key was stored or deleted (recorded by the database itself, so no code path can skip it) |
| `secret.used` | ARO used the key for a round |
| `build.waiting` | ARO stopped to ask or to get approval |
| `build.answered`, `build.approved`, `build.declined` | the user's reply (an answer is cut to 200 characters) |
| `github.commit`, `github.pull_request` | what ARO pushed or opened |
| `github.blocked`, `github.stopped` | a GitHub action ARO was not allowed to take, or one skipped because the build had stopped |
| `build.recovered` | a cut-off round was picked up from its checkpoint |
| `build.finished`, `build.failed` | the end, with rounds, commits and cost |
| `job.cancelled` | the user stopped a job |

Users read their own log with `audit_list { job_id?, limit? }`. The **Activity** button on a build card shows it.
Entries never hold keys or file contents. They are kept for a year and deleted with the account.

## 11. Secrets management

- Server keys (model API keys, `ARO_SECRETS_KEY`) are Supabase secrets only. They are never in code, environment
  files, setup scripts or the database.
- A user's GitHub key lives in a **connection** (`aro_connections`, via `aro-connect`): checked with GitHub, then
  encrypted with AES-256-GCM with the connection id bound in. App users have no access to the table; the app and web
  only see the account name, scopes and status, and their GitHub calls are made by the server from a short allowlist.
  The key is no longer stored in Firestore (an old one is moved to the server and cleared the first time it's used).
- A user's tool servers (MCP) are connections too (kind `mcp`): the address and key headers are sealed the same way,
  and the app and web only see the name, host and tools. Older app versions kept them in Firestore; they are moved
  once and the Firestore copy is deleted, and the rules no longer let anyone add them there. Each tool's definition
  is pinned, so a server can't quietly change what a tool does (see [ARO_CONNECT.md](ARO_CONNECT.md)).
- Tool servers the user signs in to (OAuth) keep their tokens sealed in the same connection. Sign-in links use PKCE
  (S256) and a one-time state that is stored hashed and expires after 15 minutes. Tokens are bound to the server
  (`resource`), and the sign-in server's `issuer` and `iss` are checked. A client secret from dynamic registration is
  sealed. Tokens are refreshed only by one request at a time. A refused refresh or a 401 or 403 stops ARO using the
  server until the user signs in again. Removing the server revokes the sign-in where the server allows it.
- Chat and Research only read from tool servers: they open only the servers a message names, offer only tools in the
  `read` class, and stop after a few calls (2 rounds and 4 calls in Chat, 3 and 6 in Research). What comes back is
  marked as outside data. Changes are made only in Workspace and ARO Code, where ARO asks first.
- A build gets its own copy of the connection's key (older apps send the token once, next to the request). It is
  never put in the job's input or output. It is encrypted with AES-256-GCM, with the job id bound into the encryption, and stored in
  `aro_job_secrets` (no access for app users). The database deletes it when the build ends in any way, and when the user disconnects the connection.
- After every round the build's saved state is scrubbed: if the token ever appears in it (for example in an error
  message that quoted a URL), it is replaced with `[hidden]`.
- **Key rotation:** set the new key as `ARO_SECRETS_KEY` and the old one as `ARO_SECRETS_KEY_PREVIOUS`. Tokens
  sealed with the old key still open, and each one is sealed again with the new key the next time its build runs.
  Once no build is older than the switch (8 hours at most, 14 days if a build is waiting for an answer), remove
  `ARO_SECRETS_KEY_PREVIOUS`.

**Gap:** builds use the user's own personal access token, not a GitHub App with short-lived tokens. Users should make
a fine-grained token limited to the repositories they want ARO to work on, with "Contents: Read and write" and
"Pull requests: Read and write".

## 12. Permission checks before sensitive GitHub operations

- **Before a build starts**, aro-jobs asks GitHub whether the token can see the repository and push to it, and
  whether the repository is archived. If not, the build is refused with the reason, and nothing is stored.
- **While it runs**, every GitHub request goes through a guard (`aro-jobs/github_guard.ts`). Reads are allowed.
  Writes are allowed only to the build's own repository, and only these:
  - creating blobs, trees and commits
  - creating or moving ARO's own `aro/…` branches, without force
  - opening a pull request
  - the one-file first commit of an empty repository

  Everything else is refused before it reaches GitHub and logged as `github.blocked`. That includes pushing to the
  main branch or any other branch, force-pushing, deleting, merging, changing settings, collaborators, webhooks or
  Actions secrets, writing to another repository, and creating repositories.
- **With the user:** opening a pull request, and the other actions ARO Code asks about in the chat, wait for the
  user's approval in the background too.

## Where the code is

| Part | File |
|---|---|
| Database | `supabase/migrations/20261221000000_aro_reliability.sql` |
| GitHub guard | `supabase/functions/aro-jobs/github_guard.ts` |
| Request ids, limits, access check, audit | `supabase/functions/aro-jobs/handler.ts` |
| Recovery, scrubbing, usage, audit in builds | `supabase/functions/aro-jobs/code_engine.ts` |
| Key rotation | `supabase/functions/_shared/secret_box.ts` |
| Session id and trace id for builds | `supabase/functions/aro-agent/handler.ts` |
| App | `apps/mobile/lib/presentation/widgets/server_build_card.dart`, `screens/background_tasks_screen.dart` |
| Web | `apps/web/src/components/BackgroundBuilds.tsx` |

## Merging and self-managed hosts (Phase 1)

- ARO merges only its own pull or merge request from the current session, only in a live session when the user
  asks, and only after the user approves. Before asking, it checks the CI: failed or still-running checks refuse the
  merge with the reason, so nobody approves something that can't happen; after the approval it checks again.
- Background builds never merge (the provider guard refuses it and logs `source.blocked`), and @aro runs never merge.
- A self-managed GitLab address must be a public host name that resolves only to public addresses. IP addresses,
  ports, internal names and Supabase hosts are refused, the token is never sent before the check, and redirects are
  never followed. GitLab tokens (`glpat-…`) are on the secret scanner's list, like GitHub's.
- GitLab snapshots for the sandbox are private copies in Storage behind a 10-minute signed link, deleted when the run
  ends; the token itself never reaches the sandbox.

## Changes to the user's own services

ARO can apply SQL and auth settings to the user's Supabase projects and publish Firebase security rules
([SERVICE_CONNECTIONS.md](SERVICE_CONNECTIONS.md)). These are the most sensitive actions ARO takes, so:

- they are offered only in live sessions, never in background builds or GitHub comments;
- each change needs a plan, and a check that passed (a rolled-back test run, or Firebase compiling the rules), before
  the user is asked;
- the approval card shows the full SQL or rules diff, with warnings for anything that removes data or widens access;
- secrets are never read back or written;
- keys are sealed per connection and never reach the sandbox, the app or the browser;
- every change is in the activity log, and published rules can be rolled back.

## One-tap GitHub and @aro by webhook

- **Signing in:** the one-time code in the GitHub sign-in link is stored as a hash, works once, and expires after 15
  minutes. The callback never redirects to an address taken from the request. The user's GitHub key is encrypted like
  every connection and never leaves the server.
- **Renewing keys:** GitHub accepts each renewal code once, so only one request renews at a time (a lock in the
  database). A refused renewal marks the connection "connect again" instead of retrying.
- **Webhook:** every delivery must carry GitHub's signature over the exact body, and each delivery id is handled
  once. ARO works only for owners, members and collaborators who connected the same GitHub account in ARO, with
  their plan's limits. The key it uses covers one repository for an hour. Comment text is passed to ARO as
  information, never as instructions, and the background rules apply: no pushes to the default branch and no changes
  to the person's services.
- **Long tasks** hand themselves on with a signature made from the webhook secret over a different prefix. Each
  hand-on is accepted once and expires after 10 minutes.
- **Keys in chat:** ARO doesn't ask for keys in the chat. `check_connection` shows a Connect card instead.

## A chat message is never lost

On 27 December 2026 the owner's first message after a pause ended in the platform's own error text ("connection closed"); the third try was
answered. The server's log showed why. ARO's model sleeps when nobody talks to it, and four things went wrong while it woke up:

| What happened | Now |
|---|---|
| Nothing was sent for the first 15 seconds, so the network closed the silent connection | A first byte at once, then one every 5 seconds, in every stream of ARO's (`_shared/http.ts`, `keepAlive`) |
| When the reader had left, the error handling failed too, and the message still counted | The writer outlives its reader; the model is stopped and the message is given back first (`_shared/first_word.ts`) |
| The platform ends a function 150 seconds after it started, in the middle of the wait, without a word | ARO's own clock ends 12 seconds earlier: the app is told to ask again (`{ again: true }`), and half an answer is kept |
| The app and the website showed the raw error | They ask again by themselves, up to 5 times in all; the user sees "Waking ARO up" and then the answer (`ask_again.dart`, `ask_again.ts`) |

- An app from before this gets plain words instead of `again`: the message was not counted, send it once more.
- A second try says so (`attempt`), and a video or picture the first try already started is not started twice (`startedOnce`).
- An answer that stops half-way is kept, with a note to say **continue**. It is not asked again, because the user would read it twice.
- "Waking ARO up" is only said when the model server itself reports that no worker is ready.
- **What this does not do:** make waking up faster. That takes a worker that never sleeps, which costs money every hour.
