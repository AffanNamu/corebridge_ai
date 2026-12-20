// ARO Cloud Browser (stage 7): a browser.task with where = 'cloud' starts one cloud session through the RunPod
// endpoint only when the task needs the browser, runs in it alone (never on the user's own computer, which never
// sees it either), ends it when the task is done, starts a fresh one when it switched itself off while waiting, and
// stops at a human check because the user can't reach the page in the cloud. The worker here is a fake that answers
// with real Playwright MCP 0.0.86 outputs, like the one in browser_task_test.ts.

import { assert, assertEquals, assertMatch, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as bridgeFn } from '../aro-bridge/handler.ts';
import { LIVE_ENGINES } from '../aro-jobs/engines.ts';
import { runJob } from '../aro-jobs/runner.ts';
import { validateBrowserTask } from '../aro-jobs/browser_engine.ts';
import { BridgeRegistry, sha256Hex } from '../_shared/bridge.ts';
import { cloudFromEnv, startCloudComputer } from '../_shared/cloud_computer.ts';
import { browserTaskRequest, proposeBrowserTask } from '../_shared/orchestrator.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import { scriptedModel } from './agent_harness.ts';
import { type TestDb, testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const ENV: Record<string, string> = { SUPABASE_URL: 'https://proj.supabase.co', ARO_CLOUD_BROWSER_ENDPOINT_ID: 'cloudtest', SANDBOX_API_KEY: 'rk' };
const env = (n: string) => ENV[n];
const ARO: Endpoint = { provider: 'aro', kind: 'openai', baseUrl: 'https://aro.example/v1', apiKey: 'k', model: 'aro-1.5', servedBy: 'aro' };
const REC = JSON.parse(await Deno.readTextFile(new URL('./fixtures/playwright_mcp_0.0.86.json', import.meta.url))).calls as { name: string; args: Record<string, any>; text: string }[];
const SITE = 'http://127.0.0.1:8765/';
const TOOLS = ['browser_navigate', 'browser_snapshot', 'browser_type', 'browser_select_option', 'browser_click', 'browser_press_key', 'browser_navigate_back']
  .map((name) => ({ server: 'browser', name, description: name, inputSchema: { type: 'object', properties: {} }, readOnly: name === 'browser_snapshot' }));

function answer(c: { tool: string; args: Record<string, any> }, page: { url: string }) {
  let rec;
  if (c.tool === 'browser_navigate') { rec = REC.find((r) => r.name === c.tool && r.args.url === c.args.url); page.url = c.args.url; }
  else if (c.tool === 'browser_snapshot') rec = REC.filter((r) => r.name === 'browser_snapshot' && r.text.includes(`Page URL: ${page.url}`)).at(page.url.endsWith('apply.html') ? -1 : 0);
  else rec = REC.find((r) => r.name === c.tool && r.args.target === c.args.target) ?? REC.find((r) => r.name === c.tool);
  return { content: [{ type: 'text', text: rec?.text ?? '### Error\nno recording' }] };
}

const call = (db: TestDb, body: Record<string, unknown>, token?: string) =>
  bridgeFn(new Request('http://localhost/aro-bridge', { method: 'POST', body: JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} }),
    { verify: () => Promise.resolve({ uid: 'u1' } as any), db, env, sleep: () => Promise.resolve() });
const post = (db: TestDb, body: Record<string, unknown>, token?: string) => call(db, body, token).then((r) => r.json());

/** The user's own computer with the browser: online, and it must never get a cloud task's calls. */
async function homeComputer(db: TestDb) {
  const { code } = await post(db, { action: 'pair_start' });
  const { token } = await post(db, { action: 'pair', code, name: 'Home PC' });
  await post(db, { action: 'poll', tools: TOOLS }, token);
  return token as string;
}

/**
 * RunPod and the cloud worker. /run hands the worker its token; from then on each of ARO's waits is one poll of the
 * worker (it comes online on its first poll). `off`: the worker has switched itself off.
 */
