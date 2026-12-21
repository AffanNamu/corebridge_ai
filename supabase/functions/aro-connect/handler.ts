// aro-connect: the user's connected accounts on code hosts and deploy platforms
// (docs/DEVELOPER_PLATFORM_INTEGRATIONS.md). Credentials are checked, sealed and kept on the server; the app and web
// only ever see the account name, scopes and status.
//
// POST JSON { action, ... } (Firebase sign-in):
//   providers                                  → { providers, githubApp, githubAppUrl? }   every platform, whether it
//                                                can be connected yet, and whether one-tap Connect GitHub is set up
//
// GET (opened in a browser by GitHub, plain text answers):
//   /aro-connect/github/callback?code&state[&installation_id]   finishes Connect GitHub
//   /aro-connect/github/manifest                                 the app's manifest (JSON), for the setup page
//   /aro-connect/github/app-created?code                         after the app was created: its settings to save as
//                                                                Supabase secrets
//   list { kind? }                             → { connections }
//   connect { provider, token, host? }         → { connection, capabilities }
//                                                (Supabase: an access token; Firebase: the service account key JSON)
//   test { id }                                → { ok, connection }  (marks it "needs_reauth" when the platform refuses the key)
//   disconnect { id }                          → { removed }      (running builds that use it lose their copy too)
//   capabilities { id, repo?: {owner, name} }  → { capabilities }  what this connection can do (on that repository;
//                                                a GitLab owner may be a group path: group/subgroup)
//   repos { id, page? }                        → { repos }   repositories the user can push to, on any connected host
//   create_repo { id, name, private, description? } → { repo }  a new repository in the user's own account
//   projects { id }                            → { projects }  a service connection's projects (Supabase) or rules
//                                                releases (Firebase)
//   github_start                               → { url }  one-tap Connect GitHub: open url in a browser (GitHub asks which
//                                                repositories and to allow ARO, then comes back to /github/callback)
//   github_call { id, method, path, body? }    → { status, data } a short list of GitHub calls the app makes for the user
//                                                (repositories, branches, @aro issues and comments, the @aro workflow file)
//
// Tool servers (MCP, docs/ARO_CONNECT.md): kept here like accounts, address and headers sealed; tools pinned.
//   list { kind: 'mcp' }                       → { connections }
//   mcp_probe { server: {name, url, headers} } → { server, protocol, tools: [{ op, def_hash, cls, proposed, definition }] }
//                                                nothing saved: what ARO found and what it proposes for each tool
//   mcp_add { server, ops? }                   → { connection, ops, stale }  saves it; ops: the user's choices
//                                                [{ op, def_hash, enabled, cls }] (without them, ARO's proposals)
//   mcp_tools { id }                           → { connection, ops, error? }  reads the server's tools again; new and
//                                                changed tools wait for review
//   mcp_review { id, ops }                     → { ops, stale }  the user's choices; a choice for a version that changed
//                                                since it was loaded is not applied (stale)
//   test { id } on a tool server               → like mcp_tools
//   mcp_sign_in { server: {name, url} | id, catalog?, read_only? } → { url, expiresInSeconds, signInHost }  for servers that
//                                                want a sign-in (mcp_probe answers code "sign_in"): open url in a browser;
//                                                it comes back to /mcp/callback. Signing in again keeps the server and
//                                                the tools the user approved.
//   catalog                                    → { catalog, checks: { [id]: { state, checked_at, detail } } }  tool servers
//                                                whose addresses ARO has checked; state ok | changed | unreachable | unchecked
//   catalog_review (header x-aro-tick-token)   → the scheduler's daily look at every catalogue entry (no user)
//
// Web APIs (OpenAPI or GraphQL, docs/ARO_CONNECT.md phase D): kept like tool servers, kind 'api'.
//   list { kind: 'api' }                       → { connections, apis: [{ id, way, title, source_url, ops, auth }] }
//   api_import { source: { kind: 'openapi', url | text } | { kind: 'graphql', endpoint, text? }, auth? }
//                                              → { way, title, servers, auth, ops: [{ op, def_hash, cls, proposed,
//                                                definition }], total, warnings, max_ops, redirect_uri }  nothing saved
//   api_import { id, text? }                   → the same for a stored API, its operations marked (to change them)
//   api_add { name, source, base_url, auth: { type, in?, name?, value?, username?, password?, scheme?, client_id?,
//             client_secret? }, ops }          → { connection, ops, stale, signIn? }  ops: the user's ticks (at most 64);
//                                                with OAuth, signIn.url is opened in a browser
//   api_add { id, source?, auth?, ops }        → changes a stored API's operations (and sign-in, when given)
//   api_sign_in { id }                         → { url, expiresInSeconds, signInHost }  sign in again (OAuth APIs)
//   mcp_tools / test { id } on an API          → reads its description again; changed operations wait for review
//   templates                                  → { templates: [{ id, label, what, address, auth, docs, calls, bridge_command }] }
//                                                ready-made custom connectors for self-hosted tools (phase E)
//   api_import { source: { kind: 'custom', calls, via: 'cloud', base_url } | { kind: 'custom', calls, via: 'bridge',
//                service } }                   → the calls compiled, ARO's rating next to the user's pick of each,
//                                                and (via bridge) whether a computer offers the service
//   api_add { name, source: { kind: 'custom', … }, auth?, ops }  saves a custom connector; via bridge, no key here
//
// Official connectors and money (phase F):
//   official                                   → { official: [{ id, title, description, auth, key_help, ops }] }
//   api_import { source: { kind: 'official', provider } } → the operations ARO defines, with their fixed classes
//   api_add { name, source: { kind: 'official', provider }, auth: { type: 'bearer', value }, ops }  saves it; a class
//                                                can only be made stricter than ARO's
//   aws_setup                                  → { external_id, principal, trust_policy, read_policy, write_policy, steps }
//                                                503 until ARO's AWS principal is set up
//   api_add { name, source: { kind: 'official', provider: 'aws' }, aws: { role_arn, region }, ops }  connects AWS by
//                                                role; ARO assumes it once to check it before saving
//   spend_get                                  → { cap, spent_today, day, entries }  today's spending through ARO
//   spend_set { daily_usd: number | null }     → the same; a daily cap for financial calls (null removes it)
//   activity_get                               → { holds: [{ cls, until, calls, minutes }], limits }  unusual-activity holds
//   activity_resume { cls? }                   → the same after lifting the hold on that class (or all of them)
//
// GET (opened by sign-in servers and browsers):
//   /aro-connect/mcp/callback?code&state[&iss]  finishes a tool server sign-in (plain text page)
//   /aro-connect/oauth/client                  ARO's OAuth client metadata document (its client_id is this address)
//   /aro-connect/egress/check                  self-check of pinned egress: one GET to a fixed public address, at most once a minute

