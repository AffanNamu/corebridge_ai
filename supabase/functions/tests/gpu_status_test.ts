// When RunPod cannot run a 3D job (no money left, or no free GPU): the job is stopped instead of waiting 45 minutes, its
// credits come back, ARO 3D is paused for a while (new requests refused with nothing charged) and the owner is alerted once.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../aro-jobs/handler.ts';
import { type Model3dDeps, model3dFromImage, NO_WORKER_MS, QUEUE_CHECK_MS } from '../aro-jobs/model3d_engine.ts';
import { runJob, type RunnerDeps } from '../aro-jobs/runner.ts';
import { LEGAL_TEXTS } from '../_shared/legal_texts.ts';
import { minBalance, pauseService, resetBalanceCache, runpodBalance, STUCK_MESSAGE } from '../_shared/gpu_status.ts';
import type { StorageApi } from '../_shared/storage.ts';
import { type TestDb, testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]);
const INPUT = { image_storage_path: 'u1/3d/photos/truck.png', category: 'heavy_truck', length_m: 6.9 };
const WEBHOOK = 'https://hooks.example/alert';
const ENV = (n: string) => (n === 'ARO_ALERT_WEBHOOK_URL' ? WEBHOOK : undefined);

type Workers = Partial<Record<'idle' | 'initializing' | 'ready' | 'running' | 'throttled', number>>;

/** A fake RunPod: the job stays IN_QUEUE for `queuedPolls` status checks, then ends with a worker error. */
function runpod(log: string[], opts: { workers: Workers; queuedPolls?: number; balance?: number | 'forbidden' }) {
  let polls = 0;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url === WEBHOOK) {
      log.push(`alert ${JSON.parse(String(init?.body)).text}`);
      return new Response('ok');
    }
    if (url.endsWith('/v2/billing/balance')) {
      log.push('balance');
      if (opts.balance === 'forbidden' || opts.balance === undefined) return new Response('no scope', { status: 403 });
      return Response.json({ balanceAmount: opts.balance, billingMode: 'PREPAID' });
    }
    if (url.endsWith('/run')) return Response.json({ id: 'rp-run-1', status: 'IN_QUEUE' });
    if (url.endsWith('/health')) {
      log.push('health');
      return Response.json({ jobs: { inQueue: 1, inProgress: 0 }, workers: { idle: 0, initializing: 0, ready: 0, running: 0, throttled: 0, unhealthy: 0, ...opts.workers } });
    }
    if (url.includes('/cancel/')) {
      log.push(`cancel ${url.split('/cancel/')[1]}`);
      return Response.json({ status: 'CANCELLED' });
    }
    if (url.includes('/status/')) {
      polls++;
      if (polls <= (opts.queuedPolls ?? Infinity)) return Response.json({ status: 'IN_QUEUE' });
      return Response.json({ status: 'COMPLETED', output: { error: JSON.stringify({ code: 'x', message: 'test end', retryable: false }) } });
    }
    throw new Error(`unexpected ${url}`);
  }) as typeof fetch;
}

const storage: StorageApi = {
  signedUploadUrl: () => Promise.resolve(''), signedDownloadUrl: () => Promise.resolve(''), remove: () => Promise.resolve(),
  upload: () => Promise.resolve(), download: () => Promise.resolve({ body: PNG, contentType: 'image/png' }), list: () => Promise.resolve([]),
};

function runner(db: TestDb, fetchImpl: typeof fetch): { deps: RunnerDeps; clock: () => number } {
  let t = 1_000_000;
  const tick = () => (t += 1_000);
  const model3d: Model3dDeps = { base: 'https://api.runpod.ai/v2/ep3d', key: 'k', fetchImpl, now: tick, sleep: () => Promise.resolve() };
  return {
    clock: () => t,
    deps: {
      db, engines: { '3d.from_image': model3dFromImage }, deadline: t + 3_600_000, now: tick,
      context: (_job, timeLeft) => ({
        endpoints: [], web: { env: () => undefined }, fetchImpl, timeLeft, storage, model3d,
        onOutage: (service, reason, detail) => pauseService(db, ENV, fetchImpl, service, reason, detail),
      }),
    },
  };
}

