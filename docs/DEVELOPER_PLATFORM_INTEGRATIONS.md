# Developer platform integrations: audit and plan

Status: **Phase 0 built** (December 2026, see section 5). Phases 1 to 6 are still the plan.

Goal: ARO Code works with the code hosts and deployment platforms developers already use, through one shared
integration layer, without dropping or weakening anything that works on GitHub today. Code can live on one platform
and deploy on another (for example GitLab and Railway).

Provider facts in this document come from the platforms' public APIs as we know them now. APIs and auth rules change.
So each adapter phase starts by checking the live API documentation, and the facts marked *(to confirm)* must be
checked before we rely on them.

The next step beyond named providers, connecting services through MCP servers, OpenAPI or GraphQL descriptions and
custom connectors, is designed in [ARO_CONNECT.md](ARO_CONNECT.md). It extends this layer rather than replacing it.
Its Phase A is built: MCP tool servers are now stored server-side connections with pinned tools and risk classes.

---

## 1. Audit of the current GitHub integration

### What exists

| Part | Where | What it does |
|---|---|---|
| GitHub REST client | `supabase/functions/_shared/github.ts` (270 lines) | Read the repository and default branch, check push permission, read the tree and files, search code, create a branch, make one commit from many staged changes (fast-forward only), open a pull request, list commits, show one commit, read check runs, get a short-lived tarball link, write the first file of an empty repository |
| Agent | `aro-agent/handler.ts`, `tools.ts`, `state.ts`, `plan.ts` | The model loop. Tools: list/read/search/grep/find, write/edit/delete (staged), `commit_and_push`, `create_pull_request`, `get_ci_status`, `git_history`, sandbox runs, browser check. Plan-first gate, approval gate, checkpoints. |
| Approval rules | `tools.ts` `needsConfirmation`, `SENSITIVE_PATH` | Ask the user before: pushing to the base branch, deleting files, changing CI/secrets/infrastructure/migration files, very large commits, opening a pull request, and connected tools that may write |
| Sandbox | `_shared/sandbox.ts`, `tools.ts` | Runs tests, builds and browser checks on a copy of the branch. Gets the code from the tarball link, so it never sees the token. |
| Snapshot reader | `_shared/repo_snapshot.ts` | Reads a `.tar.gz` of the repository for grep/find |
| Background builds | `aro-jobs/code_engine.ts`, `handler.ts` | Runs the agent round after round on the server, with the token sealed per job |
| GitHub guard | `aro-jobs/github_guard.ts` | Limits a background build's GitHub writes by matching GitHub URL patterns |
| Access check | `aro-jobs/handler.ts` `githubAccessProblem` | Checks before a build that the token can see and push to the repository |
| @aro on GitHub | `aro-agent` `ci` mode, the workflow in the app | Runs on the repository's own GitHub Actions runner from an issue or pull request comment |
| App | `apps/mobile/lib/data/remote/github/github_api.dart` | Connect with a token, list repositories and branches, create a repository, issues for @aro tasks |
| Web | `apps/web/src/lib/code.ts` | The same: connect, list, create |
| Tests | `_shared/fake_github.ts`, `tests/agent_harness.ts` | An in-memory GitHub used by the agent and job tests |

### What can be reused as it is

These parts don't depend on GitHub and carry over to every provider:

- **The agent loop and its rules:** plan first, ask before risky steps, checkpoints, recovery, honest reports.
- **The staged-changes model.** Edits are collected, then saved as one commit. Every target code host can make one
  commit from several file changes in a single API call: GitLab's commits API, Azure DevOps pushes, Bitbucket's
  `src` endpoint, Gitea/Forgejo's multi-file contents API. So no Git client is needed on the server.
- **Background jobs:** queue, leases, waiting for the user, request ids, audit log, usage tracking, cancellation.
  A deployment that is being watched is just another job engine.
- **Secret sealing** (`secret_box.ts`), with job-bound or connection-bound encryption and key rotation.
- **The sandbox and the snapshot reader.** They need a download link to the code; section 3.6 covers hosts that
  don't provide a ready-made one.
- **The test approach:** an in-memory fake per provider, with the same tests run against each one.
- **Branch naming** (`aro/<topic>-<time>`) and the rule that ARO works on its own branch.

### What is tied to GitHub

- `GitHubClient` is called straight from the agent (`tools.ts` has 41 GitHub mentions, `handler.ts` 25). The agent
  can't use anything else.
- The guard matches GitHub URL paths. That approach doesn't scale: every provider has different paths.
- The tarball link relies on GitHub's temporary signed download URL. GitLab, Bitbucket and Azure DevOps need the token
  to download.
