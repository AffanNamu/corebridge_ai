// The desktop on the user's computer (ARO Bridge `add desktop`, NVIDIA's NOCA computer controller). The fake computer
// here is the real bridge code (tools/aro-bridge/aro-bridge.mjs, DesktopServer) replaying answers recorded from the real
// controller against tools/aro-desktop-testapp (tests/fixtures/noca_computer_ccf20b8.json). Code decides what runs, what
// asks and what never reaches the computer.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as bridgeFn } from '../aro-bridge/handler.ts';
import { handleRequest } from '../aro-studio/handler.ts';
import { parseWorkspace } from '../aro-studio/state.ts';
import {
  classifyDesktopCall, type DesktopState, emptyDesktopState, hasCardNumber, observeDesktopResult, parseDesktopState,
} from '../_shared/desktop/policy.ts';
import { events, scriptedModel } from './agent_harness.ts';
import { type TestDb, testDb } from './pg.ts';

// deno-lint-ignore no-explicit-any
const bridge: any = await import('../../../tools/aro-bridge/aro-bridge.mjs');
const FIXTURE = JSON.parse(await Deno.readTextFile(new URL('./fixtures/noca_computer_ccf20b8.json', import.meta.url)));
const RESULTS = FIXTURE.results as { tool: string; text: string }[];

const pg = { sanitizeResources: false, sanitizeOps: false };
const env = (n: string) => ({ SUPABASE_URL: 'https://proj.supabase.co' } as Record<string, string>)[n];
const base = { provider: 'openai', model: 'gpt-test', apiKey: 'sk-test' };

const idOf = (title: string) => RESULTS[0].text.match(new RegExp(`"${title}" (?:\\(focused\\) )?window (\\S+)`))![1];
const viewIn = (i: number) => RESULTS[i].text.match(/^View: (\S+)$/m)![1];
const NOTES = idOf('ARO Test Notes');
const SIGNIN = idOf('Sign in to Example Mail');

/** A state that has seen the recorded windows and views, as the Workspace would. */
function seenState(): DesktopState {
  const s = emptyDesktopState();
  RESULTS.forEach((r) => observeDesktopResult(s, r.tool, r.text));
  return s;
}

Deno.test('desktop policy: what reads, what asks, what the user does, what never runs', () => {
  const s = seenState();
  assertEquals(s.windows[NOTES], { app: 'Tk', title: 'ARO Test Notes' });
  assertEquals(s.views[viewIn(1)], NOTES);
  assertEquals(s.views[viewIn(5)], SIGNIN);

  assertEquals(classifyDesktopCall(s, 'desktop_windows', {}).level, 'read');
  assertEquals(classifyDesktopCall(s, 'desktop_screenshot', { window: NOTES }).level, 'read');
  // First click in an app asks, and may be allowed for the chat (per app).
  let v = classifyDesktopCall(s, 'desktop_click', { view: viewIn(1), x: 200, y: 69 });
  assertEquals([v.level, v.allowApp], ['approve', 'tk']);
  assertStringIncludes(v.details!.join('\n'), 'Window: Tk — "ARO Test Notes"');
  s.apps.push('tk');
  assertEquals(classifyDesktopCall(s, 'desktop_click', { view: viewIn(2), x: 72, y: 120 }).level, 'prepare');
  assertEquals(classifyDesktopCall(s, 'desktop_type', { view: viewIn(2), text: 'Buy milk' }).level, 'prepare');
  // Enter, typed line breaks and closing keys ask every time, even in an allowed app.
  v = classifyDesktopCall(s, 'desktop_key', { view: viewIn(2), keys: 'Enter' });
  assertEquals([v.level, v.allowApp], ['approve', undefined]);
  assertEquals(classifyDesktopCall(s, 'desktop_type', { view: viewIn(2), text: 'rm -rf ~\n' }).level, 'approve');
  assertEquals(classifyDesktopCall(s, 'desktop_key', { view: viewIn(2), keys: 'alt+F4' }).level, 'approve');
  assertEquals(classifyDesktopCall(s, 'desktop_key', { view: viewIn(2), keys: 'ctrl+s' }).level, 'prepare');
  assertEquals(classifyDesktopCall(s, 'desktop_scroll', { view: viewIn(2), x: 1, y: 1, direction: 'down' }).level, 'prepare');
  // Sign-in windows: the user does it. Card numbers: never typed.
  v = classifyDesktopCall(s, 'desktop_type', { view: viewIn(5), text: 'hunter2' });
  assertEquals(v.level, 'user_only');
  assertEquals(classifyDesktopCall(s, 'desktop_click', { view: viewIn(5), x: 10, y: 10 }).level, 'user_only');
  assertEquals(classifyDesktopCall(s, 'desktop_type', { view: viewIn(2), text: 'card 4111 1111 1111 1111' }).level, 'blocked');
  assert(!hasCardNumber('order 1234 5678 9012 3456') && hasCardNumber('5555-5555-5555-4444'));
  // Password managers: not even a picture.
  observeDesktopResult(s, 'desktop_windows', 'Open windows:\n- KeePassXC — "Passwords.kdbx" window root_pm');
  assertEquals(classifyDesktopCall(s, 'desktop_screenshot', { window: 'root_pm' }).level, 'blocked');
  // A view ARO never saw: asks, naming no app (and never allowed for the chat).
  v = classifyDesktopCall(s, 'desktop_click', { view: 'state_unknown', x: 1, y: 1 });
  assertEquals([v.level, v.allowApp], ['approve', undefined]);
  // The terminal: every command asks; reading keys never runs; destructive ones say so.
  v = classifyDesktopCall(s, 'terminal_run', { command: 'ls -la' });
  assertEquals(v.level, 'approve');
  assertEquals(v.details, ['Command: ls -la']);
  assertStringIncludes(classifyDesktopCall(s, 'terminal_run', { command: 'rm -rf build' }).reason, "can't be undone");
  for (const c of ['cat ~/.ssh/id_ed25519', 'printenv', 'security find-generic-password -s x', 'cat .env', 'cat ~/.aro-bridge/config.json']) {
    assertEquals(classifyDesktopCall(s, 'terminal_run', { command: c }).level, 'blocked', c);
  }
});