async function setup() {
  const db = await testDb();
  await db.rpc('aro_add_credits', { p_user: 'u1', p_amount: 200, p_reason: 'test' });
  return db;
}
const submit = async (db: TestDb) =>
  (await db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: '3D', jobs: [{ engine: '3d.from_image', input: INPUT }] }, p_approve: true })).plan.jobs[0];
const balanceOf = async (db: TestDb) => (await db.sql<{ balance: number }>(`select balance from aro_credit_balances where user_id = 'u1'`))[0]?.balance ?? 0;

Deno.test({ name: 'a 3D job that no worker can start is stopped after a few minutes: cancelled at RunPod, credits back, ARO 3D paused, owner alerted', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  const job = await submit(db);
  const { deps, clock } = runner(db, runpod(log, { workers: { throttled: 1 }, balance: 0.04 }));
  const started = clock();
  assertEquals(await runJob(deps), 'failed');
  const out = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
  assertEquals(out.error_message, STUCK_MESSAGE);
  assertEquals(await balanceOf(db), 200, 'credits returned');
  assert(log.includes('cancel rp-run-1'), 'the queued job is cancelled so it never starts later');
  const waited = clock() - started;
  assert(waited < 15 * 60_000, `stopped after ${Math.round(waited / 60_000)} min, not the 45-minute deadline`);
  assert(waited >= QUEUE_CHECK_MS + NO_WORKER_MS - 60_000);
  const alerts = log.filter((l) => l.startsWith('alert'));
  assertEquals(alerts.length, 1);
  assertStringIncludes(alerts[0], 'ARO 3D is paused for 15 minutes');
  assertStringIncludes(alerts[0], 'RunPod balance: $0.04');
  const paused = await db.rpc<any>('aro_service_paused', { p_service: '3d' });
  assert(paused && paused.retry_after_s > 800, 'paused for about 15 minutes');
  const [row] = await db.rpc<any[]>('aro_service_list', {});
  assertEquals(row.detail.workers.throttled, 1);

  // a second outage within the hour pauses again but does not alert again
  await pauseService(db, ENV, runpod(log, { workers: {} }), '3d', 'again', {});
  assertEquals(log.filter((l) => l.startsWith('alert')).length, 1);
  assertEquals(await db.rpc('aro_service_resume', { p_service: '3d' }), true);
  assertEquals(await db.rpc('aro_service_paused', { p_service: '3d' }), null);
} });

Deno.test({ name: 'a cold start (a worker initializing) is waited for: never stopped as stuck', ...pg, fn: async () => {
  const db = await setup();
  const log: string[] = [];
  const job = await submit(db);
  const { deps, clock } = runner(db, runpod(log, { workers: { initializing: 1 }, queuedPolls: 150 }));
  const started = clock();
  assertEquals(await runJob(deps), 'failed');
  const out = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: job.id });
  assertStringIncludes(out.error_message, 'test end', 'it ran to the end of the fake run, past the stuck limit');
  assert(clock() - started > QUEUE_CHECK_MS + NO_WORKER_MS);
  assert(log.includes('health'), 'the workers were checked');
  assert(!log.some((l) => l.startsWith('cancel') || l.startsWith('alert')));
  assertEquals(await db.rpc('aro_service_paused', { p_service: '3d' }), null);
} });

