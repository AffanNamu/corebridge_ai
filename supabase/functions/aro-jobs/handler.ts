// aro-jobs: background jobs (docs/ARO_PLATFORM_PLAN.md Phase 3).
//
// POST JSON { action, ... } with the user's Firebase ID token:
//   engines                                    → { engines }  (what can run as a job)
//   plan_get      { plan_id }                  → { plan }     (also nudges its jobs forward)
//   plan_approve  { plan_id }                  → { plan }     (reserves credits, starts the jobs)
//   plan_cancel   { plan_id }                  → { plan }
//   job_submit    { engine, title?, input, project_id?, conversation_id?, connection_id? }  → { plan }  (started at once;
//                 connection_id only for code.project: the job gets its own sealed copy of that connection's key, never
//                 stored in the job; older apps send github_token instead)
//   job_reply     { id, reply: { approve?, choice?, note?, resume?, answer?, key? } }  → { job }  (answers a job waiting for you)
//   audit_list    { job_id?, limit? }          → { entries }  (your audit log: builds, keys, answers, commits, blocks)
//
// job_submit, kit_submit and video_remake take an optional request_id (8-100 letters, digits, - or _): the same id
// again within 7 days returns the first result with replayed: true instead of starting (and charging) twice.
//   job_list      { conversation_id?, active?, limit? }  → { jobs }
//   job_get       { id }                       → { job }      (with its events)
//   job_cancel    { id }                       → { job }
//   browser_control { id, op: take | pause | give_back }  → { job }  (a browser task's control lock, platform stage 8:
//                 take: the user has the browser, ARO waits; pause: nobody acts; give_back: ARO carries on, reading the
//                 page again first. Browser tasks come back with control: { owner, since, inputs, changes })
//   browser_input { id, actions: [{ type: tap, x, y } | { type: text, text } | { type: key, key } | { type: scroll, dx?, dy }
//                 | { type: back }] }  → { frame?: { mime, data }, url?, title? }  (only while the user has control and the
//                 task waits; no actions: a fresh picture. Nothing typed is kept: _shared/browser/control.ts)
//   profile_get                                → { profile, version, updated_at }  (platform stage 9: the user's details for
//                 applications; used by a task only after the user agrees on that task)
//   profile_save  { profile, version }         → { profile, version, updated_at }  (the whole profile; version is the one
//                 edited: an older one answers 409 { conflict: true }. Documents must be files in the user's Library)
//   profile_delete                             → { deleted }
//   application_list { limit? }                → { applications }  (what application tasks did: submitted only when the
//                 site confirmed it)
//   application_update { id, status?, opportunity?, deadline?, notes? }  → { ok }
//   application_delete { id }                  → { deleted }
//   kit_submit    { kit: "release", input: { idea, style?, languages? } }  → { plan, project }  (started at once)
//   refresh_derived { asset_id }               → { plan }     (re-make what was made from an asset, with its current version)
//   video_remake  { asset_id, aspect }         → { plan }     (the same ARO video in another shape: 16:9, 9:16 or 1:1)
//   terms_get     { doc }                      → { doc: { id, title, version, format, body, accepted? } }  (no sign-in needed)
//   terms_accept  { doc, version, adult? }     → { accepted: { doc, version, accepted_at } }  (aro-ai-terms needs adult: true)
//
// A GPU service that cannot run (paused, or the RunPod balance under its floor) answers 503 { error, code: "service_paused",
// retry_after_s } before anything is charged (_shared/gpu_status.ts).
// Engines with terms (ARO 3D) answer 428 { error, code: "terms_required", doc, version, title } on job_submit and
// plan_approve until the user has accepted the current version (_shared/terms.ts).
//
// POST { action: "tick" } with header x-aro-tick-token (the scheduler, every minute):
//   fails jobs past their deadline, cancels jobs left waiting for an answer 14 days, then runs what is waiting
//   → { expired, ran }
//
// Jobs run inside this function, after the response, step by step with a
// lease (see runner.ts). Watching a plan (plan_get) or the tick moves them on.

import { aroEndpoints } from '../_shared/aro.ts';
import { gate, GateError, logUsage } from '../_shared/cost.ts';
import { isAdmin } from '../_shared/entitlements.ts';
import { hasFreeAccess } from '../_shared/free_access.ts';
import type { Db } from '../_shared/db.ts';
import { dbFromEnv } from '../_shared/db.ts';
import type { VerifiedUser } from '../_shared/firebase-auth.ts';
import { CORS_HEADERS, errorResponse, jsonResponse } from '../_shared/http.ts';
import { type JobContext, type JobEngine, LIVE_ENGINES } from './engines.ts';
import { BENCH_ENGINE_ID } from './bench_engine.ts';
import { freshPictures, plainState } from './proof.ts';
import { CODE_ENGINE_ID } from './code_engine.ts';
import { seal, secretKey } from '../_shared/secret_box.ts';
import { isConnectionId, openConnection, type OpenConnection, sourceFor } from '../_shared/integrations/connections.ts';
import { ProviderError } from '../_shared/integrations/errors.ts';
import { providerInfo } from '../_shared/integrations/registry.ts';
import { runJobs } from './runner.ts';
import { isIsoDate, looksSecret, parseProfile, profileParts } from '../_shared/profile/profile.ts';
import { remakeJob } from './video_engine.ts';
import { model3dFromEnv } from './model3d_engine.ts';
import { imageBest, imageFromEnv } from './image_engine.ts';
import { requestCountry, territoryProblem } from '../_shared/territory.ts';
import { ACCEPTABLE, legalDoc, serviceTermsNeeded, termsNeeded } from '../_shared/terms.ts';
import { pauseService, serviceProblem } from '../_shared/gpu_status.ts';
import { watchIsDue, watchModel } from '../_shared/model_watch.ts';
import { boardsFrom, sandboxConfigured } from '../_shared/sandbox.ts';
import { storageFromEnv } from '../_shared/storage.ts';
import { releaseKit, validateReleaseKit } from '../_shared/kits.ts';
import { clipsEnabled, clipsPlan } from '../_shared/clips.ts';
import { controlState, parseUserActions, sendUserInput, taskBrowser } from '../_shared/browser/control.ts';