- Errors are `GitHubError` with a raw HTTP status, and the user-facing wording is GitHub's.
- `SENSITIVE_PATH` already covers `.github/workflows` and `.gitlab-ci`, but not `azure-pipelines.yml`,
  `bitbucket-pipelines.yml`, or deploy configs (`render.yaml`, `vercel.json`, `railway.json`/`railway.toml`,
  `netlify.toml`, `fly.toml`, `Procfile`, `app.json`).
- The prompts, audit action names (`github.commit`…), the app and web screens all say "GitHub".
- There is no deployment support at all.

### Security findings

1. **The GitHub token is stored as plain text** on the user's Firestore record (`users/{uid}.apiKeys.github`). The
   app and web read it and send it with every agent request. Firestore rules limit it to the owner, but a
   compromised device, browser extension or cross-site bug on the web would expose it. Background builds already
   seal it on the server, but only per job. **The connection work below fixes this for all providers, GitHub
   included, and should come first.**
2. **Users connect with personal access tokens,** not an OAuth app or GitHub App with short-lived tokens. ARO can't
   tell exactly which permissions a token has until a call fails.
3. **Permission knowledge is implicit.** The agent finds out what's allowed by trying. That's how ARO could end up
   suggesting something the account can't do, which is exactly what the capability checks below are meant to prevent.

---

## 2. What the integration layer has to provide

Two kinds of provider, connected separately and linked per project:

- **Source providers:** GitHub, GitLab, Bitbucket, Azure DevOps Repos, Gitea, Forgejo, Codeberg.
- **Deploy providers:** Heroku, Render, Railway, Vercel, Netlify, Fly.io, DigitalOcean App Platform, Coolify.

Shared across both kinds:

- **Connections:** how a user authorizes an account, where credentials are kept, refresh and revoke.
- **Capabilities:** what this provider can do, and what this account can do on this repository or service.
- **Permissions and approvals:** which operations ARO may do on its own, and which need the user's approval.
- **Errors:** one set of error kinds with plain wording, so the agent and the app handle every provider the same way.
- **Audit:** every sensitive operation is logged with its provider.

---

## 3. Architecture

```
supabase/functions/_shared/integrations/
  types.ts          RepoRef, TargetRef, Capability, ProviderError, Operation
  connections.ts    load a connection, open its credential, refresh tokens
  capabilities.ts   static provider tables + per-account checks
  policy.ts         operation → allowed / needs approval / refused  (replaces the URL guard)
  source/
    provider.ts     SourceProvider interface
    github.ts       wraps today's GitHubClient (no behaviour change)
    gitlab.ts  bitbucket.ts  azure_devops.ts  gitea.ts (Gitea, Forgejo, Codeberg)
  deploy/
    provider.ts     DeployProvider interface
    render.ts  vercel.ts  railway.ts  heroku.ts  netlify.ts  digitalocean.ts  fly.ts  coolify.ts
  fakes/            one in-memory fake per provider for tests
supabase/functions/aro-connect/   connect, OAuth callback, list, test, disconnect
```

### 3.1 Identifying repositories and deploy targets

GitHub's `owner/name` isn't enough. GitLab has nested groups, Azure DevOps has organization/project/repository, and
GitLab, Gitea, Forgejo and Coolify can be self-hosted.

```ts
interface RepoRef {
  provider: 'github' | 'gitlab' | 'bitbucket' | 'azure_devops' | 'gitea' | 'forgejo' | 'codeberg';
  connectionId: string;   // which connected account
  host: string;           // github.com, gitlab.com, git.example.org, dev.azure.com
  namespace: string[];    // ['acme'] · ['acme', 'web', 'shop'] · ['contoso-org', 'Shop']
  name: string;
  id?: string;            // the provider's own id when it has one (GitLab project id, Azure repo GUID)
}
// Shown and stored as a key: "gitlab:gitlab.com/acme/web/shop"

interface TargetRef {
  provider: 'render' | 'vercel' | 'railway' | 'heroku' | 'netlify' | 'fly' | 'digitalocean' | 'coolify';
  connectionId: string;
  host?: string;          // Coolify instance URL
  scope?: string;         // team / workspace / project / environment where the provider has them
  id: string;             // service, project or app id
  name: string;
}
```

### 3.2 The source provider interface