function fakeCloud(db: TestDb, model: ReturnType<typeof scriptedModel>) {
  const runs: Record<string, any>[] = [];
  const cancels: string[] = [];
  const ran: any[] = [];
  const page = { url: '' };
  let offset = 0;
  const w = {
    runs, cancels, ran, page, token: '' as string, off: false, fail: false, dead: false,
    now: () => Date.now() + offset,
    sleep: async (ms: number) => {
      offset += ms;
      if (!w.token || w.off || w.dead) return;
      const { call: c } = await post(db, { action: 'poll', tools: TOOLS }, w.token);
      if (!c) return;
      ran.push({ ...c, token: w.token });
      await post(db, { action: 'result', id: c.id, ok: true, result: answer(c, page) }, w.token);
    },
    fetch: (async (url: string, init: RequestInit) => {
      if (url === 'https://api.runpod.ai/v2/cloudtest/run') {
        assertEquals(new Headers(init.headers).get('authorization'), 'Bearer rk');
        if (w.fail) return Response.json({ error: 'no workers' }, { status: 500 });
        const input = JSON.parse(String(init.body)).input;
        runs.push(input);
        w.token = input.token;
        w.off = false;
        page.url = '';
        return Response.json({ id: `job-${runs.length}`, status: 'IN_QUEUE' });
      }
      if (url.startsWith('https://api.runpod.ai/v2/cloudtest/cancel/')) {
        cancels.push(url.split('/cancel/')[1]);
        return Response.json({ status: 'CANCELLED' });
      }
      return Response.json(model.handler(JSON.parse(String(init.body))));
    }) as typeof fetch,
  };
  return w;
}

async function setup(input: Record<string, unknown>, script: Parameters<typeof scriptedModel>[0]) {
  const db = await testDb();
  const home = await homeComputer(db);
  const model = scriptedModel(script);
  const cloud = fakeCloud(db, model);
  const created = await db.rpc<any>('aro_job_plan_create', { p_user: 'u1', p_plan: { title: 'Browser', jobs: [{ engine: 'browser.task', input }] }, p_approve: true });
  assert(created.plan, JSON.stringify(created));
  const id = created.plan.jobs[0].id as string;
  const deps = () => ({
    db, engines: LIVE_ENGINES, deadline: Date.now() + 120_000,
    context: (_j: unknown, timeLeft: () => number) => ({
      endpoints: [ARO], web: { env: () => undefined }, timeLeft, db, env, sleep: cloud.sleep, now: cloud.now, fetchImpl: cloud.fetch,
    }),
  });
  const get = async () => {
    const j = await db.rpc<any>('aro_job_get', { p_user: 'u1', p_job: id });
    const [row] = await db.sql<any>(`select step, step_state from aro_jobs where id = '${id}'`);
    return { ...j, step: row.step, step_state: row.step_state };
  };
  const runUntilStill = async () => {
    for (let i = 0; i < 12; i++) {
      await runJob(deps() as any, id);
      const j = await get();
      if (['waiting_for_user_approval', 'completed', 'failed', 'cancelled'].includes(j.state)) return j;
    }
    return await get();
  };
  const reply = async (r: Record<string, unknown>) => {
    const out = await db.rpc<any>('aro_job_reply', { p_user: 'u1', p_job: id, p_reply: r });
    assert(out.job, JSON.stringify(out));
  };
  const homeCalls = async () => (await db.sql<{ n: number }>(
    `select count(*)::int as n from aro_bridge_calls c join aro_bridges b on b.id = c.bridge_id where b.kind = 'computer'`))[0].n;
  return { db, home, model, cloud, id, get, runUntilStill, reply, homeCalls };
}

const toolsRan = (w: { ran: any[] }) => w.ran.map((c) => c.tool.replace('browser_', ''));