function call(db: TestDb, fetchImpl: typeof fetch, body: Record<string, unknown>) {
  return handleRequest(new Request('http://localhost/aro-jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), {
    verify: () => Promise.resolve({ uid: 'u1' } as any), db, env: ENV, fetchImpl, engines: { '3d.from_image': model3dFromImage }, endpointsFor: () => [],
    model3d: { base: 'https://api.runpod.ai/v2/ep3d', key: 'k', fetchImpl },
  }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

Deno.test({ name: 'job_submit: a paused ARO 3D or a RunPod balance under the floor is refused at once (503), with nothing charged', ...pg, fn: async () => {
  const db = await setup();
  await db.rpc('aro_terms_accept', { p_user: 'u1', p_doc: 'aro-3d', p_version: LEGAL_TEXTS['aro-3d'].version });
  const body = { action: 'job_submit', engine: '3d.from_image', input: INPUT };
  const log: string[] = [];

  resetBalanceCache();
  const low = await call(db, runpod(log, { workers: {}, balance: 0.12 }), body);
  assertEquals(low.status, 503);
  assertEquals(low.code, 'service_paused');
  assertStringIncludes(low.error, 'Nothing was charged');
  assertEquals(await balanceOf(db), 200);
  assertEquals((await db.sql(`select count(*)::int as n from aro_job_plans`))[0].n, 0);
  assertEquals(log.filter((l) => l.startsWith('alert')).length, 1);
  assertStringIncludes(log.find((l) => l.startsWith('alert'))!, 'balance ($0.12) is under $0.30');

  // while paused, refused without asking RunPod again
  const calls = log.filter((l) => l === 'balance').length;
  const paused = await call(db, runpod(log, { workers: {}, balance: 50 }), body);
  assertEquals(paused.status, 503);
  assert(paused.retry_after_s > 60);
  assertEquals(log.filter((l) => l === 'balance').length, calls);

  // topped up and resumed: the job goes through; a key without billing access never blocks
  await db.rpc('aro_service_resume', { p_service: '3d' });
  resetBalanceCache();
  assertEquals((await call(db, runpod(log, { workers: {}, balance: 5 }), body)).status, 200);
  resetBalanceCache();
  assertEquals((await call(db, runpod(log, { workers: {}, balance: 'forbidden' }), body)).status, 200);
  // other engines are never held up
  assertEquals((await call(db, runpod(log, { workers: {} }), { action: 'job_submit', engine: 'nope', input: {} })).status, 400);
} });

Deno.test('balance reading and the floor setting', async () => {
  const f = (body: unknown, status = 200) => (() => Promise.resolve(Response.json(body, { status }))) as unknown as typeof fetch;
  assertEquals(await runpodBalance('k', f({ balanceAmount: 0.52, billingMode: 'PREPAID' })), 0.52);
  assertEquals(await runpodBalance('k', f({ balanceAmount: -3, billingMode: 'POSTPAID' })), null, 'post-paid accounts are not limited by a balance');
  assertEquals(await runpodBalance('k', f({ error: 'no' }, 403)), null);
  assertEquals(await runpodBalance('k', f({})), null);
  assertEquals(await runpodBalance('k', (() => Promise.reject(new Error('down'))) as unknown as typeof fetch), null);
  assertEquals(minBalance(() => undefined), 0.3);
  assertEquals(minBalance(() => '1.5'), 1.5);
  assertEquals(minBalance(() => 'lots'), 0.3);
  assertEquals(minBalance(() => ''), 0.3);
});

Deno.test('admin: the RunPod balance ARO 3D sees, or why it cannot read it', async () => {
  const { gpuBalance } = await import('../aro-admin/handler.ts');
  const f = (body: unknown, status = 200) => (() => Promise.resolve(Response.json(body, { status }))) as unknown as typeof fetch;
  const env = (vars: Record<string, string>) => (n: string) => vars[n];
  assertEquals(await gpuBalance(env({}), f({})), { has_key: false, readable: false, usd: null, floor_usd: 0.3, alerts_set_up: false });
  assertEquals(await gpuBalance(env({ ARO_MODEL_API_KEY: 'k', ARO_ALERT_WEBHOOK_URL: WEBHOOK }), f({ balanceAmount: 0.52, billingMode: 'PREPAID' })),
    { has_key: true, readable: true, usd: 0.52, floor_usd: 0.3, alerts_set_up: true });
  assertEquals((await gpuBalance(env({ ARO_MODEL_API_KEY: 'k' }), f({ error: 'scope' }, 403))).readable, false);
});
