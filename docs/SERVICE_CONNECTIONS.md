# Service connections: ARO applies changes to your own Supabase and Firebase

ARO Code used to stop at the repository. It could write `firestore.rules` or a SQL migration, but you had to apply it
yourself. With a service connection, ARO can also **apply** these changes to your live project, and only after you
approve each one.

| Service | What ARO can do | Credential you give |
|---|---|---|
| **Supabase** | Read the database (read-only SQL); change it with SQL (tables, columns, indexes, RLS policies, functions, triggers, data); read and change auth settings (site URL, redirect URLs, sign-up and provider switches, token lifetimes) | A personal access token (`sbp_…`) from Account → Access tokens |
| **Firebase** | Read the live Firestore and Storage security rules; publish new rules; roll back to an earlier ruleset | A service account key (JSON) for one project |

## How a change happens

1. **ARO reads first.** It uses `supabase_query` (read-only endpoint) or `firebase_rules` to see the current schema,
   policies or live rules.
2. **A plan.** As with code changes, ARO has to set a plan before it changes anything.
3. **A check before you are asked.** A change that would fail never reaches you.
   - SQL runs inside `BEGIN … ROLLBACK`, with a 10 s lock timeout and a 120 s statement timeout. If that test run
     fails, ARO gets the Postgres error and fixes the SQL.
   - Rules are compiled by Firebase (`projects.test`). Errors go back to ARO and nothing is published.
   - Auth settings are compared with the live ones. Unknown names, secrets and "nothing would change" are refused.
4. **You approve the exact change.** The approval card shows:
   - for SQL: the whole SQL, the number of statements, and a warning for anything that removes data or widens access
     (`DROP`, `TRUNCATE`, `DELETE`/`UPDATE` without `WHERE`, dropped columns, turning off row level security,
     grants to `anon`/`PUBLIC`, `USING (true)` policies, role changes);
   - for rules: a diff against what is live, and that the live ruleset is kept for rollback;
   - for settings: each `old → new` value.
5. **It runs as one unit.** SQL is applied in one transaction (all or nothing). SQL that can't run in a transaction
   (`CREATE INDEX CONCURRENTLY`, its own `BEGIN/COMMIT`) can't be tried first, and the card says so. Rules are
   published as a new ruleset, and the release is pointed at it.
6. **It is recorded.** Your activity log gets `service.sql_applied`, `service.settings_changed`,
   `service.rules_released` or `service.rules_rolled_back`, with the project, a summary and (for rules) both ruleset
   ids.
7. **The repository stays in step.** ARO is told to add the same SQL as a migration file (`supabase/migrations/…`)
   and to update `firestore.rules`, so the code matches what is live.

## What ARO never does

- **Never in background builds or from @aro comments.** The tools aren't offered there, and `ciDecision` refuses
  them. Changes to live services only happen in a session you are watching, with your yes.
- **Never sets or shows secrets.** Auth settings whose names look like secrets (`*secret*`, `*pass*`, `*token*`,
  `*_key`, …) are left out when read and refused when written. Set those in the Supabase dashboard.
- **Never sees your key in the sandbox or the browser.** Keys are checked when you connect, sealed (AES-GCM, bound to
  the connection id) in `aro_connections`, and opened only inside the server function for your own requests. From a
  Firebase key file, only `project_id`, `client_email`, `private_key` and `private_key_id` are kept. The file's
  `token_uri` is ignored, and ARO always signs in at `oauth2.googleapis.com`.

## Connecting (what you do)

**Supabase**
1. Go to supabase.com → avatar → **Account → Access tokens** → **Generate new token**. Name it `ARO`.
2. In ARO: **Settings → Connections → Your services → Connect Supabase** (app), or **Services** next to the
   repository picker (web). Paste the token.
3. The token covers every project your account can open. Revoke it on the same Supabase page at any time.

**Firebase**
1. Firebase console → your project → ⚙ **Project settings → Service accounts → Generate new private key**.
2. Open the downloaded file, copy all of it, and paste it into **Connect Firebase**.
3. For less access, make your own service account in Google Cloud → IAM with only the **Firebase Rules Admin** role
   (`roles/firebaserules.admin`), and use its key instead. One key is one project. To work on more projects, connect
   each one.
4. To revoke access, delete the key in Google Cloud → IAM → Service accounts → Keys.

Then, in a code chat on a repository, ask for what you want, for example: "add a `todos` table with RLS so users
only see their own rows", or "lock down Firestore so only signed-in users can read posts".

## Limits

- Only in ARO Code sessions with a repository (the coding agent), not in the no-repository Workspace yet.
- Supabase settings are limited to auth for now. Storage buckets, edge function deploys and secrets aren't covered.
- Firebase covers security rules only. Indexes, Remote Config and Functions deploys aren't covered.
- The test run is real SQL that is rolled back. It takes the same locks for a moment, and sequence values it uses are
  not returned.
- The SQL warnings read SQL text, not the database. The database decides what the SQL really does, and you always
  see the whole SQL.

## Where the code is

| Part | File |
|---|---|
| SQL review (masking strings, comments and `$$` bodies; risks; transaction check) | `supabase/functions/_shared/integrations/service/sql.ts` |
| Supabase Management API | `…/service/supabase.ts` |
| Firebase (service account JWT, Rules API: test, rulesets, releases) | `…/service/firebase.ts` |
| Agent tools, check before approval, approval card, audit | `…/service/tools.ts` |
| Connect, test, projects | `supabase/functions/aro-connect/handler.ts` |
| Loaded into live sessions only | `supabase/functions/aro-agent/handler.ts` |
| `kind = 'service'` | `supabase/migrations/20261223000000_aro_service_connections.sql` |
| App | `apps/mobile/lib/presentation/widgets/service_connections.dart` |
| Web | `apps/web/src/components/ServiceConnections.tsx` |
| Tests (fake Supabase, fake Google that checks the RS256 signature, fake Rules API) | `supabase/functions/tests/services_test.ts`, `_shared/fake_services.ts` |