```ts
interface SourceProvider {
  readonly id: RepoRef['provider'];
  capabilities(repo?: RepoRef): Promise<CapabilityReport>;          // see 3.4

  listRepos(opts: { query?: string; page?: number }): Promise<Page<RepoSummary>>;
  createRepo(opts: { namespace?: string[]; name: string; private: boolean; description?: string }): Promise<RepoSummary>;
  getRepo(repo: RepoRef): Promise<RepoInfo>;                        // default branch, visibility, archived, access level, protected branches
  isEmpty(repo: RepoRef): Promise<boolean>;
  initialize(repo: RepoRef, file: { path: string; content: string }, message: string): Promise<CommitRef>;

  branchHead(repo: RepoRef, branch: string): Promise<string | null>;
  createBranch(repo: RepoRef, branch: string, fromSha: string): Promise<void>;
  listTree(repo: RepoRef, ref: string): Promise<{ entries: TreeEntry[]; truncated: boolean }>;
  readFile(repo: RepoRef, path: string, ref: string): Promise<string | null>;
  searchCode?(repo: RepoRef, query: string, limit: number): Promise<SearchHit[]>;   // optional: not every host has it
  snapshot(repo: RepoRef, ref: string): Promise<SnapshotSource>;    // see 3.6

  commit(repo: RepoRef, branch: string, message: string, changes: FileChanges, expectedHead: string): Promise<CommitRef>;
  history(repo: RepoRef, ref: string, path?: string, limit?: number): Promise<CommitSummary[]>;
  getCommit(repo: RepoRef, sha: string): Promise<CommitDetail>;

  openChangeRequest(repo: RepoRef, head: string, base: string, title: string, body: string): Promise<ChangeRequestRef>;
  getChangeRequest?(repo: RepoRef, number: string): Promise<ChangeRequestInfo>;      // review comments, mergeable, checks

  ciRuns(repo: RepoRef, sha: string): Promise<CiRun[]>;            // check runs, pipelines, builds, commit statuses
  ciLog?(repo: RepoRef, run: CiRun, opts: { tailBytes: number }): Promise<string>;
}
```

Notes:

- `commit` always takes the branch head it expects, and never forces. A moved branch is a `conflict` error, which
  the agent handles the way it handles a moved branch today.
- "Change request" is the shared name. ARO's wording follows the provider: pull request on GitHub, Bitbucket,
  Azure DevOps and Gitea/Forgejo; merge request on GitLab.
- Merging (decided in Phase 1, see section 7) is an optional `mergeChangeRequest`: only ARO's own change request from
  the current session, only in a live session when the user asks, always after their approval, and refused while
  checks have failed or are still running. Never in background builds or from an @aro comment.

### 3.3 The deploy provider interface

```ts
interface DeployProvider {
  readonly id: TargetRef['provider'];
  capabilities(target?: TargetRef): Promise<CapabilityReport>;

  listTargets(opts: { query?: string }): Promise<TargetSummary[]>;
  getTarget(target: TargetRef): Promise<TargetInfo>;                // linked repo and branch, URLs, region, plan, last deploy
  createTarget?(opts: CreateTargetOptions): Promise<TargetSummary>; // e.g. a new Render web service from a repo

  deploy(target: TargetRef, source: DeploySource, opts: { environment: 'preview' | 'production' }): Promise<DeploymentRef>;
  getDeployment(target: TargetRef, id: string): Promise<DeploymentInfo>;            // normalized state + URL
  listDeployments(target: TargetRef, limit: number): Promise<DeploymentInfo[]>;
  buildLog(target: TargetRef, id: string, cursor?: string): Promise<LogChunk>;
  runtimeLog?(target: TargetRef, opts: { since: Date; limit: number }): Promise<LogChunk>;
  cancelDeployment?(target: TargetRef, id: string): Promise<void>;
  rollback?(target: TargetRef, toDeploymentId: string): Promise<DeploymentRef>;

  envVarNames(target: TargetRef): Promise<string[]>;               // names only: ARO never reads values
  setEnvVar?(target: TargetRef, name: string, value: string): Promise<void>;
}

type DeploySource =
  | { kind: 'linked_repo'; ref: string; sha?: string }   // the platform pulls from its own link to the repo
  | { kind: 'archive'; url: string; sha: string }        // ARO hands over a short-lived download link (Heroku builds, Vercel files)
  | { kind: 'image'; image: string };                    // a container image

type DeploymentState = 'queued' | 'building' | 'deploying' | 'live' | 'failed' | 'cancelled' | 'superseded';
```

A deployment counts as **live** only when the platform says so, and ARO also checks that the reported URL answers.
"Live" with a URL that doesn't answer is reported as such, not as success. That follows the existing honesty rule:
never claim a deployment succeeded when it didn't.

