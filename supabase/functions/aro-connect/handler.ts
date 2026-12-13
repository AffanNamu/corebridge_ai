// aro-connect: the user's connected accounts on code hosts and deploy platforms
// (docs/DEVELOPER_PLATFORM_INTEGRATIONS.md). Credentials are checked, sealed and kept on the server; the app and web
// only ever see the account name, scopes and status.
//
// POST JSON { action, ... } (Firebase sign-in):
//   providers                                  → { providers }   every platform, and whether it can be connected yet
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
//   github_call { id, method, path, body? }    → { status, data } a short list of GitHub calls the app makes for the user
//                                                (repositories, branches, @aro issues and comments, the @aro workflow file)

import type { Db } from '../_shared/db.ts';
import { dbFromEnv } from '../_shared/db.ts';
import type { VerifiedUser } from '../_shared/firebase-auth.ts';
import { CORS_HEADERS, errorResponse, jsonResponse } from '../_shared/http.ts';
import {
  accountFor, hostProblem, isConnectionId, listConnections, openConnection, resolvesPublic, saveConnection, serviceAccountFor, sourceFor,
} from '../_shared/integrations/connections.ts';
import { FirebaseService, parseServiceAccount } from '../_shared/integrations/service/firebase.ts';
import { SupabaseService } from '../_shared/integrations/service/supabase.ts';
import type { RepoSummary } from '../_shared/integrations/source/provider.ts';
import { ProviderError, redact } from '../_shared/integrations/errors.ts';
import { PROVIDERS, providerInfo } from '../_shared/integrations/registry.ts';
import type { CapabilityReport } from '../_shared/integrations/types.ts';

export interface ConnectDeps {
  verify: (req: Request) => Promise<VerifiedUser | null>;
  env?: (name: string) => string | undefined;
  db?: Db | null;
  fetchImpl?: typeof fetch;
  /** DNS lookups for self-managed addresses (tests pass a fake: DNS can't be resolved there). */
  resolveDns?: (host: string, type: 'A' | 'AAAA') => Promise<string[]>;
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
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);
  let body: any;
  try {
    body = await req.json();
  } catch {
    return errorResponse('Invalid JSON body', 400);
  }
  if (body?.action === 'providers') return jsonResponse({ providers: PROVIDERS });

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
    return await openConnection(db, env, uid, id);
  };
  let secret: string | undefined;

  try {
    switch (body?.action) {
      case 'list': {
        const kind = body.kind === 'source' || body.kind === 'deploy' || body.kind === 'service' ? body.kind : undefined;
        return jsonResponse({ connections: await listConnections(db, uid, kind) });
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
      return errorResponse(redact(err.message, [secret]) + (err.fix ? ` ${err.fix}` : ''), status);
    }
    console.error('aro-connect failed:', redact(err instanceof Error ? err.message : String(err), [secret]));
    return errorResponse('Something went wrong. Try again.', 500);
  }
}

const label = (id: string) => providerInfo(id)?.label ?? id;

function strip<T extends { credential?: string }>(c: T): Omit<T, 'credential'> {
  const { credential: _c, ...rest } = c;
  return rest;
}
