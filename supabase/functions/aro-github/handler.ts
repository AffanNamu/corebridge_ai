// aro-github: the webhook of ARO's GitHub App. "@aro …" in an issue, a pull request or a review → ARO works on it and
// replies there. Nothing to add to the repository: no workflow file and no API key. GitHub calls this function when
// the app is installed on the repository (one-tap Connect GitHub in the ARO app).
//
// Who ARO works for: the person who wrote the comment, found by their GitHub account among ARO's connections. They
// must be an owner, member or collaborator of the repository, and have connected the same GitHub account in ARO
// (their plan and limits apply). Everyone else gets a short reply saying how to connect.
//
// GitHub wants an answer within 10 seconds, so the work runs after the reply (EdgeRuntime.waitUntil). ARO works for
// up to about 100 seconds per round; a longer task hands itself on to a new round of this function (signed with the
// webhook secret), up to MAX_ROUNDS, and edits the same reply comment as it goes.

import type { Db } from '../_shared/db.ts';
import { dbFromEnv } from '../_shared/db.ts';
import { errorResponse, jsonResponse } from '../_shared/http.ts';
import type { AgentDeps } from '../aro-agent/handler.ts';
import { handleRequest as agentRequest } from '../aro-agent/handler.ts';
import { functionsBase, type GitHubAppConfig, githubAppConfig, installationToken, verifyWebhook } from '../_shared/integrations/github_app.ts';
import {
  absorb, buildMessage, extractRequest, findSession, type MentionEvent, newRun, readEvent, renderComment, type Run, skipReason, sseParser, TRIGGER,
} from './lib.ts';

export const MAX_ROUNDS = 4;
/** The self-hosted Action's workflow (integrations/github-action). */
export const WORKFLOW_PATH = '.github/workflows/aro.yml';
const MAX_BODY_BYTES = 2_000_000;
/** Each round's share of the function's time (Edge Functions stop at 150 s). */
const ROUND_BUDGET_MS = 100_000;
const CONTINUE_HEADER = 'x-aro-continue';
const CONTINUE_TTL_MS = 10 * 60_000;
/** The runtime stops a worker this long after it boots, whatever request it is serving (Supabase free plan: 150 s). */
const WORKER_WALL_MS = 150_000;
/** Kept free for the reply comment and the hand-on after ARO's round. */
const ROUND_MARGIN_MS = 20_000;

export interface WebhookDeps {
  env?: (name: string) => string | undefined;
  db?: Db | null;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** Runs work after the response (EdgeRuntime.waitUntil). Tests await it instead. */
  waitUntil?: (p: Promise<unknown>) => void;
  /** The agent (aro-agent's handler); tests pass a fake. */
  agent?: (req: Request, deps: AgentDeps) => Promise<Response>;
  /** Hands a long task on to a new round (a signed POST to this function); tests run it directly. */
  handOn?: (body: string, signature: string) => Promise<void>;
  /** When this worker started: a round never plans past the moment the runtime stops it. */
  bootedAt?: number;
}

/** A round handed on: everything the next round needs, signed so only this function can make one. */
interface Continuation {
  kind: 'continue';
  owner: string;
  repo: string;
  number: number;
  installationId: number;
  replyId: number;
  uid: string;
  round: number;
  ci: Record<string, unknown>;
  state: unknown;
  run: Run;
  expires: number;
}

// deno-lint-ignore no-explicit-any
type Json = any;

async function hmac(secret: string, text: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(text)));
  return `sha256=${[...mac].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
}

/** Hand-ons are signed with the webhook secret over a different prefix, so a GitHub delivery can never pass as one. */
const continuationSignature = (secret: string, body: string) => hmac(secret, `aro-continue\n${body}`);

/** GitHub's REST API with the installation's key. */
function githubClient(token: string, fetchImpl: typeof fetch, owner: string, repo: string) {
  const call = async (method: string, path: string, body?: unknown): Promise<Json> => {
    const res = await fetchImpl(`https://api.github.com${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'aro-ai-agent',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) throw new Error(`GitHub ${method} ${path.split('?')[0]}: ${res.status}`);
    return res.status === 204 ? null : await res.json();
  };
  return { call, repoPath: `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}` };
}