import type { Db } from '../_shared/db.ts';
import { dbFromEnv } from '../_shared/db.ts';
import type { VerifiedUser } from '../_shared/firebase-auth.ts';
import { CORS_HEADERS, errorResponse, jsonResponse } from '../_shared/http.ts';
import {
  listMcpConnections, parseChoices, probeServer, proposalOut, refreshMcpServer, reviewOps, saveMcpServer,
} from '../_shared/connect/mcp_store.ts';
import { McpAuthError, McpError, parseMcpServer, serverSecrets } from '../_shared/mcp.ts';
import { clientDocument, finishSignIn, revokeSignIn, SignInEnded, startSignIn } from '../_shared/connect/mcp_oauth.ts';
import {
  apiSignIn, clampStored, customImport, importApi, importOut, listApiInfo, parseSource, refreshApi, reimportApi, saveApi,
} from '../_shared/connect/api_store.ts';
import { officialList } from '../_shared/connect/official/index.ts';
import { awsSetup } from '../_shared/connect/official/aws.ts';
import { parseCap, SpendGuard } from '../_shared/connect/spend.ts';
import { ActivityGuard } from '../_shared/connect/activity.ts';
import { pinnedEgressAvailable } from '../_shared/connect/egress.ts';
import { guardedFetch } from '../_shared/connect/net.ts';
import { bridgeCommand, TEMPLATES } from '../_shared/connect/custom.ts';
import { catalogEntry, CATALOG } from '../_shared/connect/catalog.ts';
import { catalogBaseline, catalogChecks, reviewCatalog } from '../_shared/connect/catalog_review.ts';
import { dynamicAccess } from '../_shared/connect/dynamic.ts';
import {
  accountFor, hostProblem, isConnectionId, listConnections, openConnection, resolvesPublic, saveConnection, serviceAccountFor, sourceFor,
} from '../_shared/integrations/connections.ts';
import { FirebaseService, parseServiceAccount } from '../_shared/integrations/service/firebase.ts';
import { SupabaseService } from '../_shared/integrations/service/supabase.ts';
import type { RepoSummary } from '../_shared/integrations/source/provider.ts';
import { ProviderError, redact } from '../_shared/integrations/errors.ts';
import { PROVIDERS, providerInfo } from '../_shared/integrations/registry.ts';
import { appManifest, exchangeCode, githubAppConfig, userInstallations } from '../_shared/integrations/github_app.ts';
import { GitHubAccount } from '../_shared/integrations/source/github.ts';
import type { CapabilityReport } from '../_shared/integrations/types.ts';

/** A fixed public address for the egress self-check (Cloudflare's small trace page). */
const EGRESS_CHECK_URL = 'https://www.cloudflare.com/cdn-cgi/trace';

export interface ConnectDeps {
  verify: (req: Request) => Promise<VerifiedUser | null>;
  env?: (name: string) => string | undefined;
  db?: Db | null;
  fetchImpl?: typeof fetch;
  /** DNS lookups for self-managed addresses (tests pass a fake: DNS can't be resolved there). */
  resolveDns?: (host: string, type: 'A' | 'AAAA') => Promise<string[]>;
  /** Keeps work going after the response is sent (the catalogue review). Tests leave it out: the work is awaited. */
  background?: (p: Promise<unknown>) => void;
}

const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const SEG = '[A-Za-z0-9._-]{1,100}';
/** An owner: a user or organisation, or a GitLab group path (group/subgroup). */
const OWNER = /^[A-Za-z0-9._-]{1,100}(\/[A-Za-z0-9._-]{1,100}){0,19}$/;
const validOwner = (v: unknown) => typeof v === 'string' && OWNER.test(v) && v.split('/').every((s) => s !== '.' && s !== '..');

/** What the app and web show for a repository, the same for every host. */
function repoOut(r: RepoSummary) {
  return {
    provider: r.ref.provider, host: r.ref.host, owner: r.ref.namespace.join('/'), name: r.ref.name,
    defaultBranch: r.defaultBranch, private: r.private, canPush: r.canPush ?? null, description: r.description ?? null,
  };
}