Deno.test({ name: 'cloud browser: starts only when the task needs it, runs the task there alone, then is switched off', ...pg, fn: async () => {
  const t = await setup({ goal: 'Tell me what the grant form asks for.', start_url: SITE + 'apply.html', where: 'cloud' }, [
    { calls: [{ name: 'finish', args: { summary: 'The form asks for your name, email, country, a project plan and the declaration.' } }] },
  ]);
  assertEquals(t.cloud.runs.length, 0, 'nothing runs before the job does');
  const job = await t.runUntilStill();
  assertEquals(job.state, 'completed', JSON.stringify(job.output ?? job.error));
  assertEquals(job.output.where, 'cloud');
  assertStringIncludes(job.output.summary, 'project plan');

  // One worker, given the bridge address, a one-session token and its limits.
  assertEquals(t.cloud.runs.length, 1);
  const input = t.cloud.runs[0];
  assertEquals(input.url, 'https://proj.supabase.co/functions/v1/aro-bridge');
  assertMatch(input.token, /^arob_[a-z2-7]{40}$/);
  assertEquals([input.idle_seconds, input.max_minutes], [180, 30]);
  assertEquals(toolsRan(t.cloud), ['navigate', 'snapshot']);
  assertEquals(await t.homeCalls(), 0, "the user's own computer got nothing");

  // Ended at once: the row is removed, the RunPod job cancelled, and the token stops working (the worker switches off).
  const [row] = await t.db.sql<any>(`select name, kind, revoked_at, runpod_job, token_hash from aro_bridges where kind = 'cloud'`);
  assertEquals([row.name, row.runpod_job, row.token_hash], ['ARO Cloud Browser', 'job-1', await sha256Hex(input.token)]);
  assert(row.revoked_at, 'session ended');
  assertEquals(t.cloud.cancels, ['job-1']);
  assertEquals((await call(t.db, { action: 'poll' }, input.token)).status, 401);
  // The token never reaches the job's saved state or what the user sees.
  assert(!JSON.stringify(await t.get()).includes(input.token));
}});

Deno.test({ name: "cloud browser: the user's own tasks and the computers list never see a cloud session", ...pg, fn: async () => {
  const db = await testDb();
  await homeComputer(db);
  const model = scriptedModel([]);
  const w = fakeCloud(db, model);
  const deps = cloudFromEnv(env, w.fetch)!;
  const r = await startCloudComputer(db, 'u1', deps);
  assert(!('error' in r) && !r.existing);
  await w.sleep(1); // the worker comes online
  const online = (await db.rpc<any[]>('aro_bridge_list', { p_user: 'u1' })).find((b) => b.kind === 'cloud');
  assert(online?.online, 'cloud session online');

  const reg = await BridgeRegistry.load(db, 'u1');
  assertEquals(reg.bridges.map((b) => b.name), ['Home PC'], 'Workspace and own-computer tasks: own computers only');
  const only = await BridgeRegistry.load(db, 'u1', undefined, undefined, (r as any).id);
  assertEquals(only.bridges.map((b) => b.name), ['ARO Cloud Browser']);
  const listed = await post(db, { action: 'list' });
  assertEquals(listed.bridges.map((b: any) => b.name), ['Home PC'], 'the app lists the paired computers only');

  // One session at a time: a second start gets the running one back (another task's), and no second worker.
  const again = await startCloudComputer(db, 'u1', deps);
  assertEquals([(again as any).id, (again as any).existing], [(r as any).id, true]);
  assertEquals(w.runs.length, 1);
  // Cloud sessions don't count toward the 5 computers.
  for (let i = 0; i < 4; i++) {
    const { code } = await post(db, { action: 'pair_start' });
    assert(code, 'pairing allowed');
    await post(db, { action: 'pair', code, name: `PC ${i}` });
  }
  assertStringIncludes((await post(db, { action: 'pair_start' })).error, '5 computers');
}});

