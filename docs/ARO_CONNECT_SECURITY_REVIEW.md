# ARO Connect: brief for an external security review

ARO is an AI assistant that can use the user's own services: tool servers (MCP), web APIs described by OpenAPI or
GraphQL, custom connectors, and a few official integrations (RunPod, AWS, code hosts). This document is for the
person or firm reviewing that part before dynamic connectors are opened to every user. The design is in
`docs/ARO_CONNECT.md`. Section numbers below refer to it.

## What we want from the review

1. Can one user reach another user's connections, keys, tokens or data?
2. Can a connector, a tool description or a tool result make ARO act without the user's approval, or act on a
   different service than the one approved?
3. Can ARO's cloud be made to reach private addresses, cloud metadata or ARO's own infrastructure?
4. Can an OAuth sign-in be redirected, mixed up or replayed?
5. Can keys or tokens leak: to the model, to the app, into logs, or to a host other than the one they were made for?
6. Can a paid action run without its price being shown, or past the user's daily limit?
7. Are the unusual-activity pauses and the catalogue review sound, or easy to get around?

Findings we can act on are worth more than a score. For each finding: what an attacker needs, the steps, what they
get, and a suggested fix.

## System in one page

- **Clients:** a Flutter app and a Next.js website. Both sign in with Firebase Auth and send the Firebase ID token to
  Supabase Edge Functions (Deno). Clients never hold connector keys or tokens.
- **Functions in scope:**
  - `aro-connect`: adding, signing in to, reviewing, listing and removing connections; the catalogue; spending limit
    and activity pauses; the OAuth callback; the catalogue review (scheduler only).
  - `aro-studio`, `ai-router`, `aro-agent`, `aro-jobs`: they use connections while ARO works (Workspace, Chat,
    Research, Code, background jobs). All of them load tools through `loadMcp` (`_shared/connect/mcp_store.ts`).
  - `aro-mcp`: an older probe-only endpoint kept for old app versions.
  - `aro-bridge`: relays calls to services on the user's own computer through the ARO Bridge program.
- **Storage:** Postgres (Supabase). Connection secrets are sealed with AES-GCM under `ARO_SECRETS_KEY`, with the
  connection id bound in as associated data (`_shared/secret_box.ts`), and each row also carries its owner's user id. All connect tables are service-role only
  with row-level security on; every query filters on the verified user id.
- **Trust in a tool:** ARO assigns each operation a class (read, write, admin, destructive, financial) from its own
  rules; what a server says about itself can only make a class stricter (section 5). Operations are pinned by a hash
  of their definition; a changed operation switches off until the user reviews it.
- **Approvals:** write and stronger classes ask the user (rules in section 5.2). After the model has read content from
  a dynamic connector in a turn, the next non-read call always asks. Financial calls show a price and check a daily
  limit in the database before they run (`aro_spend_reserve`).
- **Network:** every connector request goes through `guardedFetch` (`_shared/connect/net.ts`): HTTPS only, allowed
  ports, every resolved address checked against private, loopback, link-local, CGNAT, multicast, reserved and metadata
  ranges, no redirects, size and time limits. The connection is pinned to the checked address and TLS is started with
  the original name (`_shared/connect/egress.ts`).
- **Limits:** 10 dynamic connections per user, 64 enabled operations per connection, 40 tools offered to the model at
  once. Unusual bursts pause a class of action (`_shared/connect/activity.ts`, table in the Phase G section).
- **Catalogue:** about twenty tool servers with known-good addresses (`_shared/connect/catalog.ts`). A daily job
  compares each one's sign-in server with the first one seen and holds entries that change
  (`_shared/connect/catalog_review.ts`).
- **Switch:** `ARO_CONNECT_DYNAMIC` (`all`, `curated`, `off`) and `ARO_CONNECT_TESTERS` decide who may add and use
  dynamic connectors (`_shared/connect/dynamic.ts`).

## Trust boundaries