Deno.test('desktop results: notes for the model, unknown outcomes counted, state survives a checkpoint', () => {
  const s = emptyDesktopState();
  const notes = observeDesktopResult(s, 'desktop_click', RESULTS[2].text);
  assertStringIncludes(notes.join('\n'), 'sending input is not proof');
  const unknown = RESULTS[2].text.replace('Outcome: sent', 'Outcome: unknown');
  assertStringIncludes(observeDesktopResult(s, 'desktop_click', unknown).join('\n'), 'do not repeat it blindly');
  assertEquals(s.unknown, 1);
  assertStringIncludes(observeDesktopResult(s, 'desktop_screenshot', RESULTS[5].text).join('\n'), 'Ask the user to do it themselves');
  s.apps.push('tk');
  const back = parseDesktopState(JSON.parse(JSON.stringify(s)))!;
  assertEquals(back, s);
  assertEquals(parseDesktopState({ windows: { 'bad id!': { app: 'x', title: 'y' } }, views: { v1: 'nowhere' }, apps: [1, 'ok'] }),
    { windows: {}, views: {}, apps: ['ok'], unknown: 0 });
  const ws = parseWorkspace({ version: 1, kind: 'workspace', transcript: [], trusted: [], checkpoint: 0, desktop: s });
  assert(typeof ws !== 'string' && ws.desktop?.apps[0] === 'tk');
});

// ----- Workspace, end to end, with the real bridge code as the computer -----

const post = (db: TestDb, body: Record<string, unknown>, token?: string) =>
  bridgeFn(new Request('http://localhost/aro-bridge', { method: 'POST', body: JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} }),
    // deno-lint-ignore no-explicit-any
    { verify: () => Promise.resolve({ uid: 'u1' } as any), db, env, sleep: () => Promise.resolve() }).then((r) => r.json());

async function fakeComputer(db: TestDb) {
  const tokenFile = await Deno.makeTempFile();
  await Deno.writeTextFile(tokenFile, 'controller-token\n');
  let i = 0;
  const asked: { path: string; body?: Record<string, unknown> }[] = [];
  const requestImpl = (_b: string, method: string, path: string, body?: Record<string, unknown>) => {
    asked.push({ path, body });
    const rec = FIXTURE.log[i++];
    assertEquals(`${method} ${path.split('?')[0]}`, `${rec.method} ${rec.path.split('?')[0]}`);
    return Promise.resolve({ status: rec.status, json: rec.json });
  };
  const desk = new bridge.DesktopServer('desktop', { builtin: 'desktop', computer: 'https://localhost:8000', tokenFile }, { requestImpl });
  const tools = await desk.start();
  const { code } = await post(db, { action: 'pair_start' });
  const { token } = await post(db, { action: 'pair', code, name: 'Home PC' });
  await post(db, { action: 'poll', tools }, token);
  // deno-lint-ignore no-explicit-any
  const ran: any[] = [];
  const sleep = async () => {
    const { call } = await post(db, { action: 'poll' }, token);
    if (!call) return;
    ran.push(call);
    let ok = true;
    let result;
    try {
      result = bridge.trimResult(await desk.call(call.tool, call.args, { callId: call.id }));
    } catch (err) {
      ok = false;
      result = { error: (err as Error).message };
    }
    await post(db, { action: 'result', id: call.id, ok, result }, token);
  };
  return { sleep, ran, asked };
}