export async function handleWebhook(req: Request, deps: WebhookDeps = {}): Promise<Response> {
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);
  const env = deps.env ?? ((name: string) => Deno.env.get(name));
  const app = githubAppConfig(env);
  const secret = env('GITHUB_APP_WEBHOOK_SECRET') ?? '';
  if (!app || !secret) return errorResponse("ARO's GitHub App isn't set up on this server.", 503);
  const db = deps.db === undefined ? dbFromEnv(env) : deps.db;
  if (!db) return errorResponse('Database not configured.', 503);

  const raw = await req.text();
  if (raw.length > MAX_BODY_BYTES) return errorResponse('Too large', 413);
  const now = deps.now ?? Date.now;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const later = deps.waitUntil ?? ((p: Promise<unknown>) => void p);
  const work = {
    env, db, app, secret, fetchImpl, now, agent: deps.agent ?? agentRequest, handOn: deps.handOn ?? defaultHandOn(env, fetchImpl), bootedAt: deps.bootedAt,
  };

  // A round handed on by this function.
  const handedOn = req.headers.get(CONTINUE_HEADER);
  if (handedOn) {
    if (handedOn !== await continuationSignature(secret, raw)) return errorResponse('Unauthorized', 401);
    let cont: Continuation;
    try {
      cont = JSON.parse(raw);
    } catch {
      return errorResponse('Invalid body', 400);
    }
    if (cont.kind !== 'continue' || cont.expires < now()) return errorResponse('Expired', 410);
    if (!await db.rpc<boolean>('aro_github_delivery_claim', { p_id: `continue:${cont.installationId}:${cont.replyId}:${cont.round}` })) {
      return jsonResponse({ ok: true, repeat: true });
    }
    later(runRounds(work, cont).catch((e) => console.error('aro-github: round failed', e instanceof Error ? e.message : e)));
    return jsonResponse({ ok: true }, 202);
  }

  if (!await verifyWebhook(secret, raw, req.headers.get('x-hub-signature-256'))) return errorResponse('Unauthorized', 401);
  const name = req.headers.get('x-github-event') ?? '';
  if (name === 'ping') return jsonResponse({ ok: true, pong: true });
  let payload: Json;
  try {
    payload = JSON.parse(raw);
  } catch {
    return errorResponse('Invalid JSON', 400);
  }
  if (name === 'installation' || name === 'installation_repositories') return jsonResponse({ ok: true });

  const event = readEvent(name, payload);
  const skip = skipReason(event);
  if (skip) return jsonResponse({ ok: true, skipped: skip });
  const delivery = req.headers.get('x-github-delivery') ?? '';
  if (!delivery || !await db.rpc<boolean>('aro_github_delivery_claim', { p_id: `delivery:${delivery}` })) {
    return jsonResponse({ ok: true, repeat: true });
  }
  later(startRun(work, event!).catch((e) => console.error('aro-github: run failed', e instanceof Error ? e.message : e)));
  return jsonResponse({ ok: true, accepted: true }, 202);
}

interface Work {
  env: (name: string) => string | undefined;
  db: Db;
  app: GitHubAppConfig;
  secret: string;
  fetchImpl: typeof fetch;
  now: () => number;
  agent: (req: Request, deps: AgentDeps) => Promise<Response>;
  handOn: (body: string, signature: string) => Promise<void>;
  bootedAt?: number;
}

/** How long ARO may work in this round: its share, and never past the worker's end. */
export function roundBudget(now: number, bootedAt?: number): number {
  const left = bootedAt === undefined ? Infinity : bootedAt + WORKER_WALL_MS - ROUND_MARGIN_MS - now;
  return Math.max(20_000, Math.min(ROUND_BUDGET_MS, left));
}

function defaultHandOn(env: (name: string) => string | undefined, fetchImpl: typeof fetch) {
  return async (body: string, signature: string) => {
    const url = `${functionsBase(env)}/aro-github`;
    // Only the start of the next round is awaited: it answers 202 and works on after.
    const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', [CONTINUE_HEADER]: signature }, body });
    if (!res.ok) throw new Error(`hand-on failed: ${res.status}`);
  };
}