/** The GitHub calls the app may make through ARO, and how each write is recorded. */
const GITHUB_CALLS: { method: string; path: RegExp; audit?: string }[] = [
  { method: 'GET', path: /^\/user$/ },
  { method: 'GET', path: /^\/user\/repos$/ },
  { method: 'POST', path: /^\/user\/repos$/, audit: 'repo.created' },
  { method: 'GET', path: new RegExp(`^/repos/${SEG}/${SEG}$`) },
  { method: 'GET', path: new RegExp(`^/repos/${SEG}/${SEG}/branches$`) },
  { method: 'GET', path: new RegExp(`^/repos/${SEG}/${SEG}/issues$`) },
  { method: 'POST', path: new RegExp(`^/repos/${SEG}/${SEG}/issues$`), audit: 'github.issue' },
  { method: 'GET', path: new RegExp(`^/repos/${SEG}/${SEG}/issues/\\d{1,9}/comments$`) },
  { method: 'POST', path: new RegExp(`^/repos/${SEG}/${SEG}/issues/\\d{1,9}/comments$`), audit: 'github.comment' },
  { method: 'GET', path: new RegExp(`^/repos/${SEG}/${SEG}/contents/[A-Za-z0-9._/-]{1,300}$`) },
  // Only workflow files (adding @aro to a repository), only when the user presses the button.
  { method: 'PUT', path: new RegExp(`^/repos/${SEG}/${SEG}/contents/\\.github/workflows/[A-Za-z0-9._-]{1,100}\\.ya?ml$`), audit: 'github.workflow_added' },
];