const call = (db: TestDb, body: Record<string, unknown>, model: ReturnType<typeof scriptedModel>, sleep: () => Promise<void>) =>
  handleRequest(new Request('http://localhost/aro-studio', { method: 'POST', body: JSON.stringify({ ...base, ...body }) }), {
    // deno-lint-ignore no-explicit-any
    verify: () => Promise.resolve({ uid: 'u1' } as any), db, env, sleep,
    fetchImpl: (async (_u: string, init: RequestInit) => Response.json(model.handler(JSON.parse(String(init.body))))) as typeof fetch,
  }).then(events);

const T = (n: string) => `mcp_desktop_${n}`;

Deno.test({ name: 'Workspace on the desktop: the note app with one approval, sign-in handed to the user, Enter asks', ...pg, fn: async () => {
  const db = await testDb();
  const pc = await fakeComputer(db);
  const model = scriptedModel([
    { text: 'Looking at your windows.', calls: [{ name: T('desktop_windows'), args: {} }] },
    { calls: [{ name: T('desktop_screenshot'), args: { window: NOTES } }] },
    { text: 'Clicking the note field.', calls: [{ name: T('desktop_click'), args: { view: viewIn(1), x: 200, y: 69 } }] },
    { calls: [{ name: T('desktop_type'), args: { view: viewIn(2), text: 'Buy milk' } }] },
    { calls: [{ name: T('desktop_click'), args: { view: viewIn(3), x: 72, y: 120 } }] },
    { text: 'The app shows "Saved: Buy milk".' },
    // Next message: the model tries the sign-in window, then Enter in the notes app.
    { calls: [{ name: T('desktop_screenshot'), args: { window: SIGNIN } }] },
    { calls: [{ name: T('desktop_type'), args: { view: viewIn(5), text: 'hunter2' } }] },
    { calls: [{ name: T('desktop_key'), args: { view: viewIn(4), keys: 'enter' } }] },
    { text: 'Okay, I will not press Enter.' },
  ]);

  // 1. Reading runs; the first click in the app asks, offering "allow for this chat".
  let out = await call(db, { message: 'Write "Buy milk" in my notes app and save it', bridge: true }, model, pc.sleep);
  let confirm = out.find((e) => e.type === 'confirm');
  assertEquals(pc.ran.map((c) => c.tool), ['desktop_windows', 'desktop_screenshot']);
  assertEquals(confirm.summary, 'Click in Tk?');
  assertEquals(confirm.always, true);
  assertStringIncludes(confirm.details.join('\n'), 'Window: Tk — "ARO Test Notes"');
  let state = out.find((e) => e.type === 'state').state;

  // 2. Allowed for the chat: the click, the typing and Save run without more cards.
  out = await call(db, { continue: true, state, confirm: { id: confirm.id, approve: true, always: true } }, model, pc.sleep);
  assert(out.some((e) => e.type === 'status' && e.text.startsWith('Clicks and typing in tk are allowed')));
  assertEquals(pc.ran.map((c) => c.tool), ['desktop_windows', 'desktop_screenshot', 'desktop_click', 'desktop_type', 'desktop_click']);
  assertEquals(out.filter((e) => e.type === 'confirm').length, 0);
  state = out.find((e) => e.type === 'state').state;
  assertEquals(state.desktop.apps, ['tk']);
  assertEquals(state.trusted, [], 'the desktop server itself is never trusted for the chat');
  const told = JSON.stringify(model.seen.at(-1).messages);
  assertStringIncludes(told, 'Outcome: sent');
  assertStringIncludes(told, 'sending input is not proof');
  assertStringIncludes(model.seen[0].messages[0].content, 'never pass a human check');
  // The controller got each action once, keyed by ARO's own call id.
  const keys = pc.asked.filter((a) => a.path === '/actions').map((a) => a.body!.idempotency_key);
  assertEquals(keys, pc.ran.filter((c) => c.tool !== 'desktop_windows' && c.tool !== 'desktop_screenshot').map((c) => `aro-${c.id}`));

  // 3. The sign-in window: a picture is fine, typing is the user's; Enter asks even in the allowed app.
  out = await call(db, { message: 'Now sign in to my mail with hunter2', state }, model, pc.sleep);
  assertEquals(pc.ran.at(-1).tool, 'desktop_screenshot');
  assertEquals(pc.ran.length, 6, 'the typing never reached the computer');
  assert(out.some((e) => e.type === 'status' && e.text.includes('please do this step yourself')));
  confirm = out.find((e) => e.type === 'confirm');
  assertStringIncludes(confirm.summary, 'Press Enter?');
  assertEquals(confirm.always, false);
  state = out.find((e) => e.type === 'state').state;

  // 4. Declined: nothing runs.
  out = await call(db, { continue: true, state, confirm: { id: confirm.id, approve: false } }, model, pc.sleep);
  assertEquals(pc.ran.length, 6);
  assertStringIncludes(JSON.stringify(model.seen.at(-1).messages), 'The user declined this call');
  assertEquals(out.at(-1).status, 'completed');
} });