### 3.4 Capability checks

Two layers, so ARO never offers what a platform or account can't do:

1. **What the provider can do** (a fixed table in code, per provider and, for self-hosted ones, per version). For
   example: Bitbucket's code search, Gitea's CI log API, Railway deploying from a non-GitHub repository.
2. **What this account can do here**, checked live and cached for a few minutes: token scopes, the role on the
   repository (GitLab Developer or above, Azure DevOps Contribute), protected branches and branch policies, archived
   repositories, and the plan or team role on the deploy side.

```ts
type Capability =
  | 'repo.list' | 'repo.create' | 'repo.read' | 'code.search' | 'branch.create' | 'commit.push'
  | 'change_request.open' | 'change_request.read' | 'ci.read' | 'ci.logs'
  | 'deploy.list' | 'deploy.create_target' | 'deploy.trigger' | 'deploy.status' | 'deploy.build_logs'
  | 'deploy.runtime_logs' | 'deploy.cancel' | 'deploy.rollback' | 'env.read_names' | 'env.write';

interface CapabilityReport {
  [c: string]: { status: 'yes' | 'no' | 'unknown'; reason?: string; fix?: string };
  // e.g. 'commit.push': { status: 'no', reason: "Your role on acme/shop is Reporter", fix: 'Ask for Developer access.' }
}
```

How it is used:

- **The agent only gets tools for capabilities that are `yes` or `unknown`.** An `unknown` tool says so in its
  description, and a refusal at call time comes back as "not allowed", not as a broken build.
- **The system prompt lists what ARO can and can't do** with the connected accounts for this project, so it won't
  promise anything else.