| Boundary | What crosses it | Where it is enforced |
|---|---|---|
| Browser or app → functions | Firebase ID token, requests | `_shared/firebase-auth.ts`; each handler verifies before any user data is read |
| Functions → Postgres | User id, sealed secrets | Service-role key on the server only; RLS on; user id in every RPC |
| Functions → a connector | Requests with the user's key or token | `guardedFetch` and `pinnedFetch`; keys added at the last step, only for the connection's own host |
| Connector → model | Tool lists, descriptions, results | Cleaned and flagged (`_shared/connect/firewall.ts`), framed as outside data, size-capped, secrets redacted |
| Model → connector | Tool calls | Argument validation against the pinned schema, class approvals, activity pauses, spending limit |
| Sign-in server → ARO | OAuth code, `iss`, tokens | PKCE S256, single-use sealed `state` bound to the user, `iss` check, exact redirect, resource indicator |
| Scheduler → `aro-connect` | Catalogue review trigger | `x-aro-tick-token` checked in the database (`aro_jobs_tick_ok`) |
| ARO Bridge → services on the user's computer | Calls the user allowed | Keys stay on the computer; the bridge only serves services the user added there |

## Where to look first

These are the places we think are most likely to hide a problem.

- `_shared/connect/egress.ts`: the hand-written HTTP/1.1 client (chunked decoding, content length, read-to-close,
  1xx handling, gzip and deflate, aborts). Malformed or hostile answers from a server are in scope.
- `_shared/connect/net.ts`: the address checks, IPv6 forms (IPv4-mapped, NAT64, 6to4), and the redirect refusal.
- `_shared/connect/oauth.ts` and `mcp_oauth.ts`: discovery (RFC 9728 and RFC 8414), the resource check, client
  registration, refresh with rotation, and where tokens are sent.
- `_shared/connect/openapi.ts`, `graphql.ts`, `api_client.ts`: how a description becomes operations, how arguments
  become a request (path and query encoding, header injection), and how classes are assigned.
- `_shared/connect/firewall.ts`: cleaning of descriptions and results, and the "outside data" framing.
- `_shared/mcp.ts` (`McpRegistry.call`): the order of checks before a call is sent.
- `_shared/connect/spend.ts` and the `aro_spend_*` functions: price quoting, reservation under a lock, release on
  failure.
- `aro-connect/handler.ts`: every action, and the unauthenticated routes (`providers`, the OAuth callback, the client
  metadata document, `egress/check`, `catalog_review`).

## What we already know

- A connector that the user trusts can still lie in its results. ARO frames results as data and asks before acting
  on them, but a careful user can still be persuaded by a convincing result. This is a product risk we accept.
- Read calls don't ask. A server the user connected can see which reads ARO makes, and read results can be large
  (capped at 8,000 characters per call).
- Self-managed GitLab and custom connectors can use non-default ports. Private addresses are still refused.
- The activity limits are per user, not per connection, and the user can resume at once. They slow down a runaway or
  hijacked agent and make it visible; they don't stop a user who resumes on purpose.
- The catalogue review notices a changed sign-in server, not a changed tool list. Tool changes are caught per user by
  pinning.
- GitHub, GitLab, Supabase and Firebase use older code paths with their own approvals; they are in scope but are not
  behind the shared connector adapter.

## Out of scope

- Denial of service by volume against Supabase, Firebase or the model providers.
- Social engineering of ARO staff.
- The model's own answers outside tool use (covered by a separate review).
- Third-party services themselves (a vulnerability in a vendor's MCP server is theirs to fix, but tell us if ARO makes
  it worse).

## How to test

- Use a separate ARO account per tester, and your own accounts on any service you connect. Don't test against other
  users' data.
- Ask us for a tester account on `ARO_CONNECT_TESTERS` if the switch is set to `curated` or `off` when you start.
- For network tests, run your own MCP server or API on a public address you control. Point a hostname you control at
  it for DNS tests.
- Paid actions: use RunPod or AWS accounts with a small balance and a daily limit set in ARO.
- The automated tests run offline: `cd supabase/functions && deno test -A tests/`. The connector tests are
  `tests/connect_*`, `tests/mcp*`, `tests/egress_test.ts` and `tests/integrations_test.ts`.
- Report findings privately to the ARO team, not in public issues.

## After the review

We will fix what is found, add a test for each finding where we can, and update `docs/ARO_CONNECT.md`. Then we decide
whether to set `ARO_CONNECT_DYNAMIC` to `all` for everyone.