export async function handleRequest(req: Request, deps: ConnectDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS });
  if (req.method === 'GET') return await handleGet(req, deps);
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);
  let body: any;
  try {
    body = await req.json();
  } catch {
    return errorResponse('Invalid JSON body', 400);
  }
  if (body?.action === 'providers') {
    const app = githubAppConfig(deps.env ?? ((name: string) => Deno.env.get(name)));
    // githubAppUrl: where the user changes which repositories ARO's GitHub App may use (GitHub's own page).
    return jsonResponse({
      providers: PROVIDERS,
      githubApp: !!app,
      ...(app ? { githubAppUrl: `https://github.com/apps/${encodeURIComponent(app.slug)}/installations/new` } : {}),
    });
  }

  if (body?.action === 'catalog_review') return await catalogReview(req, deps);

  const user = await deps.verify(req);
  if (!user) return errorResponse('Unauthorized', 401);
  const uid = user.uid;
  const env = deps.env ?? ((name: string) => Deno.env.get(name));
  const db = deps.db === undefined ? dbFromEnv(env) : deps.db;
  if (!db) return errorResponse("Connections aren't set up on the server yet.", 503);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const audit = (action: string, target: string | null, detail: Record<string, unknown> = {}) =>
    db.rpc('aro_audit_add', { p_user: uid, p_actor: 'user', p_action: action, p_job: null, p_target: target, p_detail: detail })
      .catch((e) => console.error('audit failed:', e instanceof Error ? e.message : e));
  const open = async (id: unknown) => {
    if (!isConnectionId(id)) return null;
    return await openConnection(db, env, uid, id, fetchImpl);
  };
  let secret: string | undefined;
  let secrets: string[] = [];
  const net = { fetchImpl, resolve: deps.resolveDns };
  const dyn = dynamicAccess(env, uid);

  try {
    switch (body?.action) {
      case 'list': {
        if (body.kind === 'mcp') return jsonResponse({ connections: await listMcpConnections(db, uid) });
        if (body.kind === 'api') {
          const [connections, apis] = await Promise.all([listConnections(db, uid, 'api'), listApiInfo(db, uid)]);
          return jsonResponse({ connections, apis });
        }
        const kind = body.kind === 'source' || body.kind === 'deploy' || body.kind === 'service' ? body.kind : undefined;
        return jsonResponse({ connections: await listConnections(db, uid, kind) });
      }

      case 'mcp_probe': {
        const config = parseMcpServer(body.server);
        if (typeof config === 'string') return errorResponse(config, 400);
        if (!dyn.mcp(config.url)) return errorResponse(dyn.message, 403);
        secrets = serverSecrets(config);
        try {
          const { client, tools } = await probeServer(config, net);
          return jsonResponse({ server: client.serverInfo, protocol: client.protocol, tools: tools.map(proposalOut) });
        } catch (err) {
          // No key, and the server wants a sign-in: the app offers "Sign in" (mcp_sign_in).
          if (err instanceof McpAuthError && !Object.keys(config.headers).length) {
            return jsonResponse({ error: err.message, code: 'sign_in' }, 401);
          }
          return errorResponse(redact(err instanceof McpError ? err.message : "Couldn't connect to that tool server.", secrets), 502);
        }
      }

      case 'mcp_add': {
        const config = parseMcpServer(body.server);
        if (typeof config === 'string') return errorResponse(config, 400);
        if (!dyn.mcp(config.url)) return errorResponse(dyn.message, 403);
        secrets = serverSecrets(config);
        const choices = body.ops === undefined ? 'proposed' as const : parseChoices(body.ops);
        if (typeof choices === 'string' && choices !== 'proposed') return errorResponse(choices, 400);
        return jsonResponse(await saveMcpServer(db, env, uid, body.server, choices, net));
      }

      case 'catalog':
        return jsonResponse({ catalog: CATALOG, checks: await catalogChecks(db), dynamic: dyn.mode });

      case 'mcp_sign_in': {
        const entry = body.catalog === undefined ? null : catalogEntry(String(body.catalog));
        if (body.catalog !== undefined && (!entry || entry.auth !== 'oauth')) return errorResponse('Unknown tool server.', 400);
        let name = entry ? (typeof body.server?.name === 'string' && body.server.name.trim() ? body.server.name : entry.name) : body.server?.name;
        let url = entry ? entry.url : body.server?.url;
        if (body.id !== undefined) {
          // Signing in again to a stored server: its own name and address.
          const conn = isConnectionId(body.id) ? await open(body.id) : null;
          if (!conn || conn.provider !== 'mcp') return errorResponse('Tool server not found.', 404);
          name = conn.login;
          try {
            url = JSON.parse(conn.credential).url;
          } catch {
            return errorResponse('Tool server not found.', 404);
          }
        }
        if (body.id === undefined && !dyn.mcp(String(url ?? ''))) return errorResponse(dyn.message, 403);
        const scopes = entry && body.read_only === true ? entry.readScopes : undefined;
        if (body.read_only === true && !scopes) return errorResponse(`${entry?.label ?? 'This server'} has no read-only sign-in.`, 400);
        let issuer: string | null = null;
        if (entry && body.id === undefined) {
          const base = await catalogBaseline(db, entry.id);
          if (base.held) {
            return errorResponse(`ARO's daily check found that ${entry.label} changed where it sends sign-ins, so it's on hold until ARO has looked at it.`, 409);
          }
          issuer = base.issuer;
        }
        const out = await startSignIn(db, env, uid, { name, url, scopes, issuer }, net);
        await audit('connection.sign_in_started', `mcp:${new URL(String(url)).hostname}`, { read_only: !!scopes });
        return jsonResponse(out);
      }

      case 'mcp_tools': {
        if (!isConnectionId(body.id)) return errorResponse('Invalid id.', 400);
        const conn = await open(body.id);
        if (conn?.kind === 'api') return jsonResponse(await refreshApi(db, env, uid, conn, net));
        return jsonResponse(await refreshMcpServer(db, env, uid, body.id, net));
      }

      case 'api_import': {
        if (body.id !== undefined) {
          if (!isConnectionId(body.id)) return errorResponse('Invalid id.', 400);
          const text = typeof body.text === 'string' && body.text.trim() ? body.text : undefined;
          return jsonResponse(await reimportApi(db, env, uid, body.id, text, net));
        }
        const src = parseSource(body.source);
        if (typeof src === 'string') return errorResponse(src, 400);
        if (src.kind !== 'official' && !dyn.api()) return errorResponse(dyn.message, 403);
        if (src.kind === 'custom') return jsonResponse(await customImport(db, uid, src, env));
        if (src.kind === 'official') return jsonResponse({ ...importOut(await importApi(src, net), env), official: src.official });
        // A GraphQL endpoint may want the sign-in before it shows its schema: only a token or key header is used here.
        const headers: Record<string, string> = {};
        const a = body.auth;
        if (a?.type === 'bearer' && typeof a.value === 'string' && a.value.trim() && !/[\r\n]/.test(a.value)) headers.Authorization = `Bearer ${a.value.trim()}`;
        if (a?.type === 'api_key' && a.in !== 'query' && typeof a.name === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(a.name) && typeof a.value === 'string' && a.value.trim() && !/[\r\n]/.test(a.value)) {
          headers[a.name] = a.value.trim();
        }
        secrets = Object.values(headers);
        return jsonResponse(importOut(await importApi(src, net, headers), env));
      }

      case 'api_add': {
        if (body.id === undefined && body.source?.kind !== 'official' && !dyn.api()) return errorResponse(dyn.message, 403);
        const choices = parseChoices(body.ops);
        if (typeof choices === 'string') return errorResponse(choices, 400);
        const a = body.auth ?? {};
        secrets = [a.value, a.password, a.client_secret].filter((v): v is string => typeof v === 'string' && v.length >= 4);
        const out = await saveApi(db, env, uid, { id: body.id, name: body.name, source: body.source, base_url: body.base_url, auth: body.auth, ops: body.ops, aws: body.aws }, choices, net);
        await audit(body.id ? 'connection.api_changed' : 'connection.api_added', `api:${out.connection.host}`, {
          ops: out.ops.length, auth: out.connection.auth, way: body.source?.kind ?? null,
        });
        return jsonResponse(out);
      }

      case 'official':
        return jsonResponse({ official: officialList(env) });

      case 'aws_setup': {
        const setup = await awsSetup(env, uid);
        if (!setup) return errorResponse("ARO isn't set up for AWS yet: its AWS principal is missing.", 503);
        return jsonResponse(setup);
      }

      case 'spend_get':
        return jsonResponse(await new SpendGuard(db, uid).status());

      case 'spend_set': {
        const cap = parseCap(body.daily_usd ?? null);
        if (typeof cap === 'string') return errorResponse(cap, 400);
        await db.rpc('aro_spend_limit_set', { p_user: uid, p_daily: cap });
        await audit('spend.limit_set', 'spend', { daily_usd: cap });
        return jsonResponse(await new SpendGuard(db, uid).status());
      }

      case 'activity_get':
        return jsonResponse(await new ActivityGuard(db, uid).status());

      case 'activity_resume': {
        const cls = body.cls === undefined || body.cls === null ? null : body.cls;
        if (cls !== null && !['read', 'write', 'admin', 'destructive', 'financial'].includes(cls)) return errorResponse('Unknown kind of action.', 400);
        const guard = new ActivityGuard(db, uid);
        await guard.resume(cls);
        return jsonResponse(await guard.status());
      }

      case 'templates':
        return jsonResponse({
          templates: TEMPLATES.map((t) => ({ ...t, bridge_command: bridgeCommand(t.id, t.address, t.auth) })),
        });

      case 'api_sign_in': {
        if (!isConnectionId(body.id)) return errorResponse('Invalid id.', 400);
        const out = await apiSignIn(db, env, uid, body.id, net);
        await audit('connection.sign_in_started', `api:${body.id}`, {});
        return jsonResponse(out);
      }

      case 'mcp_review': {
        if (!isConnectionId(body.id)) return errorResponse('Invalid id.', 400);
        const choices = parseChoices(body.ops);
        if (typeof choices === 'string') return errorResponse(choices, 400);
        return jsonResponse(await reviewOps(db, uid, body.id, await clampStored(db, uid, body.id, choices)));
      }

      case 'connect': {
        const info = providerInfo(String(body.provider ?? ''));
        if (!info) return errorResponse('Unknown platform.', 400);
        if (info.status !== 'available') {
          return errorResponse(`ARO can't connect to ${info.label} yet. It is planned (phase ${info.phase}).`, 501);
        }
        if (info.kind === 'service') {
          let credential = typeof body.token === 'string' ? body.token.trim() : '';
          if (info.id === 'firebase') {
            if (credential.length > 10_000) return errorResponse('That is too large for a service account key.', 400);
            const key = parseServiceAccount(credential);
            if (typeof key === 'string') return errorResponse(key, 400);
            // Only what ARO needs is kept.
            credential = JSON.stringify({ type: 'service_account', ...key });
          } else if (credential.length < 10 || credential.length > 400 || /\s/.test(credential)) {
            return errorResponse('Paste the whole token.', 400);
          }
          secret = credential;
          const service = serviceAccountFor(info.id, credential, fetchImpl);
          let viewer;
          try {
            viewer = await service.viewer();
          } catch (err) {
            if (err instanceof ProviderError && (err.kind === 'auth' || err.kind === 'forbidden')) {
              return errorResponse(`${info.label} refused this ${info.id === 'firebase' ? 'key' : 'token'}. ${err.message}${err.fix ? ` ${err.fix}` : ''}`, 400);
            }
            throw err;
          }
          const connection = await saveConnection(db, env, uid, {
            provider: info.id, host: info.defaultHost!, auth: 'token', login: viewer.login, accountId: viewer.id, scopes: viewer.scopes, credential,
          });
          return jsonResponse({ connection, capabilities: service.capabilities() });
        }
        const host = typeof body.host === 'string' && body.host.trim() ? body.host.trim().toLowerCase() : info.defaultHost;
        if (!host || (!info.selfHosted && host !== info.defaultHost)) return errorResponse(`${info.label} is only at ${info.defaultHost}.`, 400);
        // A self-managed instance: a public address only, so a connection can't reach ARO's own network.
        if (host !== info.defaultHost) {
          const problem = hostProblem(host);
          if (problem) return errorResponse(problem, 400);
          if (!(await resolvesPublic(host, deps.resolveDns))) {
            return errorResponse(`${host} can't be reached from ARO's servers. Use the instance's public address.`, 400);
          }
        }
        const token = typeof body.token === 'string' ? body.token.trim() : '';
        if (token.length < 10 || token.length > 400 || /\s/.test(token)) return errorResponse('Paste the whole token.', 400);
        secret = token;
        const account = accountFor(info.id, token, fetchImpl, host);
        let viewer;
        try {
          viewer = await account.viewer();
        } catch (err) {
          if (err instanceof ProviderError && err.kind === 'auth') return errorResponse(`${info.label} refused this token. Check it and try again.`, 400);
          if (host !== info.defaultHost && !(err instanceof ProviderError && err.kind !== 'unavailable')) {
            return errorResponse(`ARO couldn't reach ${info.label} at ${host}. Check the address, and that the instance is reachable from the internet.`, 400);
          }
          throw err;
        }
        const connection = await saveConnection(db, env, uid, {
          provider: info.id, host, auth: 'token', login: viewer.login, accountId: viewer.id, scopes: viewer.scopes, credential: token,
        });
        return jsonResponse({ connection, capabilities: account.capabilities(viewer.scopes) });
      }

      case 'test': {
        const conn = await open(body.id);
        if (!conn) return errorResponse('Connection not found.', 404);
        secret = conn.credential;
        if (conn.kind === 'mcp') return jsonResponse(await refreshMcpServer(db, env, uid, conn.id, net));
        if (conn.kind === 'api') return jsonResponse(await refreshApi(db, env, uid, conn, net));
        try {
          const viewer = conn.kind === 'service'
            ? await serviceAccountFor(conn.provider, conn.credential, fetchImpl).viewer()
            : await accountFor(conn.provider, conn.credential, fetchImpl, conn.host).viewer();
          if (conn.status !== 'ok') await db.rpc('aro_connection_mark', { p_user: uid, p_id: conn.id, p_status: 'ok' });
          return jsonResponse({ ok: true, connection: { ...strip(conn), login: viewer.login, status: 'ok' } });
        } catch (err) {
          if (err instanceof ProviderError && err.kind === 'auth') {
            await db.rpc('aro_connection_mark', { p_user: uid, p_id: conn.id, p_status: 'needs_reauth' });
            return jsonResponse({ ok: false, connection: { ...strip(conn), status: 'needs_reauth' }, error: `${label(conn.provider)} refused the key. Connect again.` });
          }
          throw err;
        }
      }

      case 'disconnect': {
        if (!isConnectionId(body.id)) return errorResponse('Invalid id.', 400);
        // A tool server ARO signed in to: ask its sign-in server to forget ARO's tokens first (best effort).
        await revokeSignIn(db, env, uid, body.id, net).catch(() => false);
        return jsonResponse({ removed: (await db.rpc<boolean>('aro_connection_delete', { p_user: uid, p_id: body.id })) === true });
      }

      case 'capabilities': {
        const conn = await open(body.id);
        if (!conn) return errorResponse('Connection not found.', 404);
        secret = conn.credential;
        if (conn.kind === 'service') return jsonResponse({ capabilities: serviceAccountFor(conn.provider, conn.credential, fetchImpl).capabilities() });
        const capabilities: CapabilityReport = { ...accountFor(conn.provider, conn.credential, fetchImpl, conn.host).capabilities(conn.scopes) };
        const repo = body.repo;
        if (repo !== undefined) {
          if (!validOwner(repo?.owner) || !NAME.test(String(repo?.name ?? ''))) return errorResponse('Pick a repository.', 400);
          Object.assign(capabilities, await sourceFor(conn, repo.owner, repo.name, fetchImpl).capabilities());
        }
        return jsonResponse({ capabilities });
      }

      case 'repos': {
        const conn = await open(body.id);
        if (!conn) return errorResponse('Connection not found.', 404);
        if (conn.kind !== 'source') return errorResponse(`${label(conn.provider)} isn't a code host.`, 400);
        secret = conn.credential;
        const page = Number.isInteger(body.page) && body.page >= 1 && body.page <= 50 ? body.page : 1;
        try {
          const repos = await accountFor(conn.provider, conn.credential, fetchImpl, conn.host).listRepos({ page });
          return jsonResponse({ repos: repos.map(repoOut), page });
        } catch (err) {
          if (err instanceof ProviderError && err.kind === 'auth') {
            await db.rpc('aro_connection_mark', { p_user: uid, p_id: conn.id, p_status: 'needs_reauth' });
            return errorResponse(`${label(conn.provider)} refused the saved key. Connect again: Settings → Connections.`, 401);
          }
          throw err;
        }
      }

      case 'create_repo': {
        const name = String(body.name ?? '').trim();
        if (!NAME.test(name) || name === '.' || name === '..') return errorResponse('Use letters, numbers, dots, dashes or underscores for the name.', 400);
        const description = typeof body.description === 'string' ? body.description.trim().slice(0, 350) : undefined;
        const conn = await open(body.id);
        if (!conn) return errorResponse('Connection not found.', 404);
        if (conn.kind !== 'source') return errorResponse(`${label(conn.provider)} isn't a code host.`, 400);
        secret = conn.credential;
        const repo = await accountFor(conn.provider, conn.credential, fetchImpl, conn.host)
          .createRepo({ name, private: body.private !== false, ...(description ? { description } : {}) });
        const out = repoOut(repo);
        await audit('repo.created', `${conn.provider}:${out.host}/${out.owner}/${out.name}`, { private: out.private });
        return jsonResponse({ repo: out });
      }

      case 'projects': {
        const conn = await open(body.id);
        if (!conn) return errorResponse('Connection not found.', 404);
        if (conn.kind !== 'service') return errorResponse(`${label(conn.provider)} has repositories, not projects.`, 400);
        secret = conn.credential;
        try {
          if (conn.provider === 'supabase') return jsonResponse({ projects: await new SupabaseService(conn.credential, fetchImpl).projects() });
          const key = parseServiceAccount(conn.credential);
          if (typeof key === 'string') return errorResponse(key, 400);
          const fire = new FirebaseService(key, fetchImpl);
          return jsonResponse({ projects: [{ id: fire.project, name: fire.project, releases: (await fire.releases()).map((r) => r.id) }] });
        } catch (err) {
          if (err instanceof ProviderError && err.kind === 'auth') {
            await db.rpc('aro_connection_mark', { p_user: uid, p_id: conn.id, p_status: 'needs_reauth' });
            return errorResponse(`${label(conn.provider)} refused the saved key. Connect again: Settings → Connections.`, 401);
          }
          throw err;
        }
      }

      case 'github_start': {
        const app = githubAppConfig(env);
        if (!app) return errorResponse("One-tap Connect GitHub isn't set up on this server yet. Connect with a token instead.", 501);
        const state = await db.rpc<string>('aro_oauth_state_create', { p_user: uid, p_provider: 'github' });
        // Authorize first: GitHub then knows who it is, and an app installed earlier isn't installed twice.
        return jsonResponse({
          url: `https://github.com/login/oauth/authorize?${new URLSearchParams({ client_id: app.clientId, state, allow_signup: 'true' })}`,
          expiresInSeconds: 900,
        });
      }

      case 'github_call': {
        const method = String(body.method ?? 'GET').toUpperCase();
        const raw = String(body.path ?? '');
        const [path, query = ''] = raw.split('?', 2);
        const rule = GITHUB_CALLS.find((r) => r.method === method && r.path.test(path));
        if (!rule || path.includes('..') || (method !== 'GET' && query) || query.length > 500) {
          return errorResponse('ARO doesn\'t make that GitHub call for the app.', 403);
        }
        const payload = body.body === undefined ? undefined : JSON.stringify(body.body);
        if (payload && payload.length > 200_000) return errorResponse('That is too large.', 413);
        const conn = await open(body.id);
        if (!conn || conn.provider !== 'github') return errorResponse('Connect GitHub first.', 404);
        secret = conn.credential;
        const res = await fetchImpl(`https://api.github.com${path}${query ? `?${query}` : ''}`, {
          method,
          headers: {
            Authorization: `Bearer ${conn.credential}`,
            Accept: 'application/vnd.github+json',
            'X-GitHub-Api-Version': '2022-11-28',
            'User-Agent': 'aro-ai-agent',
            ...(payload ? { 'content-type': 'application/json' } : {}),
          },
          body: payload,
        });
        const text = await res.text().catch(() => '');
        let data: unknown = null;
        try {
          data = text ? JSON.parse(redact(text, [conn.credential])) : null;
        } catch {
          data = { message: redact(text, [conn.credential]).slice(0, 300) };
        }
        if (res.status === 401) await db.rpc('aro_connection_mark', { p_user: uid, p_id: conn.id, p_status: 'needs_reauth' });
        if (res.ok && rule.audit) {
          const target = rule.audit === 'repo.created' ? `github:${conn.login}/${String(body.body?.name ?? '')}` : path.replace(/^\/repos\//, 'github:');
          await audit(rule.audit, target, rule.audit === 'repo.created' ? { private: body.body?.private === true } : {});
        }
        return jsonResponse({ status: res.status, data });
      }

      default:
        return errorResponse('Unknown action.', 400);
    }
  } catch (err) {
    if (err instanceof ProviderError) {
      const status = err.kind === 'unsupported' ? 501 : err.kind === 'not_found' ? 404 : err.kind === 'forbidden' ? 403 : err.kind === 'unavailable' ? (err.status === 503 ? 503 : 502) : 400;
      return errorResponse(redact(err.message, [secret, ...secrets]) + (err.fix ? ` ${err.fix}` : ''), status);
    }
    console.error('aro-connect failed:', redact(err instanceof Error ? err.message : String(err), [secret, ...secrets]));
    return errorResponse('Something went wrong. Try again.', 500);
  }
}