/** The first round: who asked, a "working on it" reply, then ARO. */
async function startRun(w: Work, event: MentionEvent): Promise<void> {
  const token = await installationToken(w.app, event.installationId, event.repo, w.fetchImpl);
  const gh = githubClient(token, w.fetchImpl, event.owner, event.repo);
  // The repository still has the @aro workflow (the self-hosted Action): it answers, so ARO doesn't answer twice.
  if (await gh.call('GET', `${gh.repoPath}/contents/${WORKFLOW_PATH}`).then(() => true, () => false)) return;
  const owner = await w.db.rpc<{ user_id: string; status: string } | null>('aro_connection_owner', {
    p_provider: 'github', p_host: 'github.com', p_account_id: String(event.author.id),
  });
  if (!owner?.user_id) {
    await gh.call('POST', `${gh.repoPath}/issues/${event.number}/comments`, {
      body: `**ARO** · @${event.author.login}, connect your GitHub account in ARO first, so ARO knows who is asking and uses your plan: ` +
        'open the ARO app → Code → Connect GitHub. Then mention `@aro` again.\n\n<sub>ARO AI</sub>',
    });
    return;
  }
  if (event.commentId && event.reactTo) {
    await gh.call('POST', `${gh.repoPath}/${event.reactTo}/${event.commentId}/reactions`, { content: 'eyes' }).catch(() => {});
  }
  const comments = await gh.call('GET', `${gh.repoPath}/issues/${event.number}/comments?per_page=100`).catch(() => []) as Json[];
  const sessionId = findSession(comments);
  const request = extractRequest(event.text);
  const message = buildMessage(event, request, comments, Boolean(sessionId));
  const ci: Record<string, unknown> = { source: event.isPullRequest ? 'pull_request' : 'issue', number: event.number };
  if (event.isPullRequest) {
    const pr = await gh.call('GET', `${gh.repoPath}/pulls/${event.number}`);
    // ARO pushes to a pull request's branch only when the branch is in this repository.
    if (pr?.head?.repo?.full_name === `${event.owner}/${event.repo}`) {
      ci.headBranch = pr.head.ref;
      ci.baseBranch = pr.base.ref;
    }
  }
  const reply = await gh.call('POST', `${gh.repoPath}/issues/${event.number}/comments`, { body: '**ARO** · 🛠️ Working on it…' });
  const cont: Continuation = {
    kind: 'continue', owner: event.owner, repo: event.repo, number: event.number, installationId: event.installationId, replyId: reply.id,
    uid: owner.user_id, round: 1, ci, state: null, run: newRun(), expires: 0,
  };
  await round(w, cont, token, sessionId ? { message, sessionId } : { message });
}

/** A round handed on: a fresh key (they last an hour, but rounds may wait), then ARO carries on. */
async function runRounds(w: Work, cont: Continuation): Promise<void> {
  const token = await installationToken(w.app, cont.installationId, cont.repo, w.fetchImpl);
  cont.run.question = null;
  await round(w, cont, token, { continue: true, state: cont.state });
}

async function round(w: Work, cont: Continuation, token: string, input: Record<string, unknown>): Promise<void> {
  const gh = githubClient(token, w.fetchImpl, cont.owner, cont.repo);
  const run = cont.run;
  let lastUpdate = w.now();
  try {
    const res = await w.agent(
      new Request('https://aro-github.local/aro-agent', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify({ provider: 'aro', githubToken: token, repo: { owner: cont.owner, name: cont.repo }, ci: cont.ci, ...input }),
      }),
      {
        verify: () => Promise.resolve({ uid: cont.uid }),
        db: w.db,
        fetchImpl: w.fetchImpl,
        now: w.now,
        env: (name) => name === 'AGENT_TIME_BUDGET_MS' ? String(roundBudget(w.now(), w.bootedAt)) : w.env(name),
      },
    );
    if (!res.ok || !res.body) {
      let msg = `${res.status}`;
      try {
        msg = (await res.json()).error ?? msg;
      } catch { /* not JSON */ }
      run.errors.push(msg);
      run.status = 'error';
    } else {
      run.status = null;
      const parse = sseParser((e) => {
        absorb(run, e);
        if (e.type === 'status' && w.now() - lastUpdate > 20_000) {
          lastUpdate = w.now();
          gh.call('PATCH', `${gh.repoPath}/issues/comments/${cont.replyId}`, { body: `**ARO** · 🛠️ Working on it…\n\n_${String(e.text).slice(0, 300)}_` })
            .catch(() => {});
        }
      });
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        parse(value);
      }
      run.status ??= 'error';
    }
  } catch (err) {
    run.errors.push(err instanceof Error ? err.message : String(err));
    run.status = 'error';
  }

  // Paused for time: hand on to a new round, and say so in the reply.
  if (run.status === 'paused' && run.state && cont.round < MAX_ROUNDS) {
    const next: Continuation = { ...cont, round: cont.round + 1, state: run.state, run, expires: w.now() + CONTINUE_TTL_MS };
    const body = JSON.stringify(next);
    try {
      await gh.call('PATCH', `${gh.repoPath}/issues/comments/${cont.replyId}`, {
        body: `**ARO** · 🛠️ Working on it… (round ${next.round} of ${MAX_ROUNDS})${run.texts.length ? `\n\n_${run.texts.at(-1)!.slice(0, 300)}_` : ''}`,
      }).catch(() => {});
      await w.handOn(body, await continuationSignature(w.secret, body));
      return;
    } catch (err) {
      run.errors.push(`Couldn't carry on automatically (${err instanceof Error ? err.message : err}).`);
    }
  }
  await gh.call('PATCH', `${gh.repoPath}/issues/comments/${cont.replyId}`, { body: renderComment(run, TRIGGER) });
}