const WORK_ACTIONS = new Set(['plan_approve', 'job_submit', 'job_reply', 'kit_submit', 'refresh_derived', 'video_remake']);

export interface JobsDeps {
  verify: (req: Request) => Promise<VerifiedUser | null>;
  env?: (name: string) => string | undefined;
  fetchImpl?: typeof fetch;
  db?: Db | null;
  /** Keeps work going after the response (EdgeRuntime.waitUntil); tests collect the promises. */
  background?: (p: Promise<unknown>) => void;
  engines?: Record<string, JobEngine>;
  /** Override the model endpoints (tests). */
  endpointsFor?: (engine: JobEngine) => ReturnType<typeof aroEndpoints>;
  /** The ARO 3D worker (tests pass a fake RunPod; null = none). */
  model3d?: import('./model3d_engine.ts').Model3dDeps | null;
  image?: import('./image_engine.ts').ImageDeps | null;
  /** File storage (tests pass a fake; null = none). */
  storage?: import('../_shared/storage.ts').StorageApi | null;
  now?: () => number;
  /** DNS for the network guard when Research reads from connected tools (tests pass a fake). */
  resolveDns?: import('../_shared/connect/net.ts').Resolver;
  /** When this worker started: the runtime stops a worker this long after it boots, whatever request it is serving. */
  bootedAt?: number;
  /** Ask for the current ARO AI terms (18 and older) before any use. The entry point turns it on; tests leave it off. */
  requireTerms?: boolean;
  /** Waiting for the browser's answer to a take-over input (tests pass a fake computer's clock). */
  sleep?: (ms: number) => Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** How long one invocation may run jobs (the free plan stops functions at 150 s). */
const DEFAULT_BUDGET_MS = 140_000;
/** The runtime stops a worker this long after it boots (Supabase free plan: 150 s). */
const DEFAULT_WORKER_WALL_MS = 150_000;
const ACTIVE = new Set(['queued', 'planning', 'running', 'processing', 'reviewing']);
const REQUEST_ID = /^[A-Za-z0-9_-]{8,100}$/;
/** Unfinished background builds a user may have, in total and on one repository. */
const MAX_BUILDS = 5;
const MAX_BUILDS_PER_REPO = 1;

class BadRequest extends Error {}

const APP_STATUS = ['submitted', 'unknown', 'not_submitted', 'failed', 'withdrawn'];
const APP_OPPORTUNITY = ['open', 'upcoming', 'closed', 'uncertain'];

/** What the user may change on an application record, checked; a reason when something is wrong. */
export function applicationPatch(body: Record<string, any>): Record<string, unknown> | string {
  const patch: Record<string, unknown> = {};
  if (body.status !== undefined) {
    if (!APP_STATUS.includes(body.status)) return `Status must be one of: ${APP_STATUS.join(', ')}.`;
    patch.status = body.status;
  }
  if (body.opportunity !== undefined) {
    if (!APP_OPPORTUNITY.includes(body.opportunity)) return `Opportunity must be one of: ${APP_OPPORTUNITY.join(', ')}.`;
    patch.opportunity = body.opportunity;
  }
  if (body.deadline !== undefined) {
    if (body.deadline === null || body.deadline === '') patch.deadline = null;
    else if (!isIsoDate(body.deadline)) {
      return 'Deadline must be a date (YYYY-MM-DD).';
    } else patch.deadline = body.deadline;
  }
  if (body.notes !== undefined) {
    if (body.notes !== null && (typeof body.notes !== 'string' || body.notes.length > 2000)) return 'Notes are up to 2,000 characters.';
    if (typeof body.notes === 'string' && looksSecret(body.notes)) return 'Notes look like they hold a card number, bank account or password: leave those out.';
    patch.notes = body.notes ?? null;
  }
  if (!Object.keys(patch).length) return 'Nothing to change.';
  return patch;
}

/** Checks the user's GitHub token can see and push to the repository before a background build starts. */
async function githubAccessProblem(token: string, owner: string, name: string, fetchImpl: typeof fetch): Promise<{ status: number; error: string } | null> {
  const res = await fetchImpl(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'aro-ai' },
  }).catch(() => null);
  if (!res) return { status: 502, error: "Couldn't reach GitHub. Try again." };
  if (res.status === 401) return { status: 401, error: 'Your GitHub token is invalid or expired. Connect GitHub again.' };
  if (res.status === 403 || res.status === 404) return { status: 404, error: `${owner}/${name} wasn't found, or your GitHub token can't see it.` };
  if (!res.ok) return { status: 502, error: `GitHub answered ${res.status}. Try again.` };
  const repo = await res.json().catch(() => ({}));
  if (repo.archived === true) return { status: 400, error: `${owner}/${name} is archived on GitHub, so ARO can't push to it.` };
  if (repo.permissions && repo.permissions.push !== true) {
    return { status: 403, error: `Your GitHub token can't push to ${owner}/${name}. Give it "Contents: Read and write" and "Pull requests: Read and write".` };
  }
  return null;
}