const label = (id: string) => providerInfo(id)?.label ?? id;

function strip<T extends { credential?: string }>(c: T): Omit<T, 'credential'> {
  const { credential: _c, ...rest } = c;
  return rest;
}

// ------------------------------------------------------------------ browser pages (GitHub sends people here)

/** A plain-text page: Supabase serves function pages as text, and nothing on them needs more. */
function page(text: string, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(text.trim() + '\n', {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff', ...extra,
    },
  });
}

/** The scheduler's daily look at the catalogue (x-aro-tick-token, the same token as the jobs tick). */
async function catalogReview(req: Request, deps: ConnectDeps): Promise<Response> {
  const env = deps.env ?? ((name: string) => Deno.env.get(name));
  const db = deps.db === undefined ? dbFromEnv(env) : deps.db;
  if (!db) return errorResponse("Connections aren't set up on the server yet.", 503);
  const token = req.headers.get('x-aro-tick-token') ?? '';
  if (!token || !(await db.rpc<boolean>('aro_jobs_tick_ok', { p_token: token }).catch(() => false))) return errorResponse('Unauthorized', 401);
  const run = reviewCatalog(db, { fetchImpl: deps.fetchImpl ?? fetch, resolve: deps.resolveDns });
  if (deps.background) {
    deps.background(run.catch((e) => console.error('catalogue review failed:', e instanceof Error ? e.message : e)));
    return jsonResponse({ started: true, entries: CATALOG.length });
  }
  return jsonResponse({ states: await run });
}

