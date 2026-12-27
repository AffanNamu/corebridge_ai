// A chat message is never lost while ARO's model wakes up: the reader hears something at once, the wait ends before the
// platform ends the function, and a message nobody got an answer to is given back.
import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest, startedOnce } from '../ai-router/handler.ts';
import { STILL_WAKING, timeInWorker, WAKING } from '../_shared/first_word.ts';
import { readSseData } from '../_shared/http.ts';
import type { Db } from '../_shared/db.ts';
import { testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const RUNPOD = 'https://api.runpod.ai/v2/abc';
const env = (name: string) => ({ ARO_MODEL_BASE_URL: `${RUNPOD}/openai/v1`, ARO_MODEL_API_KEY: 'k' } as Record<string, string>)[name];

function post(extra: Record<string, unknown> = {}): Request {
  return new Request('http://localhost/ai-router', {
    method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' },
    body: JSON.stringify({ provider: 'aro', model: 'aro-1.5', messages: [{ role: 'user', content: 'Tell me about rivers' }], ...extra }),
  });
}

/** A model server that is asleep: it says nothing until the caller gives up, or answers after `ms`. */
function sleeping(ms?: number, text = 'Rivers flow.') {
  const seen = { asked: 0, stopped: 0 };
  const fetchImpl = ((url: string, init: RequestInit = {}) => {
    if (url.endsWith('/health')) return Promise.resolve(Response.json({ workers: { idle: 0, ready: 0, running: 0, initializing: 1 } }));
    if (!url.endsWith('/chat/completions')) return Promise.resolve(Response.json({}));
    seen.asked++;
    return new Promise<Response>((resolve, reject) => {
      const stop = () => { seen.stopped++; reject(init.signal!.reason); };
      if (init.signal?.aborted) return stop();
      init.signal?.addEventListener('abort', stop);
      if (ms !== undefined) {
        setTimeout(() => resolve(new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } })), ms);
      }
    });
  }) as typeof fetch;
  return { fetchImpl, seen };
}

/** The real database, with the messages given back counted. */
async function counting() {
  const real = await testDb();
  const back: unknown[] = [];
  const db = new Proxy(real, { get: (t, k) => k === 'rpc'
    ? (name: string, args: Record<string, unknown>) => { if (name === 'aro_refund') back.push(args); return (t as Db).rpc(name, args); }
    : Reflect.get(t, k, t) }) as Db;
  return { db, back };
}

async function frames(res: Response): Promise<any[]> {
  const out: any[] = [];
  for await (const p of readSseData(res.body!)) out.push(p === '[DONE]' ? p : JSON.parse(p));
  return out;
}

const verify = () => Promise.resolve({ uid: 'user-1' });

Deno.test({ name: 'the reader gets a first byte at once, not after fifteen seconds', ...pg, fn: async () => {
  const { fetchImpl } = sleeping();
  const { db } = await counting();
  const res = await handleRequest(post(), { verify, env, db, fetchImpl });
  const reader = res.body!.getReader();
  const at = Date.now();
  const first = await reader.read();
  assert(Date.now() - at < 500);
  assertStringIncludes(new TextDecoder().decode(first.value), 'keepalive');
  await reader.cancel();
} });

Deno.test({ name: 'the time is up while the model sleeps: the app is told to ask again, and the message is given back', ...pg, fn: async () => {
  const { fetchImpl, seen } = sleeping();
  const { db, back } = await counting();
  const deps = { verify, env, db, fetchImpl, bootedAt: Date.now(), workerWallMs: 13_500 };
  const out = await frames(await handleRequest(post({ comesBack: true }), deps));
  assertEquals(out.slice(-2), [{ again: true }, '[DONE]']);
  assert(!out.some((f) => f.error));
  assertEquals([back.length, seen.stopped], [1, 1]);
} });

Deno.test({ name: 'an app from before that gets plain words instead', ...pg, fn: async () => {
  const { fetchImpl } = sleeping();
  const { db, back } = await counting();
  const out = await frames(await handleRequest(post(), { verify, env, db, fetchImpl, bootedAt: Date.now(), workerWallMs: 13_000 }));
  assertEquals(out.slice(-2), [{ error: STILL_WAKING }, '[DONE]']);
  assertEquals(back.length, 1);
} });

Deno.test({ name: 'the connection drops during the wait: the model is stopped and the message is given back', ...pg, fn: async () => {
  const { fetchImpl, seen } = sleeping();
  const { db, back } = await counting();
  let work: Promise<unknown> = Promise.resolve();
  const res = await handleRequest(post(), { verify, env, db, fetchImpl, background: (p) => { work = p; } });
  const reader = res.body!.getReader();
  await reader.read();
  while (!seen.asked) await new Promise((r) => setTimeout(r, 10));
  await reader.cancel();
  await work; // the worker is kept until this is done
  assertEquals([seen.stopped, back.length], [1, 1]);
} });

Deno.test({ name: 'a slow start is said, and ends when the answer comes', ...pg, fn: async () => {
  const { fetchImpl } = sleeping(5_000);
  const { db, back } = await counting();
  const out = await frames(await handleRequest(post(), { verify, env, db, fetchImpl }));
  const steps = out.filter((f) => f.step).map((f) => [f.step.title, f.step.state]);
  assertEquals(steps, [[WAKING, 'running'], ['ARO is awake', 'done']]);
  assertEquals(out.filter((f) => f.delta).map((f) => f.delta).join(''), 'Rivers flow.');
  assertEquals(back.length, 0);
} });

Deno.test('the wait ends before the platform ends the worker, however old the worker is', () => {
  assertEquals(timeInWorker(0, 0), 138_000);
  assertEquals(timeInWorker(0, 70_000), 68_000);
  assertEquals(timeInWorker(0, 149_000), 1_000);
  assertEquals(timeInWorker(undefined, 5), 138_000);
});

Deno.test('a message sent again does not start the same work twice', async () => {
  const made: string[] = [];
  let plan = { id: 'p1', title: 'A red car', created_at: new Date(1_000_000).toISOString() };
  const db = { rpc: (name: string, args: any) => {
    if (name === 'aro_job_list') return Promise.resolve([{ plan_id: plan.id }]);
    if (name === 'aro_job_plan_get') return Promise.resolve(plan);
    if (name === 'aro_job_plan_create') { made.push(args.p_plan.title); return Promise.resolve({ plan: { id: 'new' } }); }
    return Promise.resolve(null);
  } } as unknown as Db;
  const again = startedOnce(db, 'u', 'c1', () => 1_060_000);
  assertEquals(await again.rpc('aro_job_plan_create', { p_plan: { title: 'A red car' } }), { plan });
  assertEquals(await again.rpc('aro_job_plan_create', { p_plan: { title: 'A blue car' } }), { plan: { id: 'new' } });
  plan = { ...plan, created_at: new Date(0).toISOString() }; // an old one is a new wish
  assertEquals(await again.rpc('aro_job_plan_create', { p_plan: { title: 'A red car' } }), { plan: { id: 'new' } });
  assertEquals(made, ['A blue car', 'A red car']);
});