/** The same check for other code hosts, through the provider layer (GitLab: Developer access, not archived, api scope). */
async function sourceAccessProblem(conn: OpenConnection, owner: string, name: string, fetchImpl: typeof fetch): Promise<{ status: number; error: string } | null> {
  const label = providerInfo(conn.provider)?.label ?? conn.provider;
  try {
    const source = sourceFor(conn, owner, name, fetchImpl);
    const info = await source.getRepo();
    const push = (await source.capabilities(info))['commit.push'];
    if (info.canPush === false || push?.status === 'no') {
      return { status: 403, error: `ARO can't push to ${owner}/${name} on ${label}: ${push?.reason ?? 'no write access'}.${push?.fix ? ` ${push.fix}` : ''}` };
    }
    return null;
  } catch (err) {
    const status = err instanceof ProviderError ? err.status ?? 502 : 502;
    if (status === 401) return { status: 401, error: `Your ${label} token is invalid or expired. Connect ${label} again.` };
    if (status === 403 || status === 404) return { status: 404, error: `${owner}/${name} wasn't found, or your ${label} token can't see it.` };
    if (status === 400 || status === 501) return { status, error: (err as Error).message };
    return { status: 502, error: `Couldn't reach ${label}. Try again.` };
  }
}

/** ARO's endpoints for an engine, or none when ARO isn't reachable (engines that need it then fail with a clear message). */
function aroEndpointsOrNone(engine: JobEngine | undefined, env: (name: string) => string | undefined) {
  try {
    return aroEndpoints('text', engine?.aroModel ?? 'aro-1.5', env);
  } catch {
    return [];
  }
}

/** Browser tasks that haven't finished come back with who has their browser (the control lock). */
async function withControl(db: Db, uid: string, jobs: any[]): Promise<any[]> {
  return await Promise.all(jobs.map(async (job) => {
    const j = job ? { ...job, plain: plainState(job) } : job;
    if (j?.engine !== 'browser.task' || ['completed', 'failed', 'cancelled'].includes(j.state)) return j;
    return { ...j, control: await controlState(db, uid, j.id).catch(() => null) };
  }));
}

function result(out: any, status404 = ['Plan not found.', 'Job not found.']): Response {
  if (out && typeof out === 'object' && 'error' in out) return errorResponse(String(out.error), status404.includes(out.error) ? 404 : 400);
  return jsonResponse(out);
}