async function handleGet(req: Request, deps: ConnectDeps): Promise<Response> {
  const url = new URL(req.url);
  const env = deps.env ?? ((name: string) => Deno.env.get(name));
  const fetchImpl = deps.fetchImpl ?? fetch;
  const route = url.pathname.replace(/\/+$/, '').split('/aro-connect').pop() ?? '';

  if (route === '/github/manifest') {
    const name = (url.searchParams.get('name') ?? 'ARO AI').trim().slice(0, 34) || 'ARO AI';
    return new Response(JSON.stringify(appManifest(env, name)), { headers: { ...CORS_HEADERS, 'content-type': 'application/json', 'cache-control': 'no-store' } });
  }

  if (route === '/github/app-created') {
    const code = url.searchParams.get('code') ?? '';
    if (!/^[A-Za-z0-9_-]{8,100}$/.test(code)) return page('No code. Start again from the ARO GitHub App setup page.', 400);
    const res = await fetchImpl(`https://api.github.com/app-manifests/${code}/conversions`, {
      method: 'POST', headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'aro-ai-agent' },
    }).catch(() => null);
    const app = res?.ok ? await res.json().catch(() => null) as any : null;
    if (!app?.id) return page('GitHub did not confirm the app (the link works once, for an hour). Start the setup again.', 400);
    return page(`
The GitHub App "${app.name}" was created: ${app.html_url}

Last step (only once): add these as Supabase secrets.
Supabase dashboard → your project → Edge Functions → Secrets → Add new secret, one per line below.
This page is shown once; GitHub won't show the private key or secrets again. Don't share them.

GITHUB_APP_ID=${app.id}
GITHUB_APP_SLUG=${app.slug}
GITHUB_APP_CLIENT_ID=${app.client_id}
GITHUB_APP_CLIENT_SECRET=${app.client_secret}
GITHUB_APP_WEBHOOK_SECRET=${app.webhook_secret}
GITHUB_APP_PRIVATE_KEY=${btoa(String(app.pem))}

(The private key is base64 so it fits on one line; ARO reads it either way.)
Then in ARO: Settings → Connections → Connect GitHub. It now opens GitHub instead of asking for a token.
`);
  }

  if (route === '/github/callback') return await githubCallback(url, deps, env, fetchImpl);
  if (route === '/oauth/client') {
    return new Response(JSON.stringify(clientDocument(env)), {
      headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' },
    });
  }
  if (route === '/mcp/callback') return await mcpCallback(url, deps, env, fetchImpl);
  if (route === '/egress/check') return await egressCheck(deps);
  return page('Not found.', 404);
}