Deno.test({ name: 'cloud browser: a worker that switched itself off is ended before the next start; 12 a day; a failed start leaves nothing', ...pg, fn: async () => {
  const db = await testDb();
  const model = scriptedModel([]);
  const w = fakeCloud(db, model);
  const deps = cloudFromEnv(env, w.fetch)!;
  const first = await startCloudComputer(db, 'u1', deps) as { id: string };
  await w.sleep(1);
  // Silent for 5 minutes: it switched itself off. The next start ends it and starts a new one.
  await db.sql(`update aro_bridges set last_seen = now() - interval '5 minutes' where id = '${first.id}'`);
  const second = await startCloudComputer(db, 'u1', deps) as { id: string; existing: boolean };
  assert(second.id !== first.id && !second.existing);
  const [old] = await db.sql<any>(`select revoked_at from aro_bridges where id = '${first.id}'`);
  assert(old.revoked_at);

  // RunPod refuses: the session is ended at once and the user gets a plain message.
  await db.sql(`update aro_bridges set revoked_at = now() where kind = 'cloud'`);
  w.fail = true;
  const failed = await startCloudComputer(db, 'u1', deps);
  assertStringIncludes((failed as any).error, "couldn't start");
  assertEquals((await db.sql<any>(`select count(*)::int as n from aro_bridges where kind = 'cloud' and revoked_at is null`))[0].n, 0);

  // 12 starts a day.
  await db.sql(`update aro_bridges set revoked_at = now() where kind = 'cloud'`);
  w.fail = false;
  for (let i = 0; i < 9; i++) {
    const r = await startCloudComputer(db, 'u1', deps) as { id: string };
    assert(r.id, JSON.stringify(r));
    await db.sql(`update aro_bridges set revoked_at = now() where id = '${r.id}'`);
  }
  const limit = await startCloudComputer(db, 'u1', deps);
  assertStringIncludes((limit as any).error, '12 times today');
}});

Deno.test({ name: 'cloud browser: switched off while the user decides on a send, a new one opens the page again and the task carries on', ...pg, fn: async () => {
  const t = await setup({ goal: 'Send the grant application.', start_url: SITE + 'apply.html', where: 'cloud' }, [
    { calls: [{ name: 'browser_click', args: { element: 'Submit application', target: 'e18' } }] },
    { calls: [{ name: 'finish', args: { summary: 'The form was opened again and is empty, so nothing was sent.' } }] },
  ]);
  let job = await t.runUntilStill();
  assertEquals(job.state, 'waiting_for_user_approval');
  assertEquals(job.output.task_state, 'WAITING_FOR_APPROVAL');
  const firstToken = t.cloud.token;

  // The user takes a while: the worker switches itself off.
  t.cloud.off = true;
  await t.db.sql(`update aro_bridges set last_seen = now() - interval '5 minutes' where kind = 'cloud'`);
  await t.reply({ approve: true, key: job.output.waiting.key });
  job = await t.runUntilStill();
  assertEquals(job.state, 'completed', JSON.stringify(job.output ?? job.error));

  assertEquals(t.cloud.runs.length, 2, 'a fresh session');
  assert(t.cloud.token !== firstToken);
  assertEquals(t.cloud.cancels.slice(0, 1), ['job-1'], 'the old one ended');
  const second = t.cloud.ran.filter((c) => c.token === t.cloud.token).map((c) => `${c.tool.replace('browser_', '')}${c.args.url ? ` ${c.args.url}` : ''}`);
  assertEquals(second, [`navigate ${SITE}apply.html`, 'snapshot'], 'the page opened again; the old click on an empty form was not sent');
  assertEquals(t.cloud.ran.filter((c) => c.tool === 'browser_click').length, 0);
  assertEquals(job.output.submits.length, 0);
  // The model was told the page was opened again and to fill it in again.
  const lastPrompt = JSON.stringify(t.model.seen.at(-1));
  assertStringIncludes(lastPrompt, 'opened again');
  assertEquals(await t.homeCalls(), 0);
}});

Deno.test({ name: "cloud browser: stops at a human check (the user can't reach the cloud page) and is switched off", ...pg, fn: async () => {
  const t = await setup({ goal: 'Open the grant site and tell me what the form asks for.', start_url: SITE + 'challenge.html', where: 'cloud' }, []);
  const job = await t.runUntilStill();
  assertEquals(job.state, 'completed');
  assertStringIncludes(job.output.summary, 'human check');
  assertStringIncludes(job.output.summary, 'own computer');
  assertEquals(t.model.seen.length, 0, 'code stops before any model call');
  assertEquals(t.cloud.cancels, ['job-1']);
}});

