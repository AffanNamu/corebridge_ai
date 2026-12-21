# The report at the end of a task

When ARO Code or Workspace finishes work, ARO explains it in plain words, in the user's language:

1. **What I did**: the result first. For a fix, what was wrong and how it was fixed. For several requests, one line each,
   including any that were not done and why.
2. **What I checked**: what was run and what came out, and what is not tested yet.
3. **What you need to do**: numbered steps only the user can do, with the exact names and where to click. When there is
   nothing, ARO says so.
4. **What I recommend next**: one to three things, offered and not started.

A small change gets two or three sentences that cover the same points. An answer to a question gets no report.
The rule is `FINAL_REPORT_RULE` in `supabase/functions/_shared/final_report.ts`, used by both agents.

## Manual work is never forgotten

A model can forget a step, so ARO also finds them itself (ARO Code only, from the files it commits):

| In the commit | The step for the user |
|---|---|
| A key or setting read for the first time (`process.env.X`, `Deno.env.get('X')`, `os.getenv('X')`, `String.fromEnvironment('X')`…) | Set `X`, and where |
| `secrets.X` in a GitHub workflow | Add the secret on GitHub |
| A new database migration | Run it on the live database |
| A changed Supabase function | Deploy it |
| Changed Firestore, Storage or Realtime Database rules | Publish them |
| A placeholder such as `YOUR_API_KEY` or `REPLACE_ME` | Put in the real value |

1. After `commit_and_push`, the list is part of the tool's result, with a line about the branch or pull request that is not
   merged yet. ARO leaves out what it already did itself in the task (a migration it applied after approval).
2. The list is kept in the task's state (`manual`), also through an approval or an automatic round.
3. At the end, every step whose name the report doesn't mention is added after it under "What you still need to do". Then
   the list is cleared. In a background build the added steps follow ARO's summary in the job report.

Settings the platform provides itself (`NODE_ENV`, `PORT`, `SUPABASE_URL` inside a Supabase function…) are left out, and so are
settings the changed files already used, tests and docs. Values are never read or shown, only names. Runs that answer in a
GitHub comment keep their short summary.

**Limits.** A setting used elsewhere in the project but not in the changed files can be listed although it is already set.
A step ARO did itself but doesn't name in its report can be listed too. Migrations and functions are matched by name, so a
report that only says "I updated the database" doesn't count as mentioning the migration.

Tests: `supabase/functions/tests/final_report_test.ts`, `final_report_agent_test.ts`,
`code_background_test.ts`.