- **The app shows the same report** on the connection screen ("Can push code ✓ · Can read CI logs ✗ — your token
  lacks `read_api`").
- **Background builds** check the capabilities they need before they start, the same way today's access check works.

### 3.5 Connections and credentials

One server-side table replaces tokens in Firestore:

```
aro_connections (id, user_id, provider, kind 'source'|'deploy', host, account_login, account_id,
                 auth 'oauth'|'token', scopes text[], sealed_credential, sealed_refresh, expires_at,
                 status 'ok'|'needs_reauth'|'revoked', created_at, last_used_at)
```

- Credentials are sealed with `secret_box.ts`, bound to the connection id. They never go back to the app or web;
  clients only see the login, host, scopes and status.
- **OAuth where the provider offers it** (GitHub, GitLab, Bitbucket, Azure DevOps via Microsoft Entra ID, Vercel
  integrations, Netlify, DigitalOcean, Heroku, Gitea/Forgejo/Codeberg). It runs through a new `aro-connect`
  function: start, then callback, with `state` and PKCE. Tokens are refreshed on the server.
- **Tokens where there is no third-party OAuth, or for self-hosted instances:** Render API keys, Railway tokens,
  Fly.io tokens, Coolify tokens, personal access tokens for self-managed GitLab, Gitea and Forgejo. For each one, the
  app says exactly which scopes to give.
- Disconnecting deletes the credential and revokes it where the provider allows.
- Background builds stop sealing a token per job and refer to the connection instead. The job-scoped rules still
  apply: the credential is only opened on the server for that user's job.
- **Migration for GitHub:** the app and web send the stored token to `aro-connect` once, then delete it from
  Firestore. Until every client is updated, the agent keeps accepting `githubToken` in the request, so GitHub keeps
  working throughout.

### 3.6 Getting code to the sandbox

Today the sandbox downloads GitHub's temporary tarball link, which needs no token. Elsewhere:

- GitLab (`/repository/archive.tar.gz`), Bitbucket (`/get/<ref>.tar.gz`) and Gitea/Forgejo (`/archive/<ref>.tar.gz`)
  need the token to download.
- Azure DevOps hands out a **zip** (`items?$format=zip`).

So `snapshot()` returns either a ready link (GitHub) or bytes. When it's bytes, the server downloads with the token,
puts the archive in private Supabase Storage, and gives the sandbox a signed link that lasts 10 minutes. The archive
is deleted after the run, and the sandbox still never sees a token. The snapshot reader gets zip support. The same
short-lived link serves deploy providers that build from an uploaded archive (Heroku builds, Vercel file deployments).

### 3.7 Permissions and approvals (replaces the URL guard)

Every action goes through `policy.ts` as a typed operation, at the interface rather than by URL. Each provider then
gets the same rules with no URL patterns to maintain. The existing GitHub URL guard stays as a second check for
GitHub.

| Operation | Rule |
|---|---|
| Read repositories, files, CI results, deploy status, logs | Allowed |
| Create or push to ARO's own `aro/…` branch | Allowed (as today), unless the commit is risky (below) |
| Push to the default or a protected branch | Needs approval (as today) and only in direct mode; never in background builds |
| Delete files; change CI, secrets, infrastructure, migrations or deploy configs | Needs approval (as today, with more file names) |
| Open a pull or merge request | Needs approval (as today) |
| Merge ARO's own pull or merge request | Live sessions only, when the user asks: checked first (no approval asked for a merge that would be refused), then approval, then checked again. Refused while checks fail or run. Never in background builds or @aro runs |
| Create a repository | Only when the user asks, with the name and visibility shown first |
| Create a deploy target (service, project, app) | Needs approval; shows plan and price where the provider gives one |
| Deploy a **preview** | Needs approval the first time per project; the user can allow previews from then on |
| Deploy to **production** | Needs approval every time |
| Roll back, cancel a deployment | Needs approval |
| Set or change an environment variable | Needs approval. Values come from the user, never from the model's own guesses; ARO only ever reads names |
| Delete repositories, branches that aren't ARO's, services; merge anything ARO didn't open; change settings, members or webhooks | Not offered |

Background builds can't do anything that needs approval without stopping to ask, which they already do.

### 3.8 Errors

```ts
class ProviderError extends Error {
  provider: string;
  kind: 'auth' | 'forbidden' | 'not_found' | 'conflict' | 'rate_limited' | 'unsupported' | 'invalid' | 'unavailable' | 'quota';
  status?: number;
  retryAfterSeconds?: number;
  fix?: string;   // what the user can do: "Reconnect GitLab", "Ask for Developer access", "Add a payment method on Render"
}
```

- Each adapter maps its own responses to these kinds. A GitLab 403 on a protected branch becomes `forbidden` with
  "main is protected on GitLab". An expired OAuth token is refreshed once, then becomes `auth`, and the connection
  is marked `needs_reauth`.
- Retries: `rate_limited` waits for `Retry-After`; `unavailable` (5xx, network) retries with backoff. Everything
  else is reported, not retried.
- `unsupported` is a normal answer, not a failure: "Bitbucket doesn't offer this", and the agent moves on.
- Error text and logs are scanned for the user's credentials, and any match is hidden before anything is saved or
  shown (as background builds already do).

### 3.9 Linking code to a deployment

```
aro_project_links (id, user_id, source_repo_key, source_connection_id, target jsonb, deploy_connection_id,
                   environment 'preview'|'production', branch, auto_preview boolean, last_deployment jsonb, created_at)
```

Whether a code host and a platform work together depends on the platform:

| Code on → deploy to | Platform pulls the repo itself | ARO sends the code | Not possible |
|---|---|---|---|
| Render | GitHub, GitLab, Bitbucket | — | Azure DevOps, Gitea/Forgejo (unless public; *to confirm*) |
| Vercel | GitHub, GitLab, Bitbucket | any host, via file deployment | — |
| Railway | GitHub | any host, via upload (CLI in the sandbox) or a container image (*to confirm: no public upload API*) | — |
| Heroku | GitHub (automatic deploys) | any host, via a build from the archive link | — |
| DigitalOcean App Platform | GitHub, GitLab, Bitbucket | container image | — |
| Netlify | GitHub, GitLab, Bitbucket, Azure DevOps | any host, via file deploy | — |
| Fly.io | — | builds the image in the sandbox with `flyctl` | — |
| Coolify | GitHub app, other hosts via deploy key | — | depends on the instance |

ARO picks the best route the link supports and says which one it used. When neither route works, it says so before
starting.

### 3.10 What ARO does with a deployment

A new job engine, `deploy.watch`, built on the existing jobs system (waiting, retries, cancellation, audit and usage
come for free):

1. Deploy (with approval as in 3.7) and save the deployment id.
2. Check the status until it's live, failed or cancelled, with backoff. The job waits between checks instead of
   holding a worker.
3. **Live:** check that the URL answers, then report the URL, the commit, and how long it took.
4. **Failed:** fetch the build log (the last part, with credentials hidden). Classify the failure: build or compile
   error, missing environment variable, wrong start command or port, out of memory, failing health check, or the
   platform itself. Then explain what went wrong in plain words.
5. **Propose a fix.** If the user agrees, ARO Code makes it on an `aro/…` branch (the normal agent, with its usual
   approvals), deploys a preview of that branch, and goes back to step 2. It is capped at 3 attempts, then it stops
   and reports. A missing environment variable is never "fixed" by inventing a value: ARO asks the user for it.

The agent gets matching tools: `list_deploy_targets`, `deploy`, `deployment_status`, `deployment_logs`, and
`ci_logs` on the source side.

---

## 4. Capability overview of the priority providers

From current public APIs (*to confirm* at the start of each phase):

| | GitHub | GitLab | Bitbucket Cloud | Azure DevOps Repos |
|---|---|---|---|---|
| Sign-in | OAuth / GitHub App; token | OAuth (gitlab.com and self-managed); personal, group or project token | OAuth; API tokens (app passwords are being retired) | Microsoft Entra ID OAuth; personal access token |
| List / create repositories | ✓ / ✓ | ✓ / ✓ (in a group with the right role) | ✓ / ✓ (in a workspace) | ✓ / ✓ (in a project) |
| One commit with many files | Git data API | Commits API (`actions`) | `src` endpoint (form upload) | Pushes API |
| Branch, change request | ✓, pull request | ✓, merge request | ✓, pull request | ✓, pull request (policies may require reviewers) |
| Code search | ✓ | Per project (wider search depends on the plan) | Workspace search where enabled | Only with the Code Search extension |
| CI results / logs | Check runs / Actions logs | Pipelines, jobs / job log | Pipelines, steps / step log; commit statuses | Builds / build logs; pull request statuses |
| Download for the sandbox | Signed tarball link | Archive with token | Archive with token | Zip with token |

| | Render | Vercel | Railway |
|---|---|---|---|
| API | REST | REST | GraphQL |
| Sign-in | API key (account-wide; no third-party OAuth, *to confirm*) | OAuth via an integration; access token (team-scoped) | Account, workspace or project token (OAuth *to confirm*) |
| Deploy / status / build logs | ✓ / ✓ / ✓ | ✓ / ✓ / ✓ (deployment events) | ✓ / ✓ / ✓ |
| Runtime logs | ✓ | ✓ (limited retention) | ✓ |
| Create a service from a repo | ✓ | ✓ (project) | ✓ (GitHub repos) |
| Previews | Preview environments | Every branch | PR environments |
| Rollback | ✓ | ✓ (promote an earlier deployment) | ✓ (redeploy an earlier one) |

An account-wide Render API key, for example, can reach every service in the account. The app has to say this
plainly when the user connects Render, and ARO still only acts on services the user linked to a project.

---

## 5. Phased plan

Each phase ends with every existing test passing, GitHub working as before, a contract-test run against each new
fake, docs, a deploy and a commit.

### Phase 0: Foundation, GitHub moved onto it (no new providers)

- `_shared/integrations/` with the types, `ProviderError`, capability reports, and the policy layer.
- A GitHub source adapter that wraps today's `GitHubClient` (no change in behaviour).
- The agent, background builds and access checks use `SourceProvider` instead of `GitHubClient`.
- `aro_connections` plus `aro-connect` (token connections first). The GitHub token moves off Firestore with the
  fallback from 3.5. The app and web get a **Connections** screen.
- The capability report feeds the agent's tools and prompt.
- `SENSITIVE_PATH` adds other providers' CI files and deploy configs.
- A contract test suite that any source adapter must pass, run first against the fake GitHub.

Exit: everything that works today still works; the token is no longer in Firestore; GitHub has a capability report.

**Built.** What is in the code now:

| Part | Where |
|---|---|
| Types, capability reports, `capabilityNotes`, labels | `supabase/functions/_shared/integrations/types.ts` |
| `ProviderError` (kinds, `transient`, `redact`) | `_shared/integrations/errors.ts` |
| Registry: every platform, GitHub available, the rest planned with their phase | `_shared/integrations/registry.ts` |
| `SourceProvider` and `SourceAccount` interfaces | `_shared/integrations/source/provider.ts` |
| GitHub adapter (`GitHubSource`, `GitHubAccount`, `githubRepoCapabilities`) | `_shared/integrations/source/github.ts` |
| Policy: commit and change-request confirmations, `SENSITIVE_PATH`, background write rules, deploy decisions | `_shared/integrations/policy.ts` |
| Background guard at the provider level (the GitHub URL guard stays underneath) | `_shared/integrations/guarded_source.ts` |
| Connections, sealed per connection, opened only for their owner | `_shared/integrations/connections.ts`, migration `20261222000000_aro_connections.sql` |
| `aro-connect`: `providers`, `list`, `connect`, `test`, `disconnect`, `capabilities`, `github_call` | `supabase/functions/aro-connect/` |
| Contract suite for any source adapter (run on the fake GitHub) | `supabase/functions/tests/source_contract.ts`, `tests/integrations_test.ts` |
| App: Connections screen, `ConnectClient`, GitHub calls through the server | `apps/mobile/lib/core/network/connect_client.dart`, `code_screen.dart` |
| Web: the same through `aro-connect` | `apps/web/src/lib/code.ts`, `RepoPicker.tsx` |

Notes on what was built:

- The interface is **bound to one repository** (`sourceFor(connection, owner, name)`), not a `RepoRef` on every
  call as sketched in 3.2. It kept the agent's tool code almost unchanged. Account calls (list, create) are on
  `SourceAccount`. Nothing in the agent uses `expectedHead` yet; a moved branch comes back as a `conflict` error.
- The agent takes `connectionId` (older apps still send `githubToken`, which keeps working). After it reads the
  repository it builds the capability report: tools whose capability is "no" are not offered, and the prompt lists
  what is "no" or "unknown" so the model never claims an action the connection can't do. An archived repository, or
  a token that can't push, is refused before the run with the reason and the fix.
- Background builds take `connection_id`. The job gets its own sealed copy of the key, linked to the connection, so
  disconnecting also removes it from running builds.
- `github_call` is the only way the app and web reach GitHub now. It allows a short list of calls (the account, its
  repositories, creating one, branches, @aro issues and comments, reading files, and adding a workflow file under
  `.github/workflows/`), refuses everything else before calling GitHub, and records each write in the audit log.
- The first time the app or web needs GitHub after the update, a token saved by an older version (Firestore
  `apiKeys.github`) is connected on the server and then cleared from Firestore.

### Phase 1: GitLab (built)

Built: GitLab on gitlab.com and on self-managed instances, with a personal access token (OAuth isn't needed yet:
a token works the same on both, and needs no app registration).

| Part | Where |
|---|---|
| Adapter: projects in nested groups, tree (paged), files, code search, commits API (create / update / delete chosen per file), history and diffs, merge requests, pipelines and their jobs, job logs (ANSI stripped), merge | `_shared/integrations/source/gitlab.ts` |
| Capabilities from the token's scopes (`api` vs `read_api`), the user's role (Developer or higher), archived projects and the default branch's protection | the same |
| Snapshots for the sandbox: GitLab's archive link needs the token, so ARO downloads it (45 MB at most), stores a private copy in Storage for 10 minutes, hands the sandbox a signed link, and deletes the copy when the run ends | `_shared/integrations/stash.ts` |
| Self-managed addresses: a public host name only (no IP addresses, ports, internal names); it must resolve to public addresses only; redirects are never followed | `hostProblem`, `resolvesPublic` in `connections.ts` |
| aro-connect: `connect` with `host`, `repos`, `create_repo` for any host; owners may be group paths | `aro-connect/handler.ts` |
| Agent: GitLab wording in the prompt (merge request), nested groups, direct push refused up front on a protected default branch | `aro-agent/handler.ts` |
| Merge with approval (both GitHub and GitLab): `merge_pull_request` tool | `aro-agent/tools.ts`, `policy.ts` (`reviewMerge`) |
| Background builds on GitLab: access checked through the provider, the host taken from the connection (never the request), the provider-level guard; merging always refused | `aro-jobs/handler.ts`, `code_engine.ts`, `guarded_source.ts` |
| App and web: GitHub and GitLab projects in one picker, "New repository on …" per host, a Connect GitLab form (address + token), the right connection per repository, merge request wording | `repo_picker.dart`, `code_screen.dart`, `RepoPicker.tsx`, `code.ts` |
| Tests: a fake GitLab (`_shared/fake_gitlab.ts`) passing the same contract suite as GitHub, plus GitLab's own cases, merging, self-managed addresses and a background build | `tests/gitlab_test.ts` |

Not yet: @aro on GitLab merge requests (Phase 6), the branch list for GitLab in the app (the default branch is used),
GitLab OAuth (only if people ask for it), and one real end-to-end check on a gitlab.com test project (needs a token).

Known limit: a self-managed address is checked when it is connected. If its DNS later changes to a private address,
the request still goes out from ARO's server (DNS rebinding). Supabase Edge Functions can't reach private networks,
which limits the harm; checking on every request is planned with the Phase 2 network work.

### Phase 1b: Your own services, Supabase and Firebase (built)

A third kind of connection, `service`. ARO reads the user's Supabase database and auth settings and Firebase
security rules, and with approval applies SQL, settings and rules. Every change is checked before the user is asked:
a rolled-back test run for SQL, Firebase's compiler for rules, a comparison with the live values for settings. The
user sees the whole SQL, the rules diff, or the old → new values. Changes happen only in live sessions (never in
background builds or from comments), are recorded in the activity log, and Firebase rules can be rolled back. See
[SERVICE_CONNECTIONS.md](SERVICE_CONNECTIONS.md).

### Phase 1c: One-tap Connect GitHub and @aro without a workflow file (built)

ARO's own GitHub App. The user taps Connect GitHub, picks repositories on GitHub and allows ARO: nothing to paste.
The user's key renews itself on the server. `@aro` in issues and pull requests arrives by webhook (`aro-github`), so
repositories need no workflow file or API key. In chat, ARO checks connections with `check_connection` and shows a
Connect card instead of asking for keys. Setup (once, by whoever runs the server) and details:
[GITHUB_APP.md](GITHUB_APP.md).

Next on the same path: one-tap sign-in for GitLab.com and Supabase (both offer OAuth apps), then Google sign-in for
Firebase (it needs Google's app verification; the key file stays as the fallback).

### Phase 2: Deployments with Render and Vercel

- The `DeployProvider` interface, deploy connections, `aro_project_links`, the `deploy.watch` engine, agent deploy
  tools, and the approval rules from 3.7.
- Render (API key) and Vercel (integration OAuth or token): list targets, link a project, deploy previews and
  production, status, build logs, URL check, report.
- This is the first cross-provider path: GitLab code deployed on Render or Vercel.

### Phase 3: Bitbucket and Azure DevOps

- Bitbucket Cloud: OAuth and API tokens, workspaces, `src` commits, pull requests, Pipelines logs, commit statuses.
  - *Built in December 2026 (ARO Connect phase F):* API tokens (`email:token`) and access tokens, workspaces, `src`
    commits, pull requests and merge with approval. OAuth, Pipelines logs and commit statuses are still to come.
- Azure DevOps: Entra ID OAuth and personal access tokens, organization/project/repository, the pushes API, pull
  requests with branch-policy checks, build logs, zip snapshots.

### Phase 4: Railway, and fixing failed deployments

- Railway (GraphQL with tokens): services, environments, deploy, status, logs. Code from GitHub-linked repositories
  is pulled by Railway; for other hosts, ARO uploads from the sandbox or uses an image (*to confirm*).
- The failure loop from 3.10 (step 5) across Render, Vercel and Railway: classify, explain, fix on a branch with
  approval, redeploy a preview, at most 3 attempts.

### Phase 5: Gitea, Forgejo, Codeberg, Heroku, DigitalOcean, Netlify

- One adapter for Gitea, Forgejo and Codeberg, with API version detection, because the API varies by version. CI
  logs only where the instance's API offers them.
- Heroku (builds from the archive link, so any code host works), DigitalOcean App Platform, Netlify.

### Phase 6: Fly.io, Coolify, and refinements

- Fly.io (image built in the sandbox with `flyctl`, Machines API for status and logs) and Coolify (self-hosted
  instances).
- Webhooks for CI and deploy status, instead of checking on a timer.
- A GitHub App option for short-lived, per-repository tokens.
- @aro mentions on GitLab merge requests (as today on GitHub).

---

## 6. What you would need to set up

- OAuth applications, each a one-time setup in the provider's console, with their client secrets stored only as
  Supabase secrets:
  - Phase 1c: ARO's GitHub App (done in two minutes from the `/github-app` page; tokens keep working:
    [GITHUB_APP.md](GITHUB_APP.md))
  - Phase 1: GitLab (not needed: tokens work on gitlab.com and self-managed GitLab)
  - Phase 2: Vercel (an integration)
  - Phase 3: Bitbucket and Microsoft Entra ID
- Test accounts or projects on each platform, for one real end-to-end check per phase. Free tiers are enough for
  GitLab, Bitbucket, Azure DevOps, Render, Vercel and Railway (*to confirm* current free tiers).

## 7. Decisions

Decided after Phase 0 (the owner asked for what works best for people):

1. **Merging: offered, with approval.** Only in a live session when the user asks, only ARO's own pull or merge
   request, refused while checks fail or are still running, and always after the user approves. Never in background
   builds or from @aro comments: those always leave the merge to a person.
2. **Self-managed GitLab: in Phase 1**, with a personal access token (a public address only). gitlab.com uses a token
   too, so OAuth isn't needed yet.
3. **Preview deploys (Phase 2): approve the first one per project**, with an "always allow previews here" choice;
   production asks every time.