Deno.test({ name: 'cloud browser: worker never comes up → the task waits with a plain message and the session is ended', ...pg, fn: async () => {
  const t = await setup({ goal: 'Tell me what the grant form asks for.', start_url: SITE + 'apply.html', where: 'cloud' }, []);
  t.cloud.dead = true; // RunPod takes the job, but no worker ever polls
  let job = await t.runUntilStill();
  for (let i = 0; i < 6 && job.state !== 'waiting_for_user_approval'; i++) job = await t.runUntilStill();
  assertEquals(job.state, 'waiting_for_user_approval');
  assertEquals(job.output.waiting.kind, 'computer');
  assertStringIncludes(job.output.waiting.text, "didn't start");
  assertEquals((await t.db.sql<any>(`select count(*)::int as n from aro_bridges where kind = 'cloud' and revoked_at is null`))[0].n, 0);
}});

Deno.test('cloud browser: plans, input checks and server settings', () => {
  const ask = browserTaskRequest('Fill in the application at https://grants.example/apply for me as Test Person')!;
  const plan = proposeBrowserTask(ask, false, true) as any;
  assertEquals(plan.jobs[0].input.where, 'cloud');
  assertStringIncludes(plan.intro, 'cloud browser');
  assert(plan.notes.some((n: string) => n.includes('own computer')));
  assertEquals(proposeBrowserTask(ask, false, false), null, 'no cloud: answered in chat as before');
  assertEquals((proposeBrowserTask(ask, true, true) as any).jobs[0].input.where, undefined, 'their own browser comes first');
  const mine = proposeBrowserTask(browserTaskRequest('Open https://news.example in my browser and read me the headlines')!, false, true) as any;
  assertStringIncludes(mine.reply, 'aro-bridge add browser');
  assertStringIncludes(mine.reply, 'cloud browser');
  const files = proposeBrowserTask(browserTaskRequest('Apply for the grant at https://grants.example/apply with plan.pdf')!, false, true) as any;
  assertStringIncludes(files.reply, 'plan.pdf is not in your Library, so it needs the browser on your own computer');
  // The same file in the Library: the cloud browser can upload it.
  const fromLibrary = proposeBrowserTask(browserTaskRequest('Apply for the grant at https://grants.example/apply with plan.pdf')!, false, true,
    [{ id: '00000000-0000-4000-8000-000000000009', name: 'plan.pdf' }]) as any;
  assertEquals(fromLibrary.jobs[0].input.where, 'cloud');
  assertEquals(fromLibrary.jobs[0].input.library, [{ id: '00000000-0000-4000-8000-000000000009', name: 'plan.pdf' }]);
  assertEquals(fromLibrary.jobs[0].input.files, undefined);
  assert(fromLibrary.notes.some((n: string) => n.startsWith('From your Library: plan.pdf.')));
  assertEquals(validateBrowserTask(fromLibrary.jobs[0].input), null);

  assertEquals(validateBrowserTask({ goal: 'Apply for it', start_url: 'https://a.example', where: 'cloud', files: ['cv.pdf'] }),
    'Files from your computer need the browser on your own computer. Files in your ARO Library work in the cloud browser too.');
  assertEquals(validateBrowserTask({ goal: 'Apply for it', start_url: 'https://a.example', library: [{ id: 'nope', name: 'cv.pdf' }] }),
    'Library files are up to 5 files from your ARO Library.');
  assertEquals(validateBrowserTask({ goal: 'Apply for it', start_url: 'https://a.example', where: 'moon' }), 'Where must be computer or cloud.');
  assertEquals(validateBrowserTask({ goal: 'Apply for it', start_url: 'https://a.example', where: 'cloud' }), null);

  assertEquals(cloudFromEnv(env)?.base, 'https://api.runpod.ai/v2/cloudtest');
  assertEquals(cloudFromEnv(env)?.bridgeUrl, 'https://proj.supabase.co/functions/v1/aro-bridge');
  assertEquals(cloudFromEnv((n) => (n === 'ARO_CLOUD_BROWSER' ? 'off' : ENV[n])), null, 'switch');
  assertEquals(cloudFromEnv((n) => (n === 'ARO_CLOUD_BROWSER_ENDPOINT_ID' ? undefined : ENV[n]))?.base, 'https://api.runpod.ai/v2/ibq00z7ixx763v', "ARO's own endpoint by default");
  assertEquals(cloudFromEnv((n) => (n === 'SANDBOX_API_KEY' ? undefined : ENV[n])), null, 'no key, no cloud');
});
