// Live browser take-over (platform stage 8): the control lock, the user's own input from the app, hand-back, pause,
// and that what the user types is never kept and never reaches a model. Runs browser.task against a fake computer
// answering with the real recorded Playwright MCP 0.0.86 outputs, through the real aro-jobs handler.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as bridgeFn } from '../aro-bridge/handler.ts';
import { handleRequest as jobsApi } from '../aro-jobs/handler.ts';
import { LIVE_ENGINES } from '../aro-jobs/engines.ts';
import { runJob } from '../aro-jobs/runner.ts';
import { classifyBrowserCall, emptyBrowserState, isBrowserTool, parseSnapshot, scrubSnapshot } from '../_shared/browser/policy.ts';
import { parseUserActions } from '../_shared/browser/control.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import { scriptedModel } from './agent_harness.ts';
import { type TestDb, testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const env = (n: string) => ({ SUPABASE_URL: 'https://proj.supabase.co' } as Record<string, string>)[n];
const ARO: Endpoint = { provider: 'aro', kind: 'openai', baseUrl: 'https://aro.example/v1', apiKey: 'k', model: 'aro-1.5', servedBy: 'aro' };
const REC = JSON.parse(await Deno.readTextFile(new URL('./fixtures/playwright_mcp_0.0.86.json', import.meta.url))).calls as { name: string; args: Record<string, any>; text: string }[];
const SITE = 'http://127.0.0.1:8765/';
const JPEG = btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 9, 9, 0xff, 0xd9));

const NAMES = ['browser_navigate', 'browser_snapshot', 'browser_type', 'browser_click', 'browser_press_key', 'browser_navigate_back'];
const toolsOf = (names: string[]) => names.map((name) => ({ server: 'browser', name, description: name, inputSchema: { type: 'object', properties: {} }, readOnly: name === 'browser_snapshot' }));

function answer(c: { tool: string; args: Record<string, any> }, page: { url: string }) {
  if (c.tool === 'aro_user_input') {
    return { content: [{ type: 'text', text: `### Done\n### Page\n- Page URL: ${page.url}\n- Page Title: Grant application` }, { type: 'image', data: JPEG, mimeType: 'image/jpeg' }] };
  }
  const pick = (pred: (r: typeof REC[number]) => boolean) => REC.find((r) => r.name === c.tool && pred(r));
  let rec;
  if (c.tool === 'browser_navigate') { rec = pick((r) => r.args.url === c.args.url); page.url = c.args.url; }
  else if (c.tool === 'browser_snapshot') rec = REC.filter((r) => r.name === 'browser_snapshot' && r.text.includes(`Page URL: ${page.url}`)).at(page.url.endsWith('apply.html') ? -1 : 0);
  else rec = pick(() => true);
  return { content: [{ type: 'text', text: rec?.text ?? '### Error\nno recording' }] };
}

const bridgePost = (db: TestDb, body: Record<string, unknown>, token?: string) =>
  bridgeFn(new Request('http://localhost/aro-bridge', { method: 'POST', body: JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} }),
    { verify: () => Promise.resolve({ uid: 'u1' } as any), db, env, sleep: () => Promise.resolve() }).then((r) => r.json());