/** The last egress self-check, kept for a minute so the check can't be used to make ARO send many requests. */
let lastEgressCheck: { at: number; body: Record<string, unknown> } | null = null;

/**
 * A self-check of pinned egress: one GET to a fixed public address, through the same path connectors use. Answers
 * only whether it worked (no body from the other side). Nothing about any user is involved.
 */
async function egressCheck(deps: ConnectDeps): Promise<Response> {
  const now = Date.now();
  if (!lastEgressCheck || now - lastEgressCheck.at > 60_000) {
    const pinned = !deps.fetchImpl && pinnedEgressAvailable();
    const started = Date.now();
    let body: Record<string, unknown>;
    try {
      const res = await guardedFetch(EGRESS_CHECK_URL, { signal: AbortSignal.timeout(10_000) }, { fetchImpl: deps.fetchImpl, resolve: deps.resolveDns });
      await res.body?.cancel().catch(() => {});
      body = { pinned, ok: res.ok, status: res.status, ms: Date.now() - started };
    } catch (err) {
      body = { pinned, ok: false, error: (err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').slice(0, 200), ms: Date.now() - started };
    }
    lastEgressCheck = { at: now, body };
  }
  return new Response(JSON.stringify({ ...lastEgressCheck.body, checked_at: new Date(lastEgressCheck.at).toISOString() }), {
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });
}

async function mcpCallback(url: URL, deps: ConnectDeps, env: (name: string) => string | undefined, fetchImpl: typeof fetch): Promise<Response> {
  const db = deps.db === undefined ? dbFromEnv(env) : deps.db;
  if (!db) return page("Connections aren't set up on the server yet.", 503);
  try {
    const done = await finishSignIn(db, env, url.searchParams, { fetchImpl, resolve: deps.resolveDns });
    if (done.api) {
      return page(`
Signed in to ${done.name}. ARO can now use the ${done.tools} operation${done.tools === 1 ? '' : 's'} you picked.

Go back to ARO. You can close this page.
`);
    }
    return page(`
Signed in to ${done.name}. ARO found ${done.tools} tool${done.tools === 1 ? '' : 's'}.

Go back to ARO and open Connected tools: choose which tools ARO may use. ARO won't use any until you do.
You can close this page.
`);
  } catch (err) {
    if (err instanceof SignInEnded) return page(err.message, 400);
    console.error('tool server sign-in failed:', err instanceof Error ? err.message : err);
    return page("Signing in didn't work. In ARO, try again.", 500);
  }
}

async function githubCallback(url: URL, deps: ConnectDeps, env: (name: string) => string | undefined, fetchImpl: typeof fetch): Promise<Response> {
  const app = githubAppConfig(env);
  if (!app) return page("Connect GitHub isn't set up on this ARO server yet.", 501);
  const code = url.searchParams.get('code') ?? '';
  const state = url.searchParams.get('state') ?? '';
  if (!state) {
    return page(url.searchParams.get('installation_id')
      ? 'ARO is installed on GitHub. To finish, open ARO and tap Connect GitHub (Settings → Connections).'
      : 'Open ARO and tap Connect GitHub to start.');
  }
  if (url.searchParams.get('error')) return page('GitHub sign-in was cancelled. Nothing was connected. You can close this page.');
  const db = deps.db === undefined ? dbFromEnv(env) : deps.db;
  if (!db) return page("Connections aren't set up on the server yet.", 503);
  const uid = await db.rpc<string | null>('aro_oauth_state_take', { p_state: state, p_provider: 'github' });
  if (!uid) return page('This link has expired or was already used. In ARO, tap Connect GitHub again.', 400);
  if (!/^[A-Za-z0-9_-]{4,100}$/.test(code)) return page('GitHub sent no sign-in code. In ARO, tap Connect GitHub again.', 400);

  let secret: string | undefined;
  try {
    const credential = await exchangeCode(app, code, fetchImpl);
    secret = credential.access;
    const viewer = await new GitHubAccount(credential.access, fetchImpl).viewer();
    const installs = await userInstallations(credential.access, fetchImpl);
    if (!installs.length) {
      // Allowed, but the app isn't on any account yet: choose the repositories now, then GitHub comes back here.
      const next = await db.rpc<string>('aro_oauth_state_create', { p_user: uid, p_provider: 'github' });
      return new Response(null, { status: 302, headers: { location: `https://github.com/apps/${app.slug}/installations/new?state=${encodeURIComponent(next)}`, 'cache-control': 'no-store' } });
    }
    await saveConnection(db, env, uid, {
      provider: 'github', host: 'github.com', auth: 'oauth', login: viewer.login, accountId: viewer.id, scopes: [], credential: JSON.stringify(credential),
    });
    const where = installs.map((i) => `${i.account} (${i.all ? 'all repositories' : 'the repositories you chose'})`).join(', ');
    return page(`
Connected to GitHub as @${viewer.login}.

ARO can work in: ${where}.
Go back to ARO: your repositories are listed at the top of any code chat.

To let ARO use more repositories (or fewer), or to remove it: https://github.com/apps/${app.slug}/installations/new
Tip: choose "All repositories" so the repositories ARO creates for you can be used straight away.
`);
  } catch (err) {
    const message = redact(err instanceof Error ? err.message : String(err), [secret]);
    console.error('github callback failed:', message);
    return page(`Connecting GitHub didn't work: ${message}\nIn ARO, tap Connect GitHub to try again.`, 400);
  }
}
