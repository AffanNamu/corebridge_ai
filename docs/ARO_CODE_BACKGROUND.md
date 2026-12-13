# ARO Code: build in the background

ARO Code can work on a repository on ARO's servers, so a long build keeps going after the app or the web page is
closed. Open it from **ARO Code → pick a repository → Build it in the background** (app), the **Build in the
background** panel under a repository's empty chat (web), or **Background tasks → ARO's servers** (app).

## What happens

1. The user describes the work (or switches on **New project**: ARO writes README.md and PLAN.md first).
2. aro-jobs starts a `code.project` job. Each step of the job runs one ARO Code round (up to about two minutes):
   the same agent as the chat, with the same tools, review before every commit, and pushes to its own `aro/…`
   branch. It never pushes to the main branch in the background.
3. After each round the job saves the agent's state and shows the plan (with ticks), the commits and the branch.
4. When ARO asks a question or wants approval for a risky action, the job **waits for you**. Nothing is approved on
   the user's behalf. The card shows the question with answer buttons, or Approve and Decline. The answer goes back
   to ARO and the build carries on.
5. When ARO says it is done but its plan still has steps left, it is told to carry on with the plan (up to 15 times).
6. At the end the job saves a report to the Library: repository, branch, pull request, the plan with what was done,
   the commits, ARO's summary and any problems. It says plainly when the build did not finish.

The scheduler (every minute) and anyone watching the build move it along. A round that fails is tried again from
the saved state; three failed rounds in a row stop the build with the reason. A build stops after 60 rounds. A build
left waiting for an answer for 14 days is cancelled.

## The key (GitHub or GitLab)

Background builds work on GitHub and on GitLab (gitlab.com or self-managed). The code host comes from the user's
connection, never from the request. On GitLab the access check goes through the provider layer (Developer role,
not archived, a token with the api scope). A background build never merges: it opens a pull or merge request and
leaves the merge to the user.


A background build needs the user's GitHub token while they are away. It is handled like this:

- The app sends the id of the user's GitHub connection (`connection_id` in `job_submit`); the key itself is kept on
  the server (docs/DEVELOPER_PLATFORM_INTEGRATIONS.md, Phase 0). aro-jobs opens the connection and makes the build its
  own copy. Older apps send the token once instead (`github_token`). Neither is ever inside the job's input or
  output, which are kept and shown.
- aro-jobs encrypts it with AES-256-GCM (`_shared/secret_box.ts`). The key is the Supabase secret
  `ARO_SECRETS_KEY` (32 random bytes, base64), which only the server can read. The job's id is bound into the
  encryption, so a sealed token only opens for the build it was made for.
- The sealed value is stored in `aro_job_secrets`, a table with row-level security on and no access for app users.
- It is deleted by the database as soon as the build is done, failed or stopped, when the user disconnects GitHub,
  and when the account is deleted.

How builds stay reliable and safe (retries, recovery, repeat-safe requests, limits, the GitHub guard, the audit log,
key rotation): docs/RELIABILITY_AND_SECURITY.md.

Without `ARO_SECRETS_KEY` the server refuses background builds ("Background builds aren't set up on the server
yet.") instead of storing anything.

## Cost

Each round is one ARO Code request against the user's plan, exactly like the chat (rate limits, daily budget and
token allowance apply). A busy or exhausted plan pauses the build and it tries again; when the attempts run out it
fails and says why. Commits already pushed stay on GitHub.

## Where the code is

| Part | File |
|---|---|
| Engine | `supabase/functions/aro-jobs/code_engine.ts` |
| Token sealing, `job_reply`, waiting jobs in the tick | `supabase/functions/aro-jobs/handler.ts` |
| Waiting step result, live output | `supabase/functions/aro-jobs/runner.ts`, `engines.ts` |
| Encryption | `supabase/functions/_shared/secret_box.ts` |
| Database | `supabase/migrations/20261220000000_aro_code_background.sql` |
| App | `apps/mobile/lib/presentation/screens/background_tasks_screen.dart`, `widgets/server_build_card.dart` |
| Web | `apps/web/src/components/BackgroundBuilds.tsx` |
| Tests | `supabase/functions/tests/code_background_test.ts`, `apps/mobile/test/background_tasks_test.dart` |

## Job API

- `job_submit { engine: "code.project", input: { repo: {owner, name}, message, new_project?, base_branch? }, connection_id, request_id? }`
  (`github_token` instead of `connection_id` from older apps)
  (the same `request_id` again returns the first build with `replayed: true`)
- `audit_list { job_id?, limit? }` for the build's activity log.
- `job_reply { id, reply: { choice } }` for a question, `{ approve: true | false }` for an approval.
- `job_list { engine: "code.project" }`, `job_get { id }`, `job_cancel { id }`.

A waiting build has the state `waiting_for_user_approval` and `output.waiting = { kind: "question" | "confirm", id,
text, options?, recommended?, details? }`.