async function setup(script: Parameters<typeof scriptedModel>[0], opts: { takeover?: boolean; start?: string } = {}) {
  const db = await testDb();
  const { code } = await bridgePost(db, { action: 'pair_start' });
  const { token } = await bridgePost(db, { action: 'pair', code, name: 'Home PC' });
  await bridgePost(db, { action: 'poll', tools: toolsOf(opts.takeover === false ? NAMES : [...NAMES, 'aro_user_input']) }, token);
  const ran: any[] = [];
  const page = { url: '' };
  const sleep = async () => {
    const { call } = await bridgePost(db, { action: 'poll' }, token);
    if (!call) return;
    ran.push(call);
    await bridgePost(db, { action: 'result', id: call.id, ok: true, result: answer(call, page) }, token);
  };
  const model = scriptedModel(script);
  const created = await db.rpc<any>('aro_job_plan_create', {
    p_user: 'u1', p_plan: { title: 'Browser', jobs: [{ engine: 'browser.task', input: { goal: 'Fill in the grant application.', start_url: opts.start ?? SITE + 'apply.html' } }] }, p_approve: true,
  });
  const id = created.plan.jobs[0].id as string;
  const deps = () => ({
    db, engines: LIVE_ENGINES, deadline: Date.now() + 120_000,
    context: (_j: unknown, timeLeft: () => number) => ({
      endpoints: [ARO], web: { env: () => undefined }, timeLeft, db, sleep,
      fetchImpl: (async (_u: string, init: RequestInit) => Response.json(model.handler(JSON.parse(String(init.body))))) as typeof fetch,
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
  const api = (body: Record<string, unknown>, uid = 'u1') => jobsApi(new Request('http://localhost/aro-jobs', {
    method: 'POST', headers: { 'content-type': 'application/json', Authorization: 'Bearer t' }, body: JSON.stringify(body),
  }), { verify: () => Promise.resolve({ uid } as any), db, env: () => undefined, engines: {}, storage: null, model3d: null, sleep } as any)
    .then(async (res) => ({ status: res.status, ...(await res.json()) }));
  // No background runner here: the test moves the job itself, with the live engines.
  const done = () => db.pg.close();
  return { db, ran, page, model, id, get, runUntilStill, api, done };
}

const ranTools = (ran: any[]) => ran.map((c) => c.tool.replace('browser_', ''));

Deno.test({ name: 'take-over: the user takes control at an approval, uses the page, hands back; ARO drops its plan and reads the page again', ...pg, fn: async () => {
  const t = await setup([
    { calls: [{ name: 'browser_click', args: { element: 'Submit application', target: 'e18' } }] },
    { calls: [{ name: 'finish', args: { summary: 'You filled it in yourself; nothing was sent by ARO.' } }] },
  ]);
  let job = await t.runUntilStill();
  assertEquals(job.output.waiting.kind, 'approval');
  assertEquals(job.output.takeover, true, 'the browser offers take-over');

  // Not before taking control.
  assertEquals((await t.api({ action: 'browser_input', id: t.id, actions: [{ type: 'tap', x: 10, y: 10 }] })).error, 'Take control first.');

  const taken = await t.api({ action: 'browser_control', id: t.id, op: 'take' });
  assertEquals(taken.status, 200);
  assertEquals(taken.job.control.owner, 'user');
  assertEquals(taken.job.state, 'waiting_for_user_approval', 'the approval card stays; nothing runs');

  const before = t.ran.length;
  const input = await t.api({ action: 'browser_input', id: t.id, actions: [{ type: 'tap', x: 200, y: 140 }, { type: 'text', text: 'Ada Lovelace' }, { type: 'key', key: 'Tab' }] });
  assertEquals(input.status, 200);
  assertEquals(input.frame, { mime: 'image/jpeg', data: JPEG });
  assertEquals(input.url, SITE + 'apply.html');
  assertEquals(t.ran.length, before + 1);
  assertEquals(t.ran.at(-1).tool, 'aro_user_input');
  assertEquals(t.ran.at(-1).args.actions[1], { type: 'text', text: 'Ada Lovelace' }, 'the computer got what was typed');
  // ...and the server kept none of it.
  const calls = await t.db.sql<any>("select args, result from aro_bridge_calls where tool = 'aro_user_input'");
  assertEquals(calls.length, 1);
  assertEquals(calls[0].args, { forgotten: true });
  assertEquals(calls[0].result, null);
  const audit = await t.db.sql<any>("select action, detail from aro_audit_log where action like 'browser.%' order by id");
  assertFalse(JSON.stringify(audit).includes('Ada'), 'nothing typed in the activity log');

  // A fresh picture only: not counted as using the page.
  assertEquals((await t.api({ action: 'browser_input', id: t.id, actions: [] })).status, 200);

  const back = await t.api({ action: 'browser_control', id: t.id, op: 'give_back' });
  assertEquals(back.status, 200);
  assertEquals(back.job.control.owner, 'aro');
  assertEquals((await t.api({ action: 'browser_input', id: t.id, actions: [{ type: 'back' }] })).error, 'Take control first.');

  job = await t.runUntilStill();
  assertEquals(job.state, 'completed', JSON.stringify({ e: job.error, o: job.output, log: job.step_state?.log }).slice(0, 1500));
  const log = job.output.steps as any[];
  assert(log.some((e) => e.result === 'by_you' && e.what === 'You used the page (1 action)'), JSON.stringify(log));
  assert(log.some((e) => e.tool === 'browser_click' && e.result === 'declined' && e.note === 'dropped: you used the page'));
  assertFalse(ranTools(t.ran).includes('click'), 'the planned Submit was never pressed');
  assertEquals(ranTools(t.ran).at(-1), 'snapshot', 'the page was read again after the hand-back');
  assertStringIncludes(t.model.seen[1].messages.at(-1).content, 'took control and used the page themselves');
  assertEquals((await t.db.sql<any>("select action, detail from aro_audit_log where action like 'browser.%' order by id")).map((r: any) => [r.action, r.detail]),
    [['browser.control_taken', {}], ['browser.control_returned', { inputs: 1 }]]);
  await t.done();
} });

Deno.test({ name: 'take-over: taken while ARO works, ARO stops before its next action; giving back without touching keeps its plan', ...pg, fn: async () => {
  const t = await setup([
    { calls: [{ name: 'browser_type', args: { element: 'Full name', target: 'e6', text: 'Test Person' } }] },
    { calls: [{ name: 'finish', args: { summary: 'Filled in the name.' } }] },
  ]);
  // The user takes control before ARO's first step runs.
  assertEquals((await t.api({ action: 'browser_control', id: t.id, op: 'take' })).status, 200);
  let job = await t.runUntilStill();
  assertEquals(job.output.task_state, 'USER_CONTROLLING');
  assertEquals(job.output.waiting.kind, 'control');
  assertEquals(t.ran.length, 0, 'nothing reached the browser: not even the first page');

  await t.api({ action: 'browser_control', id: t.id, op: 'give_back' });
  job = await t.runUntilStill();
  assertEquals(job.state, 'completed', JSON.stringify({ e: job.error, o: job.output, log: job.step_state?.log }).slice(0, 1500));
  assertEquals(ranTools(t.ran), ['navigate', 'snapshot', 'type', 'snapshot']);
  await t.done();
} });

Deno.test({ name: 'take-over: pause stops ARO; nobody can type; carry on resumes', ...pg, fn: async () => {
  const t = await setup([
    { calls: [{ name: 'finish', args: { summary: 'Read the form.' } }] },
  ]);
  assertEquals((await t.api({ action: 'browser_control', id: t.id, op: 'pause' })).job.control.owner, 'paused');
  let job = await t.runUntilStill();
  assertEquals(job.output.task_state, 'PAUSED');
  assertEquals(job.output.waiting.kind, 'paused');
  assertEquals((await t.api({ action: 'browser_input', id: t.id, actions: [{ type: 'tap', x: 1, y: 1 }] })).error, 'Take control first.');
  await t.api({ action: 'browser_control', id: t.id, op: 'give_back' });
  job = await t.runUntilStill();
  assertEquals(job.state, 'completed', JSON.stringify({ e: job.error, o: job.output, log: job.step_state?.log }).slice(0, 1500));
  await t.done();
} });

Deno.test({ name: 'take-over: only your own unfinished task; input only while the task waits; older bridges are told to update', ...pg, fn: async () => {
  const t = await setup([{ calls: [{ name: 'finish', args: { summary: 'Done.' } }] }], { takeover: false, start: SITE + 'challenge.html' });
  let job = await t.runUntilStill();
  // Without take-over on the computer, the human check says to use the window, as before.
  assertEquals(job.output.takeover, false);
  assertStringIncludes(job.output.waiting.text, 'in the browser window on your computer');
  assertEquals((await t.api({ action: 'browser_control', id: t.id, op: 'take' }, 'u2')).status, 404, 'someone else\'s task');
  assertEquals((await t.api({ action: 'browser_control', id: t.id, op: 'drive' })).status, 400);
  await t.api({ action: 'browser_control', id: t.id, op: 'take' });
  const old = await t.api({ action: 'browser_input', id: t.id, actions: [{ type: 'tap', x: 1, y: 1 }] });
  assertEquals(old.status, 409);
  assertStringIncludes(old.error, 'ARO Bridge 1.7.0 or newer');
  assertEquals((await t.api({ action: 'browser_input', id: t.id, actions: [{ type: 'key', key: 'F12' }] })).status, 400);

  // While the task runs (not waiting), input is refused.
  await t.db.sql(`update aro_jobs set state = 'running' where id = '${t.id}'`);
  assertStringIncludes((await t.api({ action: 'browser_input', id: t.id, actions: [] })).error, 'finishing its step');
  await t.db.sql(`update aro_jobs set state = 'cancelled' where id = '${t.id}'`);
  assertEquals((await t.api({ action: 'browser_control', id: t.id, op: 'give_back' })).error, 'This task has finished.');
  job = (await t.api({ action: 'job_get', id: t.id })).job;
  assertEquals(job.control, undefined, 'finished tasks have no control state');
  // The wipe only touches take-over calls.
  await t.db.sql(`insert into aro_bridge_calls (user_id, bridge_id, server, tool, args) select 'u1', id, 'browser', 'browser_type', '{"text":"x"}' from aro_bridges limit 1`);
  const [other] = await t.db.sql<any>("select id from aro_bridge_calls where tool = 'browser_type'");
  assertEquals(await t.db.rpc('aro_bridge_call_forget', { p_user: 'u1', p_id: other.id }), false);
  await t.done();
} });

Deno.test({ name: 'take-over: with it, a human check tells the user to take control', ...pg, fn: async () => {
  const t = await setup([{ calls: [{ name: 'finish', args: { summary: 'Done.' } }] }], { start: SITE + 'challenge.html' });
  const job = await t.runUntilStill();
  assertEquals(job.output.waiting.kind, 'user');
  assertStringIncludes(job.output.waiting.text, 'tap Take control, or use the browser window on your computer');
  assertEquals(t.model.seen.length, 0, 'still caught by code before any model call');
  await t.done();
} });

Deno.test('card, bank, password and code values never reach a model or the saved state', () => {
  const snap = [
    '- textbox "Full name" [ref=e6]: Ada Lovelace',
    '- textbox "Card number" [ref=e7]: 4242 4242 4242 4242',
    '- textbox "Security code (CVC)" [active] [ref=e8]: 123',
    '- textbox "Password" [ref=e9]: hunter2',
    "await page.getByRole('textbox', { name: 'Card number' }).fill('4242 4242 4242 4242');",
    "await page.getByRole('textbox', { name: 'Full name' }).fill('Ada Lovelace');",
  ].join('\n');
  const clean = scrubSnapshot(snap);
  assertFalse(clean.includes('4242') || clean.includes('123') || clean.includes('hunter2'), clean);
  assertStringIncludes(clean, '- textbox "Card number" [ref=e7]: (hidden)');
  assertStringIncludes(clean, '- textbox "Full name" [ref=e6]: Ada Lovelace');
  assertStringIncludes(clean, ".fill('(hidden)');");
  const refs = parseSnapshot(snap);
  assertEquals(refs.e6.value, 'Ada Lovelace');
  assertEquals(refs.e7.value, undefined);
  assertEquals(refs.e9.value, undefined);
  // Clicking by screen position is for the user only.
  for (const tool of ['browser_mouse_click_xy', 'browser_mouse_wheel', 'aro_user_input']) {
    assert(isBrowserTool(tool));
    assertEquals(classifyBrowserCall(emptyBrowserState(), tool, { x: 1, y: 1 }).level, 'blocked', tool);
  }
});

Deno.test('take-over input is checked on the server too', () => {
  assertEquals(parseUserActions([{ type: 'tap', x: 3.6, y: 4 }, { type: 'scroll', dy: 120 }, { type: 'key', key: 'Shift+Tab' }]),
    [{ type: 'tap', x: 4, y: 4 }, { type: 'scroll', dx: 0, dy: 120 }, { type: 'key', key: 'Shift+Tab' }]);
  assertEquals(parseUserActions(undefined), []);
  assertEquals(parseUserActions([{ type: 'text', text: 'x'.repeat(501) }]), 'Send at most 500 characters at a time.');
  assertEquals(parseUserActions([{ type: 'tap', x: 1 }]), 'A tap needs a place on the page.');
  assertEquals(parseUserActions([{ type: 'run', code: 'x' }]), 'Use tap, text, key, scroll or back.');
  assertEquals(parseUserActions('tap'), 'Send the input as a list of actions.');
});
