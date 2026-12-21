# Free access (admin and testers)

**Who it's for:** the admin and the people the admin picks for testing. They use everything without credits
or plan limits: images, video, 3D, clips, ARO Code and every model.

**Not covered here:** pricing for everyone else. Plans, credit packs and revenue are separate work, and today's
plans and credits still apply to everyone not on this list.

## Using it

Open **Admin → Free access** in the app, type the email the person signs in with, and tap **Add**.

- **Note (optional):** for example "QA team".
- **How long:** 7, 30 or 90 days, or no end date.

Their access starts the first time they use ARO signed in with that email. Until then the list shows
"Not signed in yet". **Remove** puts them back on their normal plan; their next request pays as usual (within
a minute).

**Admins** (the `ADMIN_UIDS` server secret) are added to the list by themselves on their first request. They
can't be removed from the app.

## How it works

**Server: `_shared/free_access.ts` (`hasFreeAccess`).** It runs wherever ARO checks limits: ai-router,
aro-agent, aro-studio, aro-jobs, aro-assets and aro-voice.

- For a free-access user, `gate()` skips the plan limits, as it does for admins.
- Answers are kept for 60 seconds per server instance.

**Database: `aro_free_access`** (migration `20270116000000_aro_free_access.sql`).

- `aro_job_plan_approve` sets a free-access user's jobs to 0 credits before reserving. This covers images from
  chat, Image Studio, video, 3D and everything else that runs as a job.
- `aro_free_access_claim` links a listed email to the signed-in account.

**Safety:**

- Only a **verified** email links an account: Google and Apple sign-ins, or an email sign-in the user verified.
  Someone who registers with a tester's address but never verifies it gets nothing.
- Every add and remove is written to `aro_admin_audit`.

**Admin API (aro-admin):**

| Action | Input | Returns |
|---|---|---|
| `freeAccessList` | none | `{ people }` |
| `freeAccessSet` | `{ email, on?, note?, days? }` | `{ people }` |
