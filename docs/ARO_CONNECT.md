# ARO Connect: universal service connectivity

Status: Phase A is built and live (December 2026); see "Phase A: what was built" in section 12. Everything after Phase A is still design.

ARO Connect is how ARO links to outside services for a user. It builds on the integration layer that already runs GitHub, GitLab, Supabase and Firebase (see [DEVELOPER_PLATFORM_INTEGRATIONS.md](DEVELOPER_PLATFORM_INTEGRATIONS.md), [SERVICE_CONNECTIONS.md](SERVICE_CONNECTIONS.md) and [GITHUB_APP.md](GITHUB_APP.md)). It does not replace that layer, and the GitHub connection keeps working unchanged through every phase below.

## 1. What "connect to any service" can honestly mean

ARO can only connect to a service that offers a usable interface. There are six ways a service can be connected, from best to weakest:

| Way in | What ARO needs | What ARO learns automatically | Example |
|---|---|---|---|
| **Official integration** | An adapter we wrote and test | Everything; we wrote the tools | GitHub, GitLab, Supabase, Firebase |
| **Remote MCP server** | The server's URL; sign-in by OAuth or a key | Tool names, input schemas, sometimes output schemas | Cloudflare, Supabase, GitLab, AWS MCP servers |
| **OpenAPI description** | The description file (URL or upload) and a key or OAuth | Operations, parameters, auth methods | Most modern REST APIs |
| **GraphQL endpoint** | The endpoint and a key or OAuth | Queries and mutations, if introspection is on | Many developer platforms |
| **Custom connector** | The user describes base URL, auth and a few calls | Nothing; the user defines it | Internal company APIs |
| **Through the user's computer** | The ARO bridge running on a machine that can reach the service | Whatever tools the bridge exposes | Self-hosted services on a private network |

If none of these exist (no API, no MCP server, no description, nothing reachable), ARO says so plainly and suggests what the user could do instead, such as exporting data or asking the vendor for API access. ARO never claims it connected a service it can't call, and never guesses endpoints from a website.

Two kinds of integration, as you asked:

- **Official integrations**: we built and test them. They have hand-written tools, known permissions, contract tests and fixed risk classes. Today: GitHub, GitLab, Supabase, Firebase. Planned: RunPod, Bitbucket, Cloudflare, AWS (by role).
- **Dynamic integrations**: MCP servers, OpenAPI or GraphQL descriptions, and custom connectors. ARO discovers their operations at connect time, but ARO decides the risk class of each operation (section 5). A dynamic integration never gets more trust because the service describes itself as safe.

## 2. Audit: what we already have

### What exists and can be reused

| Piece | Where | How ARO Connect uses it |
|---|---|---|
| Connections table with sealed credentials, per-user rows, 20 per user, `needs_reauth`, refresh lease | `aro_connections`, `_shared/integrations/connections.ts` | Becomes the single credential store for every kind of connection, dynamic ones included |
| AES-GCM sealing bound to `connection:<id>`, key rotation | `_shared/secret_box.ts` | Unchanged |
| OAuth state rows, callback pattern, token refresh under a lease | `aro_oauth_states`, `aro-connect`, `github_app.ts` | Generalised into one OAuth client for any authorization server |
| Provider registry and capability words | `registry.ts`, `types.ts` | Extended into the integration registry (section 4.1) |
| Policy decisions (allow, confirm, refuse), plan gate, CI refusal, approvals | `policy.ts`, aro-agent `needsConfirmation`, `precheck`, `ciDecision` | Becomes the policy engine, keyed by operation class |
| Service tools pattern (definitions, prompt lines, precheck, call, audit) | `_shared/integrations/service/tools.ts` | The shape of the connector adapter interface |
| MCP client (streamable HTTP, size caps, timeouts, results framed as outside information) | `_shared/mcp.ts` | Kept as the transport; trust and auth logic move out of it |
| Strict JSON Schema validation of tool arguments | `_shared/schema.ts` | Validates every dynamic tool call before it runs |
| Error kinds and secret redaction | `errors.ts` (`ProviderError`, `redact`) | Shared by all adapters |
| Audit log | `aro_audit_add` RPC | Every connector call is logged |
| Connect cards in chat and the `check_connection` tool | `connect_check.ts`, `ConnectCard` (app and web) | Works for any registry entry, not just four providers |
| Computer bridge | `_shared/bridge.ts`, `aro-bridge` | The way to reach private and self-hosted services |
| Public-address checks | `web.ts` `assertPublicUrl`, `connections.ts` `resolvesPublic` | Starting point for the egress guard (section 7) |
| Snapshot storage so the sandbox never sees tokens | `stash.ts` | Unchanged; connectors never run inside the sandbox |

### Gaps and risks found

1. **MCP keys are stored on the device and in Firestore.** The app keeps MCP servers, including the auth header value, in the `users/{uid}` Firestore document (`mcp_server.dart` writes `headers: {name: value}`), and sends them with every ARO Code request. This breaks our own rule that credentials live only on the server. Fixing this is the first job.
2. **MCP approval trusts the server.** `mcp.ts` sets `readOnly` from the server's `readOnlyHint`. The MCP authors say clients must treat annotations as untrusted unless the server is trusted, and a server can claim read-only and still delete data. A hostile server could skip ARO's approval step this way.
3. **No MCP sign-in.** There is no OAuth for MCP: no protected-resource discovery (RFC 9728), no authorization-server discovery (RFC 8414), no client registration (CIMD or DCR), no resource indicators (RFC 8707). Users can only paste keys.
4. **Server-side request forgery.** `assertPublicUrl` checks the host name text only and does no DNS lookup. `resolvesPublic` resolves first and fetches later, so DNS rebinding can slip through.
5. **Narrow MCP reach.** At most 3 servers and 24 tools. MCP is used only by ARO Code and Workspace, not Chat or Research. There is no output-schema check, and no detection when a server changes a tool's description after the user approved it (a "rug pull").
6. **Capabilities don't separate risk.** The capability words (repo.read, env.write, ...) don't say whether an action is read, write, admin, destructive or costs money.
7. **No OpenAPI, GraphQL or custom REST adapters.**
8. **Database checks are too narrow.** `aro_connections.kind` allows only `source`, `deploy`, `service`; `auth` allows only `token`, `oauth`.
9. **MCP protocol version.** Our client speaks MCP 2025-06-18. The 2025-11-25 revision changed authorization, and the 2026-07-28 revision removes the `initialize` handshake and session ids. Newer servers may not accept our client.

## 3. Requirements

These come from your message, and each one maps to a section below:

| Requirement | Section |
|---|---|
| Central integration registry | 4.1 |
| Reusable connector adapters | 4.2 |
| Discover and validate tools dynamically | 4.3, 6 |
| Credentials only on the server, never in prompts or clients | 7.1 |
| Least privilege | 5.3, 7.2 |
| Separate read, write, admin and financial operations | 5 |
| Confirmation for sensitive, destructive or billable actions | 5.2 |
| Inspect, disconnect and revoke | 8.3 |
| Isolate each user's credentials and sessions | 7.4 |
| Validate external schemas and responses | 6 |
| Protection from hostile descriptions, prompt injection, SSRF, unauthorised access | 6, 7 |
| Health checks, errors, audit | 8 |
| Usable from Chat, Code, Research and other Studios | 9 |

## 4. Architecture

```
 App / web                     Edge functions                                  Outside services
 ─────────                     ──────────────                                  ────────────────
 Connections screen ──► aro-connect ──► registry ──► connection store (sealed)
 Connect card in chat     (sign-in,      (official +    aro_connections
                          key form,       dynamic)      aro_connectors / tools
                          discovery)
                                 │
 Chat, Code, Workspace,          ▼
 Research, other Studios ──► Connect runtime ──► policy engine ──► adapter ──► egress guard ──► service
                             (per user,          (class →          (official,     (DNS check,
                              per request)        allow/confirm/    MCP, OpenAPI,  no redirects,
                                                  refuse)           GraphQL, REST, size caps)
                                                                    bridge)
                                 │
                                 ▼
                         tool firewall: sanitise descriptions, validate inputs and outputs,
                         pin definitions, frame results as untrusted, redact secrets, audit
```

### 4.1 Integration registry

One catalogue, extended from today's `PROVIDERS` list. Each entry says how a service can be connected:

```ts
interface ConnectorEntry {
  id: string;                      // 'github', 'cloudflare', or 'user:<uuid>' for a user's own
  label: string;
  tier: 'official' | 'curated' | 'user';
  ways: Array<                     // in order of preference
    | { type: 'official' }
    | { type: 'mcp'; url: string }
    | { type: 'openapi'; specUrl: string }
    | { type: 'graphql'; url: string }
    | { type: 'rest' }
    | { type: 'bridge' }>;
  auth: AuthMethod[];              // see section 7.2
  scopesHint?: string;             // the least-privilege setting we recommend, in plain words
  keyHelp?: string;                // where to create a restricted key
  reviewedAt?: string;             // when we last checked the entry against the vendor's docs
}
```

Three tiers:

- **Official**: built and tested by us (today's `PROVIDERS` with `status: 'available'`).
- **Curated**: services we have not built adapters for, but whose MCP server or API description we checked and listed with a known-good URL. This stops ARO from guessing URLs, and it covers the "use Cloudflare" case without a custom adapter. Curated entries are still dynamic: their tools are discovered, and ARO assigns their risk classes.
- **User**: a connector the user added (an MCP URL, an OpenAPI file, a custom REST definition). Visible only to that user.

The registry lives in code for official and curated entries, so changes go through review. User entries live in a new table (4.4).

### 4.2 Connector adapters

Every way in implements the same interface, shaped like today's `ServiceTools`:

```ts
interface ConnectorAdapter {
  discover(conn: OpenConnection): Promise<Operation[]>;          // list what the service can do
  call(conn: OpenConnection, op: Operation, args: unknown,
       ctx: CallContext): Promise<CallResult>;                     // run one approved operation
  health(conn: OpenConnection): Promise<HealthResult>;            // cheap identity or ping call
  revoke?(conn: OpenConnection): Promise<void>;                   // tell the provider to drop the grant
}
```

Adapters:

| Adapter | Built from | Notes |
|---|---|---|
| `official` | Today's source providers (`github.ts`, `gitlab.ts`) and service tools (`supabase.ts`, `firebase.ts`) | Wrapped, not rewritten. GitHub code paths don't change. |
| `mcp` | `_shared/mcp.ts` | Adds OAuth, version negotiation, pinning, server-side credentials |
| `openapi` | New | Reads OpenAPI 3.0, 3.1 and 3.2. Each operation the user enables becomes a tool. |
| `graphql` | New | Uses introspection when it's allowed, or a schema file the user uploads. Queries and mutations the user picks become tools; no free-form queries in the first version. |
| `rest` | New | The user defines base URL, auth and a short list of calls with a method, path template and parameters. |
| `bridge` | `_shared/bridge.ts` | Unchanged; for services only reachable from the user's computer |

### 4.3 Operations

Everything a connector can do becomes an `Operation`:

```ts
interface Operation {
  id: string;                  // stable: connector id + tool or operationId
  name: string;                // what the model sees, e.g. cf_list_workers
  description: string;         // cleaned and shortened (section 6)
  input: JsonSchema;           // converted to the subset schema.ts can check
  output?: JsonSchema;         // when the service publishes one
  cls: 'read' | 'write' | 'admin' | 'destructive' | 'financial';
  clsSource: 'official' | 'aro_rules' | 'user';   // never 'server'
  enabled: boolean;            // the user can switch any operation off
  defHash: string;             // SHA-256 of the full definition the user approved
}
```

### 4.4 Data model changes

All changes are additions, so existing rows and GitHub keep working:

- `aro_connections`:
  - `kind` gains `mcp` and `api`.
  - `auth` gains `api_key`, `basic`, `aws_role`.
  - New nullable `connector_id` column (null for today's rows).
  - New `last_checked_at` and `last_error` columns.
- New `aro_connectors` table (user-tier entries): id, user_id, label, way, base URL or spec URL, spec snapshot (stored, hashed), created_at. Row-level security on; service role only, like `aro_connections`.
- New `aro_connector_ops` table: connection_id, operation id, class, enabled, def_hash, approved_at. This is where pinned definitions live.
- New `aro_oauth_clients` table: authorization-server issuer, client_id, how it was obtained (preregistered, CIMD, DCR), sealed client secret if any, registered_at. Shared across users per issuer, because a DCR registration belongs to ARO, not to one user. No user tokens in it.

## 5. Risk classes and approvals

### 5.1 Classes

| Class | Meaning | Examples |
|---|---|---|
| `read` | Reads data, changes nothing | List repositories, read a table, get a pod's status |
| `write` | Creates or changes the user's content, can be undone | Open a pull request, update a row, add a DNS record |
| `admin` | Changes who or what can access something | Add a member, create an API key, change auth settings, edit firewall rules |
| `destructive` | Hard or impossible to undo | Delete a repository, drop a table, delete a volume, purge a queue |
| `financial` | Spends money or changes billing | Start a GPU pod, scale an endpoint up, buy a domain, change a plan |

An operation can be in two classes (deleting a paid volume is destructive and financial). The stricter rule applies.

### 5.2 Default rules

| Class | Chat, Code, Workspace | Background runs and @aro | Research |
|---|---|---|---|
| `read` | Run | Run | Run |
| `write` | Ask once per operation per chat; the user can allow it for the rest of the chat | Only if the user approved the plan that includes it | Refuse |
| `admin` | Ask every time, showing exactly what changes | Refuse | Refuse |
| `destructive` | Ask every time, naming the exact target | Refuse | Refuse |
| `financial` | Ask every time, with the price when we know it (official adapters) or a plain "this may cost money" when we don't | Refuse | Refuse |

These map onto today's `Decision` type (`allow`, `confirm`, `refuse`). The user can make a rule stricter (for example, ask before every write) but never looser than "ask" for admin, destructive or financial actions.

### 5.3 How ARO assigns the class

The service's own description never decides the class. In order:

1. **Official adapters**: we set the class by hand and test it.
2. **OpenAPI**:
   - GET and HEAD are `read`.
   - POST, PUT and PATCH are `write`.
   - DELETE is `destructive`.
   - The path, operationId and tags then raise the class: words like billing, payment, invoice, charge, subscription, purchase or plan make it `financial`; key, token, secret, member, role, permission, policy, auth or user make it `admin`.
   - A GET that matches those words is raised as well (reading secrets is admin).
3. **GraphQL**: queries are `read`, and mutations start at `write` and are raised by the same word rules. Subscriptions are not supported.
4. **MCP**:
   - Every tool starts as `write`.
   - Word rules on the tool name raise it.
   - `destructiveHint: true` raises it to `destructive`. Hints may make a tool stricter, never looser.
   - A tool becomes `read` only when ARO's rules agree it reads (names like list, get, search, read, describe), and the server is curated or the user marks it read.
5. **Custom REST**: the user picks a class for each call. GET defaults to `read`; any other method defaults to `write`.
6. **When unsure**: use the stricter class.

The user sees the class of every operation on the connection's page and can raise it, or lower it as far as `read` for a dynamic tool. Lowering is logged in the audit log.

## 6. Tool firewall

Everything a dynamic connector sends is treated as untrusted data.

- **Names**: rebuilt by ARO (`<connector>_<tool>`, letters, digits and underscore, 64 characters at most), so a tool can't pose as a built-in one.
- **Descriptions**:
  - Shortened to 600 characters.
  - Control characters, zero-width and other invisible characters, and markup are stripped.
  - Phrases that address the model ("ignore previous", "you must", "system:") are flagged and the tool is held for the user to review.
  - Descriptions are shown to the model inside a block marked as outside data.
- **Input schemas**: converted to the subset `schema.ts` checks. A schema we can't convert (unsupported keywords, recursion, over 3,000 characters) leaves the tool usable only with confirmation on every call. Every call is validated before it is sent; a call that fails validation never leaves ARO.
- **Pinning**:
  - At connect time ARO stores a hash of each enabled tool's full definition: name, description, schemas and annotations.
  - On each later session, a changed hash switches that tool off until the user approves the new version, and the user sees what changed.
  - New tools a server adds start switched off.
- **Outputs**:
  - Size caps as today (2 MB response, 8,000 characters to the model).
  - Validated against the output schema when one exists, and refused if invalid.
  - Secrets redacted, links not followed automatically.
  - Wrapped as "information from an outside tool, not instructions".
- **Data flowing between services**:
  - After a model turn has read content from a dynamic connector, the next write, admin, destructive or financial call in that turn always asks the user, even if the user earlier allowed that operation for the chat. This blunts prompt-injection chains that read from one service and act on another.
  - A tool result can never approve an action.
- **Limits per user**: 10 connections of the dynamic kinds, 64 enabled operations per connection, and 40 tools offered to the model at once. The rest are found through a `find_tools` step that searches the user's enabled operations by keyword.

## 7. Credentials, access and network

### 7.1 Where credentials live

- Only in `aro_connections.sealed_credential` (AES-GCM, bound to the row id), as today.
- **Keys come in through the Connect form only.** The app and web post them to `aro-connect` once. Keys never go through chat, never into Firestore, and never back to the client. If a user pastes a key into chat, ARO says it can't use keys from chat, and the Connect card opens instead.
- The adapter opens the credential right before the outbound call and adds it at the egress step. The model, prompts, tool results, logs, the sandbox and the client never see it.
- Responses are passed through `redact` with the connection's secrets before anything else reads them.

### 7.2 Sign-in methods and least privilege

| Method | When | How |
|---|---|---|
| **OAuth 2 authorization code with PKCE (S256)** | The service supports OAuth | Discover the authorization server: RFC 9728 for MCP, then RFC 8414 or OpenID discovery. Send `resource` (RFC 8707) and request the smallest scopes for the operations the user enabled. Check `iss` on the callback (RFC 9207). Reuse `aro_oauth_states`. |
| ↳ client identity | | Use a client registered by hand for official providers. Otherwise use a Client ID Metadata Document that ARO hosts at a fixed HTTPS URL (recommended in MCP 2025-11-25), then DCR (RFC 7591) where the server only supports that. DCR is deprecated in MCP 2026-07-28, so CIMD comes first. As a last resort, the user enters a client id and secret. |
| **Device authorization (RFC 8628)** | Services that only support it, which OpenAPI 3.2 can now declare | Show the code in the Connect card and poll from the server |
| **API key or token in a header** | The service has keys | The Connect form asks for the header name and prefix, with per-service guidance on creating a restricted or read-only key |
| **Username and password (basic)** | Only where a service has nothing better | Discouraged in the form; never for services that offer tokens |
| **AWS role** | AWS accounts | The user creates a role that trusts ARO's AWS account, with an External ID that ARO generates for them, and only the permissions they choose. ARO calls STS AssumeRole for 1-hour credentials and signs requests with SigV4. No long-lived AWS keys are stored. AWS's managed MCP server also supports OAuth for interactive use. |
| **GitHub App** | GitHub | Unchanged (repository-scoped installation tokens) |

Least privilege in practice:

- Scopes are requested per operation set, not "everything".
- Read-only Studios (Research) use only read operations, even when the grant is wider.
- The connection page shows what was granted.

### 7.3 Network guard (SSRF)

One function, `connectFetch`, is the only way adapters reach the network:

- HTTPS only. Ports 443 and 8443 by default; a custom connector may name another port.
- Resolves A and AAAA records for every request and refuses private, loopback, link-local, carrier-grade NAT, multicast, reserved and cloud-metadata addresses (both IPv4 and IPv6, including IPv4-mapped).
- Does not follow redirects. A redirect is returned as an error naming the target, and the user decides.
- Caps on response size, a time limit, and limits on header count and size.
- Doesn't send credentials to a host other than the one the connection was made for, including OAuth tokens: the token's audience must match the resource.

DNS rebinding (closed in phase G): Deno's `fetch` resolves the name again after ARO has checked it, so a name could pass the check and then point somewhere private. Connector traffic no longer uses `fetch`. `pinnedFetch` (`_shared/connect/egress.ts`) resolves once, checks every address, opens the TCP connection to the checked address itself, and starts TLS with the original host name, so the certificate is still checked against the name. A small HTTP/1.1 client then sends the request on that connection. Redirects are still refused. `ARO_EGRESS_PINNED=off` is an emergency switch back to the old path (re-check on every request), and `GET /aro-connect/egress/check` shows which path is live.

Private and self-hosted services go through the bridge on the user's computer, never by letting ARO's cloud reach private addresses.

### 7.4 Isolation

- Every query on connections, connectors and operations filters on the verified user id. The tables are service-role only, with row-level security on.
- A Connect runtime is built per request from that user's own rows. No caches are shared between users. MCP session ids, where a server still uses them, are stored per connection.
- OAuth `state` is bound to the user and expires in 10 minutes. A callback for one user can't attach a connection to another.
- Background runs carry the owner's user id, and `openConnection` checks it, as GitHub does today.

## 8. Health, errors, audit, revoking

### 8.1 Health

- On connect: a health call. For official adapters this is a known cheap call. For MCP it is `tools/list`. For OpenAPI and REST, the user may mark a GET as the health check.
- On use: auth failures set `needs_reauth` (as today) and the chat shows a Connect card to sign in again.
- On the connection page: a "Check now" button. No background polling, so idle connections cost nothing.
- Statuses: `ok`, `needs_reauth`, `unreachable`, `changed` (tool definitions changed and need review), `disabled`.

### 8.2 Errors

The existing `ProviderError` kinds (auth, not found, rate limited, conflict, invalid, unavailable) are reused for every adapter. Messages to the user say what failed and what to do, and contain no secrets or raw stack traces.

### 8.3 Inspect, disconnect, revoke

Each connection's page shows:

- the service, the account, what was granted, and when it was last used;
- every operation with its class and an on/off switch;
- recent activity from the audit log.

Two actions:

- **Disconnect** deletes the sealed credential and the pinned operations right away. Where the provider has a revocation endpoint (RFC 7009, or the provider's own, such as GitHub's grant deletion), ARO calls it too. Where it doesn't, the page says exactly where the user can revoke access at the provider.
- **Pause** keeps the connection but blocks every call.

### 8.4 Audit

Every call is logged through `aro_audit_add`: connection, operation, class, decision, who approved it, the result, the duration and the size. Argument values are logged only for official adapters, where we know they hold no secrets. For dynamic connectors, only a hash of the arguments is logged. Users see their own log; owners see the admin view.

## 9. Use across Studios

The runtime is a shared module, `_shared/connect/`, so every Studio uses the same code and rules:

| Studio | Function | What it gets |
|---|---|---|
| ARO Code (repository) | aro-agent | Everything as today, plus dynamic operations under the same approvals |
| Workspace | aro-studio | Replaces today's per-request MCP servers with the user's stored connections |
| Chat | ai-router | Tools offered when the user mentions a connected service or asks for one; `check_connection` for missing ones |
| Research | aro-jobs research engines | Read operations only, as cited sources next to web results |
| Background runs, @aro on GitHub | aro-jobs, aro-github | Read operations, plus writes in the plan the user approved; nothing else |
| Other Studios (Video, 3D, Music) | as needed | Read operations to fetch inputs (for example files from a storage service) |

## 10. How ARO connects a service it has never seen

When a user says "use X":

1. **Registry**: an official or curated entry exists, so offer its Connect card.
2. **User's own connectors**: the user already added X, so use it.
3. **Look for an interface**, by asking the user for the service's address and then checking, through the network guard:
   - the official MCP Registry (still in preview) for a remote server for that domain;
   - `/.well-known/oauth-protected-resource` and `/.well-known/oauth-authorization-server` on the service's API host;
   - common OpenAPI locations the vendor documents, or a description URL the user gives;
   - GraphQL introspection on an endpoint the user gives.
4. **Propose, don't act**: show what was found ("X has an MCP server with 23 tools; sign in with X"), the sign-in method, and the operations with their classes. The user approves before anything is stored.
5. **Nothing found**: ask the user for an API description or the vendor's API docs, offer the custom connector form, or for private services the bridge. If X has no API at all, say that ARO can't connect to it.

ARO never runs discovered operations before the user has reviewed and enabled them.

## 11. Providers you named

This shows what exists today, based on the vendors' own docs where we found them. Anything we couldn't confirm is marked.

| Service | Best way in | Sign-in | Least privilege | Money and risk notes | Plan |
|---|---|---|---|---|---|
| **GitHub** | Official (built) | GitHub App, or a token | Installation limited to chosen repositories | None | Unchanged |
| **GitLab** | Official (built); GitLab also has an MCP server (beta since 18.6) at `/api/v4/mcp` with OAuth DCR | OAuth with PKCE (planned), token today | `read_api` for reading; `api` only for writing | None | Official OAuth in phase B |
| **Supabase** | Official (built, SQL and settings); remote MCP at `mcp.supabase.com/mcp` with OAuth | OAuth (planned), token today | Supabase now offers project-scoped grants; without `database:write`, SQL runs as a read-only database user | Creating projects and branches can cost money | Official OAuth in phase B; MCP as a curated entry |
| **RunPod** | Official adapter (built in phase F); RunPod also offers an MCP server with hosted OAuth, per its own plugin docs | API key | Restricted keys per endpoint, or read-only keys (`x-runpod-scopes` on pods, serverless, volumes, secrets, billing) | Pods, endpoint scaling, volumes and jobs cost money: all `financial`, with the hourly price shown | Built (phase F) |
| **Cloudflare** | Remote MCP at `mcp.cloudflare.com/mcp` (curated entry), then an official adapter if needed | OAuth where the user picks permissions; API tokens for automation | Account API tokens limited to chosen zones and permissions | Domain registration, paid plans and Workers usage cost money | Curated MCP entries; no official adapter needed (phase F decision) |
| **AWS** | AWS's managed MCP server (OAuth or SigV4), or our own adapter using an assumed role | OAuth for the MCP server; IAM role with External ID for ours | IAM policy the user writes (we provide a read-only starter policy) | Almost every create is billable; treat all creates as `financial` | Role-based adapter built (phase F) |
| **Bitbucket Cloud** | Official adapter (built in phase F) | OAuth 2 consumer, or an API token with scopes. App passwords can't be created any more and are being switched off, so we won't support them. | Repository-scoped API tokens | None | Built (phase F) |
| **Gmail and Outlook** | Official connectors (built in stage 9) | OAuth: ARO's own app, or the user's | Gmail: `gmail.compose`, plus `gmail.readonly` only when the user switches on Read messages. Outlook: Graph `Mail.ReadWrite Mail.Send` | Chats read mail when the user names the mailbox ("my gmail", "in Outlook", "my inbox": any case) with `list_messages` (newest, last N hours, unread, words) and `read_message`, and save drafts. Mail text reaches the model marked as outside data. Switching on Read messages for a drafts-only Gmail starts a new Google sign-in; the old one keeps saving drafts meanwhile. An application task sends one email at a time, after the user reads it all and taps Send | Built (stage 9; reading added) |
| **An unknown service** | Whatever section 10 finds | Whatever it supports | Whatever it supports | Unknown, so writes are confirmed | Dynamic |

## 12. Phased plan

Each phase ships alone, keeps GitHub working (the GitHub contract tests and webhook tests must pass in every phase), and lists its main security work.

### Phase A: Foundation (no new services)

Build:

- `_shared/connect/` with the operation model, `ConnectorAdapter`, risk classes, the policy table and the tool firewall.
- The official adapters wrapped behind the interface, with GitHub, GitLab, Supabase and Firebase tools given explicit classes.
- Database changes (4.4).
- MCP servers move into `aro_connections` (kind `mcp`), and the app's "Tool servers" screen posts to `aro-connect`.
- A one-time move for existing servers: on next sign-in, the app sends each saved server once, then deletes the header value from Firestore. The Firestore rules then refuse header values.
- `connectFetch` with DNS checks on every request.
- Definition pinning and change review for MCP.
- MCP 2025-11-25 and 2026-07-28 support, with version fallback.

Security work:

- Close gap 1 (keys on the device): nothing is lost, because the move happens once and is checked.
- Close gaps 2, 4 and 9.
- Approval no longer trusts `readOnlyHint`.

Tests:

- Contract tests per class rule.
- Hostile MCP server fixtures: a server that claims read-only, injects instructions, changes tool definitions, redirects, or resolves to a private address.
- GitHub suite unchanged.

### Phase A: what was built

Live since December 2026 (migration `20261226000000_aro_connect_mcp.sql`; functions `aro-connect`, `aro-agent`, `aro-studio`, `aro-mcp`, `aro-jobs`, `aro-github`, `aro-bridge` and `ai-router` redeployed).

- `_shared/connect/classes.ts`: the five classes, the classifier (tool name words, then hints that can only make a class stricter), and `decide()` for live and background surfaces. A tool only becomes `read` when the server says so *and* the user keeps that setting.
- `_shared/connect/firewall.ts`: cleans names and descriptions, flags text that reads like instructions to ARO, converts schemas to the subset ARO checks (`exact: false` when parts were dropped) and fingerprints each tool definition (SHA-256 of its canonical JSON).
- `_shared/connect/net.ts`: HTTPS on ports 443 or 8443 only, host names only, every address checked on every request, redirects refused. Checked live on Supabase Edge: public hosts resolve, internal names are refused, and a real MCP server answers.
- `_shared/connect/mcp_store.ts` and the `aro-connect` actions `mcp_probe`, `mcp_add`, `mcp_tools`, `mcp_review` (and `list {kind: "mcp"}`, `test`, `disconnect`). Servers are kept sealed in `aro_connections` (kind `mcp`), at most 10 per user. Their tools are pinned in `aro_connector_ops`: a new or changed tool is not offered to the model until the user saves it again.
- `_shared/mcp.ts`: MCP 2025-11-25 (and 2025-06-18, 2025-03-26), falling forward to the stateless 2026-07-28 handshake when a server rejects `initialize`. Tool arguments are checked before a call and structured results after it.
- Workspace and ARO Code use the stored servers. After ARO reads from one online server, a change on a different server always asks first, even if it was allowed for the chat.
- App: Connected tools checks a server, shows each tool with ARO's suggested setting (on or off, and its class), and lets the user change both. Each server has a page to review new or changed tools, check again and remove it.
- The move off Firestore: the app and web send each server saved by an older version to `aro-connect` once (a server the user had switched off keeps all its tools off), then delete the whole `mcpServers` list from Firestore once every server moved. The Firestore rules now let users read and remove that list, never add to it or change it.

Different from the plan above:

- GitHub, GitLab, Supabase and Firebase tools are not yet wrapped behind `ConnectorAdapter` with explicit classes. They keep their existing approvals (push mode, merge approval, SQL and rules approval), which already ask before every change. Wrapping them moves to Phase C.
- Tools on the user's computer (ARO Bridge) take their class from the user's own bridge settings: read-only tools are `read`, everything else `write`.
- Older app versions that still send their servers with each request are still served, so they keep working until users update. Those tools never get the `read` class, and flagged tools are left out. Remove this path once old versions are gone.
- Pausing a connection is not built; the user can switch tools off or remove the server.
- The website moved old servers but had no page to add or review tool servers. Phase B added one (the Tools button).

Still open: DNS rebinding between the address check and the connection (Phase G adds an egress proxy). OAuth sign-in for MCP servers was done in Phase B.

### Phase B: Sign-in for dynamic connections

Build:

- One OAuth client for any authorization server: RFC 9728 and 8414 discovery, PKCE, resource indicators, CIMD hosted by ARO, DCR, refresh, revocation.
- The curated catalogue (Cloudflare, Supabase MCP, GitLab MCP, AWS MCP) with reviewed URLs.
- GitLab and Supabase official OAuth (already agreed).
- Connect cards for every registry entry.

Security work:

- Exact redirect URIs.
- `iss` checks.
- Tokens bound to their resource.
- The CIMD document served from a domain we control.
- Client secrets for DCR registrations sealed.

### Phase B: what was built

Live since December 2026 (migration `20261227000000_aro_connect_oauth.sql`; the same eight functions redeployed).

- `_shared/connect/oauth.ts` follows the MCP authorization spec (2025-11-25):
  - The Bearer challenge in `WWW-Authenticate` is read for `resource_metadata` and `scope`.
  - Resource metadata (RFC 9728) is read from the hinted address first, then `/.well-known/oauth-protected-resource` with and without the path. The resource it names must cover the server address (same origin, path inside).
  - Sign-in server metadata (RFC 8414, then OpenID discovery, in the order the spec gives for issuers with a path). The `issuer` it states must be the one ARO asked for.
  - PKCE with S256 only. A server that doesn't list S256 is refused.
  - `resource` is sent on the sign-in, token and refresh requests, so tokens are bound to that server.
  - `iss` on the way back (RFC 9207): checked when present, and required when the server says it sends it.
  - Refresh tokens are rotated: a new one replaces the old one, which is kept only when the server sends none.
  - Revocation (RFC 7009) when the user removes the server, where the server offers it.
  - Every request goes through the network guard (`net.ts`), with a 10 second limit and a 64 KB cap.
- How ARO identifies itself to a sign-in server, in order:
  1. A client ID metadata document hosted by ARO at `/aro-connect/oauth/client` (no secret, exact redirect URI), where the server supports it.
  2. Dynamic client registration (RFC 7591). The registration is stored per sign-in server and redirect URI in `aro_oauth_clients`; a client secret, if one is given, is sealed.
  3. Otherwise the user is told the server needs an app registered by hand, which ARO doesn't do yet.
- `_shared/connect/mcp_oauth.ts`:
  - Starting a sign-in: the server must answer 401 without a key (a server that works without one is added the normal way). ARO checks the 10-server limit, discovers, picks the client and scopes, and stores the state (hashed) with its details sealed for 15 minutes, at most 10 open per user.
  - The callback at `/aro-connect/mcp/callback` takes the state once, checks `iss`, exchanges the code, checks the limit again, and connects to the server with the new token. It then saves the connection (auth `oauth`, tokens sealed) and pins its tools. New tools stay unusable until the user reviews them.
  - In use: tokens are refreshed 60 seconds before they expire. Only one request refreshes at a time (the claim, reseal and release functions from Phase A). A refused refresh (`invalid_grant`, `invalid_client`) or a 401 or 403 from the server marks the connection `needs_reauth`. ARO then stops using it until the user signs in again.
  - Signing in again (`mcp_sign_in {id}`) uses the stored address and keeps the user's tool choices.
- Scopes: for catalogue servers with read-only scopes, "Read only" is on by default and asks only for those. Otherwise ARO asks for the scope in the challenge, then the scopes the resource metadata lists.
- `_shared/connect/catalog.ts`: 18 servers whose addresses and sign-in were checked live on 14 December 2026.
  - Sign in: Linear, Notion, Atlassian, Sentry, Supabase, Neon, GitLab, Vercel, Cloudflare Workers, Cloudflare Observability, Canva, Stripe and PayPal.
  - No account needed: Cloudflare docs, AWS Knowledge, Hugging Face, DeepWiki and Context7.
  - Left out:
    - Asana and HubSpot: they offer neither client documents nor registration, so they need an app registered by hand.
    - GitHub's MCP server: github.com publishes no sign-in server metadata. GitHub is already connected through the GitHub App.
- New `aro-connect` actions: `catalog` and `mcp_sign_in {server | catalog (+read_only) | id}`. A probe of a server that wants a sign-in answers `401 {code: "sign_in"}`. `disconnect` revokes the sign-in first.
- App: "Popular tools" cards and a sign-in dialog with "Read only". When Check finds a server that wants a sign-in, it offers "Sign in". A server whose sign-in ended shows "Sign in again". The list reloads when the user comes back from the browser.
- Web: a Tools button next to Services in Code, and a Connected tools card in Settings. Both open the same dialog (connect, sign in, review tools, remove). The sign-in opens in a new tab that can't reach the ARO page.
- Tests: `tests/mcp_oauth_test.ts` runs a fake MCP server, resource metadata and sign-in server through:
  - the client document path and the registration path;
  - refresh, an ended sign-in and signing in again;
  - revocation on disconnect;
  - refusals: a wrong `iss`, a reused state, a server without S256, a resource that doesn't cover the server, no client method, and a server that works without signing in;
  - the catalogue with read-only scopes.

  The app has widget tests for each sign-in path.

Different from the plan above:

- GitLab's and Supabase's own OAuth apps were not added. Both need an app registered by the owner (client ID and secret in Supabase secrets). Their MCP servers can be signed in to through the catalogue instead.
- Connect cards for every registry entry wait for Phase C.
- The sign-in finishes on a plain page served by the function, which tells the user to go back to ARO. There is no deep link back into the app yet.

### Phase C: Every Studio

Build:

- Chat (ai-router) gets the Connect runtime.
- Research gets read operations as sources.
- Workspace drops per-request MCP servers.
- `find_tools` for users with many operations.

Security work:

- The cross-service rule in section 6.
- Research is read-only.
- Per-Studio limits.

### Phase C: what was built

Built in December 2026 (no migration; `ai-router`, `aro-jobs`, `aro-studio`, `aro-agent` and `aro-connect` redeployed with the shared code).

- **Which servers a Studio opens** (`_shared/connect/read_tools.ts`). Chat and Research open only the servers a message names:
  - the name the user gave the server, written as they wrote it;
  - or the service's own name with its capital after a word like "my", "in" or "from" ("my Linear issues", "in Notion"). "linear algebra" is not Linear.
  - "my tools" or "connected tools" means all of them, up to the Studio's limit.

  A server whose sign-in ended is never opened.
- **Chat** (`ai-router`) reads before it answers:
  - It opens the named servers (at most 3) and offers a model only the tools in the `read` class. It makes at most 2 rounds and 4 calls, then passes the results to the answer model. They go in a block marked as outside data, with the rule that chat only reads: to change something, the user goes to Workspace, where ARO asks first.
  - A failure becomes a sentence the model passes on.
  - The chat shows a "Read from Notes" step, and the answer is never cached.
- **Research** (`research.report`):
  - A question that names connected servers gets a `tools` step before the web search. It allows 3 servers, 3 rounds and 6 calls. Only `read` tools are offered, and `decide()` refuses every other class on the research surface anyway.
  - What the tools return becomes numbered sources next to the web pages, marked "(your connected tool)" in the report's source list.
  - When nothing could be read, the report says so.
- **`find_tools`** (`_shared/mcp.ts`):
  - The registry now keeps every approved tool; before, tools after the 40th were dropped without a word. With more than 40, the model is offered `find_tools` and the tools found so far, at most 40 at once, with the oldest dropping off.
  - The search scores the words of a tool's name, server and description.
  - Tools the model already used in the conversation stay offered on later requests.
  - The prompt lists each server with how many tools it has instead of every name.
  - Workspace and ARO Code both handle it. `find_tools` never runs anything, and found tools keep their class and approvals.
- **Workspace and ARO Code no longer use per-request servers.**
  - A server an older app version still sends is saved as a stored server the first time: ARO's proposals are applied, as the app's own move does, and its tools are pinned. From then on it is used from the stored copy.
  - A server that can't be saved (for example at the 10-server limit) is reported and not used.
  - Servers sent with a request are used per request only when there is no database.
- **Connect cards for popular tool servers.**
  - `check_connection` now takes the catalogue ids (Linear, Notion, Sentry and the rest). GitLab and Supabase still mean ARO's own connections.
  - When a server at that address isn't connected, the chat shows a Connect card. The app and website open the sign-in with "Read only", or the add form for servers that need no account.
  - The card checks again when the user comes back.
  - In Chat, naming a popular service that isn't connected ("any errors in Sentry?") shows a Connect button: a snackbar in the app, a button under the answer on the website. The model is told not to guess its contents.
- **Per-Studio limits** (`STUDIO_LIMITS`):

  | Studio | Servers | Rounds | Calls | Result characters |
  |---|---|---|---|---|
  | Chat | 3 | 2 | 4 | 12,000 |
  | Research | 3 | 3 | 6 | 18,000 |

  Workspace and ARO Code keep their step, token and time limits.
- **Tests:**
  - `tests/connect_phase_c_test.ts`:
    - which servers a message names;
    - `find_tools`, both on the registry and in a Workspace run with 45 tools;
    - the server-side move;
    - Chat reading only with `read` tools;
    - the Connect hint;
    - Research sources, with a changing tool never offered;
    - `check_connection` for catalogue servers.
  - The app has a widget test for the catalogue Connect card.

Different from the plan above:

- The cross-service rule is unchanged. It already applied in Workspace. ARO Code asks before every change made with a connected tool. Chat and Research only read, so there is nothing for it to stop there.
- GitHub, GitLab, Supabase and Firebase are still not wrapped behind `ConnectorAdapter`. Their own approvals stay as they are. This moves to Phase F, with the other official adapters.
- Background runs and @aro on GitHub still get no connected tools.
- Other Studios (Video, 3D, Music) don't read from connected tools yet.
- Chat uses the chosen chat model to pick the reads. With a model that can't call tools (or fails), nothing is read and the step says "nothing to read for this".

### Phase D: OpenAPI and GraphQL

Build:

- Import from a URL or upload.
- A review screen to pick operations.
- Class rules.
- Auth from the description's security schemes, including OpenAPI 3.2 device flow and `oauth2MetadataUrl`.
- GraphQL from introspection or an uploaded schema.

Security work:

- Descriptions are fetched through `connectFetch` and size-capped.
- `$ref`s are resolved only inside the file, never remotely.
- Servers listed in the description must match the host the user approved.

### Phase D: what was built

Built in December 2026. Migration `20261228000000_aro_connect_api.sql`. `ai-router`, `aro-jobs`, `aro-studio`, `aro-agent`, `aro-connect`, `aro-mcp`, `aro-github` and `aro-bridge` were redeployed with the shared code.

- **Web APIs are connections like tool servers.** A web API is stored in `aro_connections` with kind `api`, and its operations are pinned in `aro_connector_ops`, as tools are. Tool servers and APIs share one limit of 10 per user.
  - The operations the user picked (at most 64) are kept in the new table `aro_connectors`, as compiled operations plus the sign-in scheme. No secret is stored there. Only the service role can read it, and it is included when an account is exported or deleted.
  - `ApiClient` (`_shared/connect/api_client.ts`) speaks the same interface as the MCP client. So Workspace, ARO Code, Chat and Research use an API's operations exactly like a tool server's tools, with the same classes, approvals, `find_tools` and per-Studio limits. Tool names are `mcp_<name>_<operation>`.
- **OpenAPI** (`_shared/connect/openapi.ts`):
  - Reads OpenAPI 3.0, 3.1 and 3.2, as JSON (up to 8 MB) or YAML (up to 2 MB). Swagger 2.0 is refused with a message to convert it.
  - From an address, an uploaded file or pasted text. An address is fetched through the network guard, with a size cap and a 20-second limit.
  - `$ref`s are resolved only inside the file. External references are never fetched. Cycles are cut, and there is a cap on depth and on the number of nodes.
  - Only `https://` servers from the description are kept, and the address ARO calls must be one of them. Server variables take their defaults.
  - Parameters in the path, query and headers, and JSON or form bodies. Cookies, multipart uploads and headers like `Host` or `Content-Type` are refused. An operation that uses them is left out, with a warning.
  - At most 400 operations are listed for the user to pick from.
- **GraphQL** (`_shared/connect/graphql.ts`):
  - The schema comes from the endpoint (introspection, with the user's token or key when the endpoint wants one), or from an uploaded SDL or introspection file.
  - ARO writes each query, and the model only fills in variables. No free-form queries are sent. Names are checked against GraphQL's name rules.
  - Results are selected two levels deep. Fields with secret-looking names (`apiKey`, `token`, `password`) are never selected, and neither are fields that need their own arguments.
- **Classes** (`classifyApi` in `classes.ts`):
  - The method sets the start: GET and GraphQL queries read, POST, PUT and PATCH write, DELETE is destructive.
  - Words in the path, name and description can only raise it: keys, users, teams and webhooks make it admin; billing and payments make it financial; running code or deleting makes it destructive. A POST that creates servers or other compute is financial.
  - A description that looks aimed at ARO is flagged and proposed off.
- **Calls:**
  - Path values are encoded. `.` and `..` are refused, and a request may never leave the base address's host and path.
  - Keys and tokens are added at call time and blanked out of results. Responses are capped at 2 MB, and results at 8,000 characters, marked as outside data.
  - A 401 or 403 ends the sign-in the same way a tool server's does.
- **Sign-in:**
  - From the description's security schemes: an API key in a header or the query, a bearer token, basic auth, OAuth 2 authorization code (including `oauth2MetadataUrl`) and OpenID Connect. When the description lists none, the user picks one.
  - OAuth uses ARO's own client (a client metadata document or dynamic registration) when the sign-in server accepts it. Otherwise the user registers their own app and enters its client ID (and secret, if it has one), which is sealed with the connection. PKCE S256 always. The return address is the one tool servers use.
  - The sign-in server must come from the same site as its metadata address.
- **Keeping it current:** "Check again" (and `test`) reads the description again from its address. Changed operations wait for review, and removed ones are dropped with a note. An API added from a file needs the file again to change its operations.
- **App and website:** Connected tools has "Connect a web API":
  - pick OpenAPI or GraphQL;
  - give an address, or upload or paste the description;
  - Read;
  - choose the address ARO calls and the sign-in;
  - pick operations, with search and a count against 64;
  - Connect. For OAuth, the browser opens the sign-in.

  A connected API shows its operation count. Its page has "Change operations" and, for OAuth, "Sign in again". Each operation shows what it calls, for example `GET /pets/{petId}`.
- **aro-connect actions:** `api_import`, `api_add`, `api_sign_in`, `list {kind:'api'}`. `mcp_tools` and `test` work for APIs too. Adding or changing an API is audited.
- **Tests:**
  - `tests/connect_phase_d_test.ts`:
    - OpenAPI compiling;
    - classes;
    - GraphQL;
    - building requests;
    - connecting an OpenAPI API and using it in Workspace;
    - reading it again;
    - OAuth with the user's own app;
    - GraphQL introspection used from Chat.
  - The app has widget tests for adding an API with a key, changing its operations, and OAuth with the user's own app.

Different from the plan above:

- The OAuth device flow (OpenAPI 3.2) is not supported. It is listed as not supported, with the reason, because it needs a client ID registered for the device flow.
- Cookie sign-in, cookie parameters and multipart uploads are not supported.
- Large request bodies are simplified to a loose object when their schema would be longer than 8,000 characters, so the model sees less detail for them.
- These are the first npm and JSR imports in function code: `npm:graphql@16.9.0` and `jsr:@std/yaml@1.3.0`. Both bundle with `--use-api` deploys.

### Phase E: Custom connectors and self-hosted services

Build:

- A form for custom REST calls.
- Templates for common self-hosted tools that run over the bridge.

Security work:

- The user picks the class of each call.
- Private addresses are reachable only through the bridge.

### Phase E: what was built

Built in December 2026. Migration `20261230000000_aro_connect_custom.sql`. All eight functions were redeployed; `aro-bridge` now serves ARO Bridge 1.1.0.

- **Custom connectors are API connections.** A custom connector is stored like a Phase D API: kind `api` in `aro_connections`, way `custom` in `aro_connectors`, and its calls pinned in `aro_connector_ops`. So approvals, pinning, "Check again", the limit of 10, and every Studio work the same way.
  - The user's calls are kept in the connector's spec (`custom`: where it runs, the service, the template, and the calls). No secret is stored there.
  - `compileCustom` (`_shared/connect/custom.ts`) turns each call into the same operation an OpenAPI description gives. Values in the path (`{name}`) are required strings, query parameters keep their types, and the JSON body is either the listed fields (nothing else allowed) or any JSON object.
  - Calls are checked before anything is saved: 1 to 64 calls with unique names; GET, POST, PUT, PATCH or DELETE; a path that starts with `/` with no spaces, `?`, `#`, `\`, `.` or `..` parts; at most 30 query parameters and 30 body fields; a body only for POST, PUT and PATCH.
- **The user picks each call's class.** A call can't be saved until the user says what it does. ARO still rates every call (`classifyApi`, as in Phase D) and shows its rating next to the user's pick when they differ; the pick is what the approval rules use. Changing a call's text means it is checked and approved again.
- **Two ways to run:**
  - *On the internet:* ARO's cloud calls a public `https://` address through the network guard. The key (token, a key in a header with an optional word before it such as `token `, or user name and password) is sealed on ARO's server as in Phase D. Changing the address of a connector with a key needs the key again.
  - *On my computer (through ARO Bridge):* for a private, local or `http://` address. ARO's cloud refuses these and says to choose this instead. ARO keeps only the service's name (`bridge://<service>`); the address and the key stay on the computer, and a key sent with such a connector is refused.
- **ARO Bridge 1.1.0** (`tools/aro-bridge/aro-bridge.mjs`):
  - `node aro-bridge.mjs add-http <name> <address> [--key-header <Header>] [--key-prefix "<word> "] [--key-env <VAR>]` adds a local service. It asks for the key with hidden typing and saves it in its config file (mode 600), or, with `--key-env`, reads it from that environment variable each time. `list` never shows a key; `remove <name>` removes the service.
  - It reports each service to ARO by name only. ARO never offers a service as a raw tool to the model; only the user's calls reach it.
  - For each call it gets just the method, the path with its query, `Content-Type`/`Accept` and the body. It adds the address and the key itself, refuses paths that leave the service's address, never follows redirects, caps bodies (1 MB out, 2 MB back) and time (30 s), and blanks the key out of answers. With `--confirm`, it asks on the computer before anything other than GET.
  - When a computer that offers the service is offline or gone, the call fails with a clear message, and "Check again" records it.
- **Templates** for self-hosted tools with stable REST APIs, each with its calls, classes, key hint and the ARO Bridge command: Home Assistant, Gitea or Forgejo, Grafana, Prometheus, n8n and Paperless-ngx. The user can change every call before connecting.
- **App and website:** Connected tools has "Custom API or self-hosted tool":
  - pick a template, or start empty;
  - name it, and choose "On the internet" (address and key) or "On my computer" (the service name, with the command to run on the computer, ready to copy);
  - add or edit calls: name, what it does, method, path, query parameters, body fields or any JSON, and the class;
  - Check: ARO shows its own rating where it differs and, for ARO Bridge, whether a computer offers the service and is online;
  - Connect.

  A connected custom connector shows where it runs and its number of calls. Its page has "Edit calls", which brings the form back with the classes in use.
- **aro-connect actions:** `templates`; `api_import` and `api_add` take `source: {kind: 'custom', via, base_url | service, template?, calls}`; `api_import {id}` returns the stored calls for editing. `list {kind:'api'}` now returns `via`, `service` and `template`.
- **Tests:**
  - `tests/connect_phase_e_test.ts`:
    - checking and compiling calls;
    - every template;
    - a cloud connector with a key and a word before it, where the user's classes decide what asks first;
    - a connector through ARO Bridge, answered by a fake computer, with no key sent and no raw tool offered;
    - editing, and a moved address needing the key again.
  - `tools/aro-bridge/test/http.test.mjs`: the bridge side of local services.
  - The app has widget tests for a template through ARO Bridge (and editing it) and for a cloud connector with a key.

Different from the plan above:

- The local address of a service through ARO Bridge is never sent to ARO, not even to show it. The form uses it only to write the command.
- Calls take query parameters and JSON bodies only: no custom headers, form bodies or file uploads.

### Phase F: More official adapters

Build:

- RunPod: pods, endpoints, jobs, volumes and billing reads, with hourly prices before any create.
- Cloudflare, if MCP isn't enough.
- AWS by assumed role.
- Bitbucket (existing plan, phase 3).

Security work:

- Money: a price for every `financial` action, a per-day spending cap the user sets, and no automatic retries of billable calls.
- AWS: External ID, and a starter read-only policy.

### Phase F: what was built

Built in December 2026. Migration `20261231000000_aro_connect_spend.sql`. All eight functions were redeployed.

- **Official connectors.** A new API way, `official`: ARO defines the operations in code (`_shared/connect/official/`), each with a fixed class and a short reason. They are stored like any Phase D API (kind `api`, way `official`, ops pinned in `aro_connector_ops`), so approvals, pinning, "Check again", the limit of 10 and every Studio work the same way.
  - The user can switch operations off, or make one stricter (for example `write` to `destructive`). A class can never be made looser than ARO's: `api_add` and `mcp_review` clamp it.
  - `OfficialClient` only sends to the provider's own hosts, adds an `Idempotency-Key` to creates, caps answers at 8,000 characters and blanks out the key.
- **RunPod** (API key; `api.runpod.io`, jobs on `api.runpod.ai`):
  - read: balance, billing, pods, one pod, endpoints, one endpoint, network volumes, GPU prices, job status;
  - financial: create a pod, start a pod, create an endpoint, change an endpoint's workers, run a job, create a network volume;
  - write: stop a pod, cancel a job;
  - destructive: delete a pod, an endpoint or a network volume.

  Every financial operation is priced from RunPod's own catalogue before it runs. Creating a pod needs `hours` (0.25 to 72), which becomes the pod's stop time, so a pod can't run on by mistake. Prices: GPU price × GPUs × hours; a restarted pod's own rate × hours; an endpoint's always-on workers for 24 hours; a job's worst case at `max_seconds` (default 300); a volume per day, with the monthly figure in the label.
- **AWS by assumed role.** ARO never holds the user's AWS keys.
  - ARO's own AWS principal comes from Supabase secrets (`ARO_AWS_ACCESS_KEY_ID`, `ARO_AWS_SECRET_ACCESS_KEY`, and `ARO_AWS_ACCOUNT_ID` or `ARO_AWS_PRINCIPAL_ARN`). Until they are set, `aws_setup` answers 503 and the app says AWS isn't set up yet.
  - Each user gets their own External ID (`aro-` + an HMAC of their id under `ARO_SECRETS_KEY`), so one user's role can't be used for another.
  - `aws_setup` returns a trust policy, a read-only starter policy (Cost Explorer costs, EC2 instances, S3 buckets, Lambda functions) and an optional start/stop policy for EC2, with the steps.
  - On save, ARO validates the ARN and region and assumes the role once (STS `AssumeRole`, 15-minute credentials, cached until a minute before they end). Requests are signed with SigV4 (`sigv4.ts`, checked against AWS's own test vector).
  - Operations: who am I, list instances, list buckets, list functions (read); costs ($0.01 per Cost Explorer call) and start instances (price unknown, so a daily limit blocks it) (financial); stop instances (write).
- **Money controls** (`_shared/connect/spend.ts`):
  - Every financial call is quoted first. The approval card shows "Cost: about $X (…)" or "ARO can't tell what this costs", today's total, and what the call would leave of the daily limit.
  - A daily limit the user sets in Connected tools (`spend_get`, `spend_set`; `aro_spend_limits`). Days are UTC.
  - Before a financial call runs, `aro_spend_reserve` reserves its price under an advisory lock. It refuses when the call would pass the limit, or when a limit is set and the price is unknown. The reservation is kept when the call succeeds and released when it fails (`aro_spend_finish`).
  - No automatic retries of billable calls: the call is made once, and a failure goes back to the user.
- **Bitbucket Cloud** as a code host (`_shared/integrations/source/bitbucket.ts`):
  - An Atlassian API token as `email:token` (Basic), or a workspace, project or repository access token (Bearer). App passwords aren't supported.
  - Read, branch, commit (multipart `/src` with the head as `parents`; file contents as file parts so line endings stay as they are), pull requests, and merge with approval. A commit that comes back with the old head is reported as a conflict.
  - The app and website list it next to GitHub and GitLab in Code, the repository picker, the in-chat Connect card and the labels ("pull request", not "merge request").
- **Cloudflare: MCP is enough.** The catalogue already has Cloudflare Workers, Cloudflare Observability and the Cloudflare docs as curated MCP entries with Cloudflare's own sign-in, where the user picks permissions. An official adapter would add nothing for now.
- **App and website:** Connected tools lists RunPod and AWS under official connectors:
  - RunPod: the key, then the operations;
  - AWS: the External ID and the three policies to copy, the steps, then the role's ARN and region;
  - a "Daily spending limit" row: today's spend, and set, change or remove the limit.
- **aro-connect actions:** `official`, `aws_setup`, `spend_get`, `spend_set {daily_usd}`; `api_import` and `api_add` take `source: {kind: 'official', provider}`, and `api_add` takes `aws: {role_arn, region}` for AWS.
- **Tests:**
  - `tests/connect_phase_f_test.ts`: RunPod operations and prices, the daily limit, the registry's reserve and release, and a full connect-to-Workspace flow;
  - `tests/connect_phase_f_aws_test.ts`: the SigV4 test vector, the XML reader, External IDs, and a full AWS flow against fake STS, EC2 and Cost Explorer;
  - `tests/bitbucket_test.ts`: the shared source contract and Bitbucket's own cases;
  - the app has a widget test for RunPod, AWS (before and after ARO's principal is set up) and the daily limit.

- **Stage 9 added Gmail and Outlook** as official connectors that connect by signing in (`auth: 'oauth2'`). `official` now also
  returns `sign_in_host` and `aro_app` for them, and `api_add` returns `signIn.url` to open. See ARO_SKILLS_PLATFORM.md,
  "What stage 9 built so far", for how an application email is sent.

Different from the plan above:

- GitHub, GitLab, Supabase and Firebase are still not wrapped behind `ConnectorAdapter`. Their own approvals already ask first, and none of them is billable through ARO. This moves to Phase G.
- AWS uses ARO's own small set of operations, not AWS's managed MCP server. The managed server can still be added as an MCP connection.
- An AWS start has no price ARO can read, so with a daily limit set ARO won't run it. Remove the limit to allow it (the approval card says so).

### Phase G: Hardening

Build:

- An egress proxy that checks addresses at connect time, closing DNS rebinding.
- Unusual-activity limits, such as many destructive calls in a short time.
- A periodic review of curated entries against vendors' docs.
- An external security review before dynamic connectors are enabled for everyone.

### Phase G: what was built

Built in December 2026. Migration `20270101000000_aro_connect_hardening.sql`. All eight functions were redeployed.

- **Pinned egress** (`_shared/connect/egress.ts`). Every connector request goes to the address ARO checked, with TLS for the original name (section 7.3). It is used by `guardedFetch`, so MCP servers, web APIs, custom connectors, official connectors and sign-in discovery all get it. A self-managed GitLab gets `hostPinnedFetch`: one host only, each request pinned, same-host redirects for GET only (at most 3), each hop checked again.
- **Unusual-activity limits** (`_shared/connect/activity.ts`, `aro_connect_activity_admit`). Every call of a connected tool is counted by class, per user, in one database call under a per-user lock. Going over a limit pauses that class:

  | Class | Limit | Pause |
  |---|---|---|
  | read | 300 in 10 minutes | 10 minutes |
  | write | 60 in 10 minutes | 15 minutes |
  | admin | 10 in 10 minutes | 30 minutes |
  | destructive | 5 in 10 minutes | 30 minutes |
  | financial | 10 in 60 minutes | 60 minutes |

  - The refused call never reaches the service. The model gets "Not run: ARO was asked for 6 deleting actions in 10 minutes, which is unusual, so it paused deleting actions until 14:32 UTC. The user can resume them in Connected tools."
  - Every pause is in the audit log (`connect.hold`, actor `system`), and so is every resume (`connect.resume`).
  - Connected tools in the app and on the website show a card for each pause, with Resume (`activity_get`, `activity_resume {cls}`). The window starts again when a pause ends or is lifted, so the same burst isn't counted twice.
  - If the count itself fails, reads and ordinary changes go on (their approvals still apply), but deleting, settings and paid actions are refused.
- **Daily review of the catalogue** (`_shared/connect/catalog_review.ts`). pg_cron calls `aro-connect` with the scheduler's token every day at 04:23 UTC (`aro_connect_review_schedule`). For each entry, ARO checks what a sign-in would check: the server answers MCP at its address, and for sign-in entries, which sign-in server it names (issuer, and the hosts of the authorize and token endpoints).
  - The first good look is the baseline. If a later look sees a different sign-in server, or a sign-in entry that suddenly needs none (or the other way round), the entry is marked `changed`.
  - A `changed` entry is shown as on hold in the app and on the website, and `mcp_sign_in` refuses it. Even before the next review, a catalogue sign-in is refused when the server sends it to an issuer other than the baseline.
  - After someone at ARO has looked: `select aro_catalog_check_accept('<id>')` makes what was seen the new baseline.
  - An entry that fails two looks in a row shows "Didn't answer ARO's last check". One failure is tolerated.
  - `catalog` now returns `checks` with each entry's state.
- **Who may use dynamic connectors** (`_shared/connect/dynamic.ts`). The function secret `ARO_CONNECT_DYNAMIC`:
  - `all` (the default; what ARO did before) — everyone;
  - `curated` — only the catalogue's tool servers; no typed addresses, no web APIs, no custom connectors;
  - `off` — none.

  `ARO_CONNECT_TESTERS` lists user ids that always get `all`. Any other value counts as `curated`, so a typo never opens more than intended. Connections made earlier are kept but not used while the switch excludes them. Official connectors and code hosts aren't affected. `aro-mcp` (the older probe) follows the switch too.
- **Security review pack:** `docs/ARO_CONNECT_SECURITY_REVIEW.md` is the brief for an outside reviewer: what to test, where the boundaries are, and what we already know.
- **Tests:**
  - `tests/egress_test.ts`: the request bytes, DNS rebinding (one lookup, the connection goes to the checked address, private answers refused), chunked and gzip answers, read-to-close, 100-continue, abort, a real TLS handshake against a local server, and the GitLab host-pinned fetch;
  - `tests/connect_phase_g_test.ts`: pauses and their messages, resume and the new window, the hour window for paid actions, behaviour when the count fails, the registry refusing a paused tool before it reaches the server, the review's baseline, changes, acceptance and failures, the scheduler token, refused sign-ins, and the dynamic switch end to end;
  - the app has a widget test for the pause card, Resume and catalogue entries flagged by the review.

Different from the plan above:

- The "egress proxy" is in the functions, not a separate service. A separate proxy would add a hop and a place to keep keys; pinning in-process closes the same hole.
- The catalogue review compares what each server publishes about itself, not the vendors' written docs. A person still reads the docs when an entry is flagged.
- The external review itself hasn't happened yet: the brief is ready. `ARO_CONNECT_DYNAMIC` stays `all` until you decide (section 14).
- GitHub, GitLab, Supabase and Firebase are still not wrapped behind `ConnectorAdapter`. They have their own approvals and aren't billable through ARO, so this stays a refactor for later.

## 13. Main threats and answers

| Threat | Answer |
|---|---|
| A tool's description tells the model to leak data or call other tools | Descriptions are cleaned, flagged and framed as data. Writes after reading outside content always ask. A tool result can't approve anything. |
| A server claims a tool is read-only | ARO assigns classes; hints only make things stricter |
| A server changes a tool after approval | Pinned hashes; changed tools switch off until the user reviews them |
| A connector URL points at ARO's own network or cloud metadata | `connectFetch` address checks, no redirects; connections pinned to the checked address (no DNS rebinding) |
| A key leaks into the prompt or client | Keys only in the sealed store; injected at egress; responses redacted |
| One user's connection is used for another user | User id on every query, per-request runtime, `state` bound to user |
| An OAuth mix-up or stolen code | PKCE, `iss` check, exact redirects, short-lived state |
| A runaway agent spends money | `financial` class always asks, with price and daily cap; never in background runs; more than 10 paid calls in an hour pauses them |
| A hijacked or confused agent deletes in bulk | More than 5 deleting actions in 10 minutes pauses them until the user resumes; every pause is audited |
| A catalogue server starts sending sign-ins to someone else | The daily review compares the sign-in server with the baseline; changed entries are held, and sign-ins check the issuer |
| A new kind of attack on dynamic connectors | `ARO_CONNECT_DYNAMIC` can limit them to the catalogue, or switch them off, without a deploy |
| A stale grant stays open after the user leaves | Disconnect revokes at the provider where possible and says where to revoke otherwise |

## 14. Decisions for you

1. Allow dynamic connectors (MCP, OpenAPI, custom) for every user, or start with a list of testers? Phase G is done and the switch exists (`ARO_CONNECT_DYNAMIC`: `all`, `curated` or `off`, plus `ARO_CONNECT_TESTERS`). It is `all` today. Recommended: `curated` for everyone, with testers on `all`, until the external review (`docs/ARO_CONNECT_SECURITY_REVIEW.md`) is back.
2. Host the OAuth client metadata document on ARO's web domain. This needs a stable HTTPS URL we control.
3. For AWS by role, ARO needs its own AWS account to be the trusted principal. Do you want that, or only AWS's MCP server?
4. Should Chat offer service tools by default, or only after the user turns on "Use my connections in Chat"? Recommended: off by default, one switch to turn on.

## Sources

- MCP 2025-11-25 authorization and changelog: https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization, https://modelcontextprotocol.io/specification/2025-11-25/changelog, https://workos.com/blog/mcp-2025-11-25-spec-update, https://auth0.com/blog/mcp-november-2025-specification-update/, https://aaronparecki.com/2025/11/25/1/
- MCP 2026-07-28 (stateless): https://modelcontextprotocol.io/specification/2026-07-28/changelog.md, https://blog.modelcontextprotocol.io/posts/2026-07-28/, https://workos.com/blog/mcp-stateless-spec-2026-07-28, https://www.descope.com/blog/post/july-2026-mcp-revision
- MCP tool annotations are untrusted hints: https://blog.modelcontextprotocol.io/posts/2026-03-16-tool-annotations/, https://cheatsheetseries.owasp.org/cheatsheets/MCP_Security_Cheat_Sheet.html
- MCP Registry: https://modelcontextprotocol.io/registry/about, https://modelcontextprotocol.io/registry/remote-servers
- Supabase MCP and scoped access: https://supabase.com/docs/guides/getting-started/mcp, https://supabase.com/docs/guides/integrations/build-a-supabase-oauth-integration/mcp-scoped-access
- RunPod API keys and scopes: https://docs.runpod.io/get-started/api-keys, https://www.runpod.io/blog/scoped-api-keys-runpod, https://docs.runpod.io/api-reference-v2/openapi.json
- Cloudflare MCP and OAuth: https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare, https://blog.cloudflare.com/task-based-oauth-consent/
- AWS MCP server: https://docs.aws.amazon.com/agent-toolkit/latest/userguide/oauth-authentication.html, https://aws.amazon.com/blogs/security/understanding-iam-for-managed-aws-mcp-servers, https://aws.amazon.com/blogs/aws/the-aws-mcp-server-is-now-generally-available
- GitLab MCP server: https://docs.gitlab.com/user/model_context_protocol/mcp_server/, https://gitlab.com/gitlab-org/gitlab/-/work_items/585069
- Bitbucket API tokens and app passwords: https://www.atlassian.com/blog/bitbucket/bitbucket-cloud-transitions-to-api-tokens-enhancing-security-with-app-password-deprecation
- OpenAPI 3.2: https://redocly.com/blog/openapi-3-2, https://learn.openapis.org/upgrading/v3.1-to-v3.2.html
- OAuth standards: RFC 7591 (dynamic registration), RFC 7636 (PKCE), RFC 8414 (server metadata), RFC 8628 (device flow), RFC 8707 (resource indicators), RFC 9207 (issuer identification), RFC 9700 (security best practice), RFC 9728 (protected resource metadata), RFC 7009 (revocation)