export async function handleRequest(req: Request, deps: JobsDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS });
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);
  let body: any;
  try {
    body = await req.clone().json();
  } catch {
    return errorResponse('Invalid JSON body', 400);
  }
  const env = deps.env ?? ((name: string) => Deno.env.get(name));
  const db = deps.db === undefined ? dbFromEnv(env) : deps.db;
  if (!db) return errorResponse("Background jobs aren't set up on the server yet.", 503);
  const engines = deps.engines ?? LIVE_ENGINES;
  const now = deps.now ?? Date.now;
  const budget = Number(env('ARO_JOBS_BUDGET_MS')) || DEFAULT_BUDGET_MS;
  const workerWall = Number(env('ARO_JOBS_WORKER_WALL_MS')) || DEFAULT_WORKER_WALL_MS;
  // Never plan past the moment the runtime stops this worker (it may have booted for an earlier request).
  const deadlineFrom = (started: number) => Math.min(started + budget, deps.bootedAt !== undefined ? deps.bootedAt + workerWall - 5_000 : Infinity);

  const model3dDeps = deps.model3d !== undefined ? deps.model3d ?? undefined : model3dFromEnv(env, deps.fetchImpl);
  const imageBestDeps = imageFromEnv(env, deps.fetchImpl, true);
  const imageDeps = deps.image !== undefined ? deps.image ?? undefined : imageFromEnv(env, deps.fetchImpl);
  /** Null when these engines' GPU services can take a job now, else a 503 to send back (nothing charged). */
  const gpuProblem = async (engineIds: string[]) => {
    const p = await serviceProblem(db, engineIds, { env, fetchImpl: deps.fetchImpl, runpodKey: model3dDeps?.key ?? imageDeps?.key, now });
    return p ? jsonResponse(p, 503) : null;
  };

  const runnerFor = (started: number) => ({
    db,
    engines,
    now,
    deadline: deadlineFrom(started),
    context: (job: { id: string; userId: string; engine: string }, timeLeft: () => number): JobContext => {
      const engine = engines[job.engine];
      return {
        endpoints: deps.endpointsFor ? deps.endpointsFor(engine) : aroEndpointsOrNone(engine, env),
        web: { env, fetchImpl: deps.fetchImpl },
        fetchImpl: deps.fetchImpl,
        sandbox: env('SANDBOX_URL')?.trim() && sandboxConfigured(env) ? { env, fetchImpl: deps.fetchImpl } : undefined,
        boards: boardsFrom(env, deps.fetchImpl),
        storage: deps.storage !== undefined ? deps.storage ?? undefined : storageFromEnv(env, deps.fetchImpl) ?? undefined,
        model3d: model3dDeps,
        image: imageDeps,
        imageBest: imageBestDeps,
        timeLeft,
        db,
        env,
        resolveDns: deps.resolveDns,
        onOutage: (service, reason, detail) => pauseService(db, env, deps.fetchImpl ?? fetch, service, reason, detail),
        onUsage: (u) => {
          logUsage(db, {
            traceId: job.id, userId: job.userId, surface: 'job', provider: 'aro', model: u.model, servedBy: u.servedBy,
            aroModel: engine?.aroModel ?? 'aro-1.5', usage: { input: u.input ?? 0, output: u.output ?? 0 }, latencyMs: u.latencyMs,
          }, env, deps.fetchImpl);
        },
      };
    },
  });
  /** Moves these jobs forward after the response (or right away in tests without background). */
  const kick = (jobs: { id: string; state: string }[]) => {
    const ids = jobs.filter((j) => ACTIVE.has(j.state)).map((j) => j.id);
    if (!ids.length || !deps.background) return;
    deps.background(runJobs(runnerFor(now()), ids, { thenAny: true }).catch((e) => console.error('job runner failed:', e)));
  };

  // ------------------------------------------------------- scheduled tick
  if (body?.action === 'tick') {
    const token = req.headers.get('x-aro-tick-token') ?? '';
    if (!(await db.rpc<boolean>('aro_jobs_tick_ok', { p_token: token }))) return errorResponse('Unauthorized', 401);
    const expired = await db.rpc<number>('aro_jobs_expire', {});
    await db.rpc<number>('aro_jobs_expire_waiting', {}).catch((e) => console.error('expire waiting failed:', e));
    // Every ten minutes: does ARO's own model server still take ARO's key, answer, and have money left? The owner is told, not the users.
    if (watchIsDue(now()) && deps.background) deps.background(watchModel(db, env, deps.fetchImpl).catch((e) => console.error('model watch failed:', e)));
    const ids = (await db.rpc<string[]>('aro_jobs_runnable', { p_limit: 5 })) ?? [];
    // The scheduler doesn't wait for the answer: run in the background and reply at once.
    if (deps.background) {
      if (ids.length) deps.background(runJobs(runnerFor(now()), ids, { thenAny: true }).catch((e) => console.error('job tick failed:', e)));
      return jsonResponse({ expired, started: ids.length });
    }
    const ran = await runJobs(runnerFor(now()), ids, { thenAny: true });
    return jsonResponse({ expired, ran });
  }

  // ------------------------------------------------------- terms (readable without signing in: the web page links to them)
  if (body?.action === 'terms_get') {
    const doc = legalDoc(body.doc);
    if (!doc) return errorResponse('No such document.', 404);
    const reader = req.headers.get('authorization') ? await deps.verify(req).catch(() => null) : null;
    const accepted = reader && ACCEPTABLE.has(doc.id)
      ? await db.rpc<boolean>('aro_terms_accepted', { p_user: reader.uid, p_doc: doc.id, p_version: doc.version })
      : undefined;
    return jsonResponse({ doc: { ...doc, ...(accepted === undefined ? {} : { accepted: accepted === true }) } });
  }

  const user = await deps.verify(req);
  if (!user) return errorResponse('Unauthorized', 401);
  const uid = user.uid;
  const uuid = (v: unknown, what: string) => {
    if (typeof v !== 'string' || !UUID.test(v)) throw new BadRequest(`Invalid ${what}.`);
    return v;
  };
  const requestId = (): string | null => {
    if (body?.request_id === undefined || body?.request_id === null) return null;
    if (typeof body.request_id !== 'string' || !REQUEST_ID.test(body.request_id)) throw new BadRequest('Invalid request_id.');
    return body.request_id;
  };
  const audit = (action: string, job: string | null, target: string | null, detail: Record<string, unknown> = {}) =>
    db.rpc('aro_audit_add', { p_user: uid, p_actor: 'user', p_action: action, p_job: job, p_target: target, p_detail: detail })
      .catch((e) => console.error('audit failed:', e instanceof Error ? e.message : e));

  // Actions that start or continue work need the current ARO AI terms (18 and older) accepted.
  if (deps.requireTerms && WORK_ACTIONS.has(body?.action)) {
    const needed = await serviceTermsNeeded(db, uid);
    if (needed) return jsonResponse(needed, 403);
  }

  try {
    switch (body?.action) {
      case 'engines':
        {
          // Admin tools (the model test bench) are listed for the admin only.
          // ARO Image 2.0 is offered only where its endpoint is set.
          const all = ((await db.rpc<any[]>('aro_engine_list', {})) ?? []).filter((e) => e?.id !== imageBest.id || imageBestDeps);
          return jsonResponse({ engines: isAdmin(uid, env) ? all : all.filter((e) => e?.studio !== 'admin') });
        }

      case 'plan_get': {
        const plan = await db.rpc<any>('aro_job_plan_get', { p_user: uid, p_plan: uuid(body.plan_id, 'plan id') });
        if (!plan) return errorResponse('Plan not found.', 404);
        kick(plan.jobs ?? []);
        if (Array.isArray(plan.jobs)) plan.jobs = await withControl(db, uid, plan.jobs);
        return jsonResponse({ plan });
      }
      case 'plan_approve': {
        const planId = uuid(body.plan_id, 'plan id');
        const country = requestCountry(req, body.country);
        const pending = await db.rpc<any>('aro_job_plan_get', { p_user: uid, p_plan: planId });
        const planEngines: string[] = (pending?.jobs ?? []).map((j: any) => String(j.engine));
        const where = planEngines.map((e) => territoryProblem(e, country)).find(Boolean);
        if (where) return errorResponse(where, 451);
        if (pending?.state === 'proposed') {
          const terms = await termsNeeded(db, uid, planEngines);
          if (terms) return jsonResponse(terms, 428);
          const busy = await gpuProblem(planEngines);
          if (busy) return busy;
        }
        const limits = await gate(db, uid, true, await hasFreeAccess(db, user, env));
        if (!limits.allowed) {
          return errorResponse(limits.reason === 'budget_exceeded'
            ? "ARO's daily budget is used up. Try again tomorrow."
            : `Too many requests. Try again in ${limits.retry_after_s ?? 60} seconds.`, 429);
        }
        const out = await db.rpc<any>('aro_job_plan_approve', { p_user: uid, p_plan: planId });
        if (out?.plan) kick(out.plan.jobs ?? []);
        return result(out);
      }
      case 'plan_cancel':
        return result(await db.rpc('aro_job_plan_cancel', { p_user: uid, p_plan: uuid(body.plan_id, 'plan id') }));

      case 'job_submit': {
        const engine = engines[String(body.engine ?? '')];
        if (!engine) throw new BadRequest('That kind of job is not available.');
        const key = requestId();
        if (engine.id === BENCH_ENGINE_ID && !isAdmin(uid, env)) return errorResponse('Only the ARO admin can run model tests.', 403);
        const input = body.input && typeof body.input === 'object' && !Array.isArray(body.input) ? body.input : {};
        if (JSON.stringify(input).length > (engine.maxInput ?? 20_000)) throw new BadRequest('The request is too long.');
        const problem = engine.validate(input);
        if (problem) throw new BadRequest(problem);
        const where = territoryProblem(engine.id, requestCountry(req, body.country));
        if (where) return errorResponse(where, 451);
        const terms = await termsNeeded(db, uid, [engine.id]);
        if (terms) return jsonResponse(terms, 428);
        const busy = await gpuProblem([engine.id]);
        if (busy) return busy;
        if (body.project_id) uuid(body.project_id, 'project id');
        // A background build works with the user's GitHub connection: the key is sealed again for this one job, never
        // in its input. Older apps send the token itself.
        const connectionId = isConnectionId(body.connection_id) ? body.connection_id : null;
        let githubToken = typeof body.github_token === 'string' ? body.github_token.trim() : '';
        let conn: OpenConnection | null = null;
        const secretsKey = engine.id === CODE_ENGINE_ID ? await secretKey(env) : null;
        if (engine.id === CODE_ENGINE_ID) {
          if (!secretsKey) return errorResponse("Background builds aren't set up on the server yet.", 503);
          if (connectionId) {
            conn = await openConnection(db, env, uid, connectionId, deps.fetchImpl ?? fetch);
            if (!conn) return errorResponse('That connection was removed. Connect again: Settings → Connections.', 404);
            const label = providerInfo(conn.provider)?.label ?? conn.provider;
            if (conn.provider !== 'github' && conn.provider !== 'gitlab') return errorResponse(`Background builds don't work with ${label} yet.`, 501);
            if (conn.status === 'needs_reauth') return errorResponse(`${label} refused the saved key. Connect ${label} again: Settings → Connections.`, 401);
            githubToken = conn.credential;
          }
          // The code host comes from the connection, never from the request (old apps without one: GitHub).
          if (input.repo && typeof input.repo === 'object') {
            input.repo = conn && conn.provider !== 'github'
              ? { owner: input.repo.owner, name: input.repo.name, provider: conn.provider, host: conn.host }
              : { owner: input.repo.owner, name: input.repo.name };
          }
          // Only GitLab has nested groups: a GitHub owner is one name.
          if (input.repo?.provider !== 'gitlab' && String(input.repo?.owner ?? '').includes('/')) throw new BadRequest('Pick a repository.');
          if (!githubToken || githubToken.length > 400 || /\s/.test(githubToken)) throw new BadRequest('Connect GitHub first: Settings → Connections.');
        }
        // The same request again (a double tap, a retry after a lost answer): the first result, nothing new started.
        const earlier = key ? await db.rpc<any>('aro_job_request_get', { p_user: uid, p_key: key }) : null;
        if (earlier) return jsonResponse({ plan: earlier, replayed: true });
        if (engine.id === CODE_ENGINE_ID) {
          const repo = `${input.repo.owner}/${input.repo.name}`;
          const active = await db.rpc<{ total: number; repo: number }>('aro_code_builds_active', { p_user: uid, p_repo: repo });
          if ((active?.repo ?? 0) >= MAX_BUILDS_PER_REPO) {
            return errorResponse(`A build is already working on ${repo}. Wait for it to finish, or stop it, before starting another.`, 409);
          }
          if ((active?.total ?? 0) >= MAX_BUILDS) return errorResponse(`You have ${MAX_BUILDS} builds going. Wait for one to finish.`, 429);
          // Permission check before anything is stored: the token can see the repository and push to it.
          const access = conn && conn.provider !== 'github'
            ? await sourceAccessProblem(conn, input.repo.owner, input.repo.name, deps.fetchImpl ?? fetch)
            : await githubAccessProblem(githubToken, input.repo.owner, input.repo.name, deps.fetchImpl ?? fetch);
          if (access) {
            if (access.status === 401 && connectionId) {
              await db.rpc('aro_connection_mark', { p_user: uid, p_id: connectionId, p_status: 'needs_reauth' }).catch(() => {});
            }
            return errorResponse(access.error, access.status);
          }
        }
        const limits = await gate(db, uid, true, await hasFreeAccess(db, user, env));
        if (!limits.allowed) return errorResponse('Too many requests right now. Try again in a minute.', 429);
        const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 200) : undefined;
        const out = await db.rpc<any>('aro_job_plan_create_once', {
          p_user: uid,
          p_key: key,
          p_plan: {
            title: title ?? 'Job', conversation_id: typeof body.conversation_id === 'string' ? body.conversation_id : null,
            project_id: body.project_id || null, jobs: [{ engine: engine.id, title, input }],
          },
          p_approve: true,
        });
        // Two copies of one request at the same moment: the database made one plan; the second copy only reports it.
        if (out?.replayed) return jsonResponse({ plan: out.plan, replayed: true });
        if (secretsKey && out?.plan) {
          const jobId = String(out.plan.jobs?.[0]?.id ?? '');
          const saved = jobId && await db.rpc<boolean>('aro_job_secret_put', {
            p_user: uid, p_job: jobId, p_connection: connectionId,
            // A GitHub App connection's token lasts hours, not a build: the job keeps a reference and opens the
            // connection (refreshed) each round. Disconnecting still ends the build's access.
            p_sealed: await seal(secretsKey, conn?.auth === 'oauth' ? `connection:${conn.id}` : githubToken, jobId),
          });
          if (!saved) {
            if (jobId) await db.rpc('aro_job_cancel', { p_user: uid, p_job: jobId }).catch(() => {});
            return errorResponse("Couldn't start the background build. Try again.", 500);
          }
          await audit('build.started', jobId, `${input.repo.owner}/${input.repo.name}`, {
            new_project: input.new_project === true, base_branch: input.base_branch ?? null, via: connectionId ? 'connection' : 'token',
          });
        }
        if (out?.plan) kick(out.plan.jobs ?? []);
        return result(out);
      }
      // Said to a job while it runs: the owner's exact words, read at its next round; no other job stops (docs/SEVERAL_JOBS.md).
      case 'job_note': {
        const text = typeof body.text === 'string' ? body.text.trim() : '';
        const pause = body.pause === true;
        if (!pause && (!text || text.length > 4000)) throw new BadRequest('Write what should change (4,000 characters at most).');
        const out = await db.rpc<any>('aro_job_note_add', {
          p_user: uid, p_job: uuid(body.id, 'job id'), p_body: pause ? 'Pause' : text, p_kind: pause ? 'pause' : 'note',
        });
        if (out?.error) return errorResponse(out.error, out.error === 'Job not found.' ? 404 : 409);
        kick([out.job]);
        return jsonResponse(out);
      }
      case 'job_accept': {
        const out = await db.rpc<any>('aro_job_accept', { p_user: uid, p_job: uuid(body.id, 'job id') });
        if (out?.error) return errorResponse(out.error, out.error === 'Job not found.' ? 404 : 409);
        return jsonResponse({ job: (await withControl(db, uid, [out.job]))[0] });
      }
      case 'job_reply': {
        const id = uuid(body.id, 'job id');
        const r = body.reply && typeof body.reply === 'object' && !Array.isArray(body.reply) ? body.reply : null;
        if (!r) throw new BadRequest('Send your answer as reply.');
        const reply: Record<string, unknown> = {};
        if (typeof r.approve === 'boolean') reply.approve = r.approve;
        if (typeof r.choice === 'string' && r.choice.trim()) reply.choice = r.choice.trim().slice(0, 2000);
        if (typeof r.note === 'string' && r.note.trim()) reply.note = r.note.trim().slice(0, 2000);
        // A browser task: "I've done it, carry on", a typed answer, and the key of the card being answered.
        if (r.resume === true) reply.resume = true;
        if (typeof r.answer === 'string' && r.answer.trim()) reply.answer = r.answer.trim().slice(0, 2000);
        // The profile card: which parts the user ticked (names only; the engine keeps those it offered).
        if (Array.isArray(r.parts) && r.parts.length <= 20 && r.parts.every((p: unknown) => typeof p === 'string' && /^[a-z]{2,20}$/.test(p))) reply.parts = r.parts;
        if (Object.keys(reply).length && typeof r.key === 'string' && /^[A-Za-z0-9-]{4,40}$/.test(r.key)) reply.key = r.key;
        if (!Object.keys(reply).length) throw new BadRequest('Send your answer as reply.');
        const out = await db.rpc<any>('aro_job_reply', { p_user: uid, p_job: id, p_reply: reply });
        if (out?.job) {
          await audit(typeof reply.approve === 'boolean' ? (reply.approve ? 'build.approved' : 'build.declined') : 'build.answered', id,
            typeof out.job.output?.waiting?.text === 'string' ? out.job.output.waiting.text : null,
            typeof reply.choice === 'string' ? { answer: String(reply.choice).slice(0, 200) } : reply.resume ? { resumed: true } : {});
          kick([out.job]);
        }
        return result(out, ['Job not found.']);
      }
      case 'kit_submit': {
        if (body.kit === 'clips') {
          // ARO Clips: shorts from a video in the Library (one job finds the moments, one job per short).
          const clipsKey = requestId();
          const earlierClips = clipsKey ? await db.rpc<any>('aro_job_request_get', { p_user: uid, p_key: clipsKey }) : null;
          if (earlierClips) return jsonResponse({ plan: earlierClips, replayed: true });
          const input = body.input && typeof body.input === 'object' && !Array.isArray(body.input) ? body.input : {};
          if (JSON.stringify(input).length > 5_000) throw new BadRequest('The request is too long.');
          if (!clipsEnabled(env)) throw new BadRequest('ARO Clips is not available right now.');
          for (const id of ['video.clips', 'video.clip']) if (!engines[id]) throw new BadRequest('ARO Clips is not available right now.');
          const asset = await db.rpc<any>('aro_asset_get', { p_user: uid, p_id: uuid(input.asset_id, 'video id') });
          const plan = clipsPlan(asset, input, crypto.randomUUID());
          if (typeof plan === 'string') return errorResponse(plan, plan === 'Video not found.' ? 404 : 400);
          const where = territoryProblem('video.clips', requestCountry(req, body.country));
          if (where) return errorResponse(where, 451);
          const terms = await termsNeeded(db, uid, ['video.clips', 'video.clip']);
          if (terms) return jsonResponse(terms, 428);
          const limits = await gate(db, uid, true, await hasFreeAccess(db, user, env));
          if (!limits.allowed) return errorResponse('Too many requests right now. Try again in a minute.', 429);
          const out = await db.rpc<any>('aro_job_plan_create_once', {
            p_user: uid,
            p_key: clipsKey,
            p_plan: { title: plan.title, summary: plan.summary, notes: plan.notes, jobs: plan.jobs, project_id: asset.project_id ?? null,
              conversation_id: typeof body.conversation_id === 'string' ? body.conversation_id : null },
            p_approve: body.approve !== false,
          });
          if (out?.plan && body.approve !== false) kick(out.plan.jobs ?? []);
          return result(out);
        }
        // Release Kit: a new project holds everything it makes.
        if (body.kit !== 'release') throw new BadRequest('Unknown kit.');
        const kitKey = requestId();
        const earlierKit = kitKey ? await db.rpc<any>('aro_job_request_get', { p_user: uid, p_key: kitKey }) : null;
        if (earlierKit) return jsonResponse({ plan: earlierKit, project: earlierKit.project_id ? { id: earlierKit.project_id } : null, replayed: true });
        const input = body.input && typeof body.input === 'object' ? body.input : {};
        const problem = validateReleaseKit(input);
        if (problem) throw new BadRequest(problem);
        const limits = await gate(db, uid, true, await hasFreeAccess(db, user, env));
        if (!limits.allowed) return errorResponse('Too many requests right now. Try again in a minute.', 429);
        const kit = releaseKit(input);
        const project = await db.rpc<any>('aro_project_save', {
          p_user: uid, p_id: null, p_name: kit.title.replace(/^Release Kit: /, 'Release: ').slice(0, 120), p_description: input.idea.trim().slice(0, 2000), p_legacy_id: null,
        });
        if (project?.error) throw new BadRequest(project.error);
        const out = await db.rpc<any>('aro_job_plan_create_once', {
          p_user: uid,
          p_key: kitKey,
          p_plan: { title: kit.title, summary: kit.summary, notes: kit.notes, jobs: kit.jobs, project_id: project.project.id,
            conversation_id: typeof body.conversation_id === 'string' ? body.conversation_id : null },
          p_approve: true,
        });
        if (out?.replayed) {
          // A copy of this request got there first: drop the empty project this copy made and report the first one.
          await db.rpc('aro_project_delete', { p_user: uid, p_id: project.project.id }).catch(() => {});
          return jsonResponse({ ...out, project: out.plan.project_id ? { id: out.plan.project_id } : null });
        }
        if (out?.plan) kick(out.plan.jobs ?? []);
        return result(out?.plan ? { ...out, project: project.project } : out);
      }
      case 'refresh_derived': {
        const limits = await gate(db, uid, true, await hasFreeAccess(db, user, env));
        if (!limits.allowed) return errorResponse('Too many requests right now. Try again in a minute.', 429);
        const out = await db.rpc<any>('aro_job_refresh_derived', { p_user: uid, p_asset: uuid(body.asset_id, 'asset id') });
        if (out?.plan) kick(out.plan.jobs ?? []);
        return result(out, ['Asset not found.']);
      }
      case 'video_remake': {
        const asset = await db.rpc<any>('aro_asset_get', { p_user: uid, p_id: uuid(body.asset_id, 'asset id') });
        if (!asset) return errorResponse('Video not found.', 404);
        const job = remakeJob(asset, String(body.aspect ?? ''));
        if (typeof job === 'string') throw new BadRequest(job);
        const engine = engines['video.motion'];
        if (!engine) throw new BadRequest('Video rendering is not available right now.');
        const problem = engine.validate(job.input);
        if (problem) throw new BadRequest(problem);
        const limits = await gate(db, uid, true, await hasFreeAccess(db, user, env));
        if (!limits.allowed) return errorResponse('Too many requests right now. Try again in a minute.', 429);
        const out = await db.rpc<any>('aro_job_plan_create_once', {
          p_user: uid,
          p_key: requestId(),
          p_plan: {
            title: job.title, project_id: asset.project_id ?? null,
            conversation_id: typeof body.conversation_id === 'string' ? body.conversation_id : null,
            jobs: [{ engine: engine.id, title: job.title, input: job.input }],
          },
          p_approve: true,
        });
        if (out?.plan) kick(out.plan.jobs ?? []);
        return result(out);
      }
      case 'terms_accept': {
        const doc = legalDoc(body.doc);
        if (!doc || !ACCEPTABLE.has(doc.id)) throw new BadRequest('No such document.');
        if (body.version !== doc.version) {
          return jsonResponse({ error: 'These terms have changed. Read the new version.', code: 'terms_changed', doc: doc.id, version: doc.version }, 409);
        }
        // ARO AI is for adults only: accepting its terms needs the "I am 18 or older" box ticked.
        if (doc.id === 'aro-ai-terms' && body.adult !== true) {
          return jsonResponse({ error: 'ARO AI is only for people 18 and older. Confirm that you are 18 or older to continue.', code: 'adult_required' }, 400);
        }
        const accepted = await db.rpc('aro_terms_accept', {
          p_user: uid, p_doc: doc.id, p_version: doc.version, p_country: requestCountry(req, body.country) ?? null,
        });
        return jsonResponse({ accepted });
      }
      case 'job_list': {
        const filter: Record<string, unknown> = {};
        if (typeof body.conversation_id === 'string' && body.conversation_id) filter.conversation_id = body.conversation_id;
        if (body.active === true) filter.active = true;
        if (Number.isInteger(body.limit)) filter.limit = body.limit;
        if (typeof body.engine === 'string' && /^[a-z0-9.]{1,40}$/.test(body.engine)) filter.engine = body.engine;
        const jobs = await db.rpc<any[]>('aro_job_list', { p_user: uid, p_filter: filter });
        kick((jobs ?? []).slice(0, 5));
        return jsonResponse({ jobs: await withControl(db, uid, jobs ?? []) });
      }
      case 'job_get': {
        const job = await db.rpc<any>('aro_job_get', { p_user: uid, p_job: uuid(body.id, 'job id') });
        if (!job) return errorResponse('Job not found.', 404);
        kick([job]);
        // A finished build's pictures: links live 7 days, so they are signed again when it is opened.
        const storage = job.engine === CODE_ENGINE_ID && job.state === 'completed' && job.output?.pictures?.length
          ? (deps.storage !== undefined ? deps.storage : storageFromEnv(env, deps.fetchImpl)) : null;
        if (storage) {
          const pictures = await freshPictures(storage, uid, job.id, job.output.pictures).catch(() => []);
          if (pictures.length) job.output = { ...job.output, pictures };
        }
        return jsonResponse({ job: (await withControl(db, uid, [job]))[0] });
      }
      case 'job_cancel': {
        const id = uuid(body.id, 'job id');
        const out = await db.rpc<any>('aro_job_cancel', { p_user: uid, p_job: id });
        if (out?.job) await audit('job.cancelled', id, out.job.title ?? null, { engine: out.job.engine ?? null });
        return result(out);
      }
      case 'browser_control': {
        const id = uuid(body.id, 'job id');
        const owner = body.op === 'take' ? 'user' : body.op === 'pause' ? 'paused' : body.op === 'give_back' ? 'aro' : null;
        if (!owner) throw new BadRequest('Use take, pause or give_back.');
        const set = await db.rpc<any>('aro_browser_control_set', { p_user: uid, p_job: id, p_owner: owner });
        if (set?.error) return errorResponse(set.error, set.error === 'Browser task not found.' ? 404 : 409);
        if (set.before !== owner) {
          await audit(owner === 'user' ? 'browser.control_taken' : owner === 'paused' ? 'browser.paused' : 'browser.control_returned', id, null,
            owner === 'aro' ? { inputs: Number(set.inputs) || 0 } : {});
        }
        let job = await db.rpc<any>('aro_job_get', { p_user: uid, p_job: id });
        // Giving back (or carrying on) wakes a waiting task: it reads the page again before it chooses.
        if (owner === 'aro' && set.before !== 'aro' && job?.state === 'waiting_for_user_approval') {
          const key = job.output?.waiting?.key;
          const reply = { resume: true, handback: true, inputs: Number(set.inputs) || 0, ...(typeof key === 'string' ? { key } : {}) };
          const out = await db.rpc<any>('aro_job_reply', { p_user: uid, p_job: id, p_reply: reply });
          if (out?.job) job = out.job;
          kick([job]);
        }
        return jsonResponse({ job: (await withControl(db, uid, [job]))[0] });
      }
      case 'browser_input': {
        const id = uuid(body.id, 'job id');
        const actions = parseUserActions(body.actions);
        if (typeof actions === 'string') throw new BadRequest(actions);
        const ok = await db.rpc<any>('aro_browser_control_input', { p_user: uid, p_job: id, p_count: actions.length > 0 });
        if (ok?.error) return errorResponse(ok.error, ok.error === 'Browser task not found.' ? 404 : 409);
        const out = await sendUserInput(db, uid, id, taskBrowser(ok), actions, { ...(deps.sleep ? { sleep: deps.sleep } : {}), ...(deps.now ? { now: deps.now } : {}) });
        if ('error' in out) return errorResponse(out.error, out.status);
        return jsonResponse(out);
      }
      case 'profile_get':
        return jsonResponse(await db.rpc<any>('aro_profile_get', { p_user: uid }));
      case 'profile_save': {
        const parsed = parseProfile(body.profile);
        if ('error' in parsed) throw new BadRequest(parsed.error);
        if (!Number.isInteger(body.version) || body.version < 0) throw new BadRequest('Send the version you edited.');
        for (const d of parsed.profile.documents ?? []) {
          const file = await db.rpc<{ bucket?: string } | null>('aro_asset_file', { p_user: uid, p_id: d.asset_id });
          if (!file?.bucket) throw new BadRequest(`"${d.label}" is not a file in your Library.`);
        }
        const out = await db.rpc<any>('aro_profile_save', { p_user: uid, p_data: parsed.profile, p_version: body.version });
        if (out?.error) return jsonResponse({ error: out.error, ...(out.conflict ? { conflict: true } : {}) }, out.conflict ? 409 : 400);
        await audit('profile.saved', null, null, { parts: profileParts(parsed.profile).map((p) => p.part) });
        return jsonResponse(out);
      }
      case 'profile_delete': {
        const deleted = await db.rpc<boolean>('aro_profile_delete', { p_user: uid });
        if (deleted) await audit('profile.deleted', null, null);
        return jsonResponse({ deleted: !!deleted });
      }
      case 'application_list': {
        const limit = Number.isInteger(body.limit) ? Math.min(Math.max(body.limit, 1), 500) : 100;
        return jsonResponse({ applications: await db.rpc<any[]>('aro_application_list', { p_user: uid, p_limit: limit }) ?? [] });
      }
      case 'application_update': {
        const id = uuid(body.id, 'application id');
        const patch = applicationPatch(body);
        if (typeof patch === 'string') throw new BadRequest(patch);
        const out = await db.rpc<any>('aro_application_update', { p_user: uid, p_id: id, p_patch: patch });
        if (out?.error) return errorResponse(out.error, 404);
        return jsonResponse({ ok: true });
      }
      case 'application_delete': {
        const id = uuid(body.id, 'application id');
        return jsonResponse({ deleted: !!(await db.rpc<boolean>('aro_application_delete', { p_user: uid, p_id: id })) });
      }
      case 'audit_list': {
        const filter: Record<string, unknown> = {};
        if (body.job_id !== undefined) filter.job_id = uuid(body.job_id, 'job id');
        if (Number.isInteger(body.limit)) filter.limit = body.limit;
        return jsonResponse({ entries: await db.rpc<any[]>('aro_audit_list', { p_user: uid, p_filter: filter }) });
      }
      default:
        return errorResponse('Unknown action.', 400);
    }
  } catch (err) {
    if (err instanceof BadRequest) return errorResponse(err.message, 400);
    // Rate limits, ARO's daily budget or the plan's token allowance: say which, and when to try again.
    if (err instanceof GateError) {
      const res = errorResponse(err.message, 429);
      if (err.gate.retry_after_s) res.headers.set('retry-after', String(err.gate.retry_after_s));
      return res;
    }
    console.error('aro-jobs failed:', err instanceof Error ? err.message : err);
    return errorResponse('Something went wrong. Try again.', 500);
  }
}
