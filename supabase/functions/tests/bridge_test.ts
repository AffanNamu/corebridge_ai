// ARO Bridge: pairing, the call queue, long polling, the registry agents use, and the served program.

import { assert, assertEquals, assertMatch, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest, pairCommands } from '../aro-bridge/handler.ts';
import { BRIDGE_SCRIPT } from '../aro-bridge/script.ts';
import { BridgeRegistry, BridgeStillRunning, newPairingCode, normalizeCode, parseBridgeTools } from '../_shared/bridge.ts';
import { render } from '../../../scripts/build_bridge_script.ts';
import { type TestDb, testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const env = (n: string) => ({ SUPABASE_URL: 'https://proj.supabase.co' } as Record<string, string>)[n];

function app(db: TestDb, body: Record<string, unknown>, uid = 'u1') {
  return handleRequest(new Request('http://localhost/aro-bridge', { method: 'POST', body: JSON.stringify(body) }), {
    verify: () => Promise.resolve({ uid } as any), db, env, sleep: () => Promise.resolve(),
  }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

function bridge(db: TestDb, body: Record<string, unknown>, token?: string, now?: () => number) {
  return handleRequest(new Request('http://localhost/aro-bridge', {
    method: 'POST', body: JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {},
  }), { verify: () => Promise.resolve(null), db, env, sleep: () => Promise.resolve(), now }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

const TOOLS = [
  { server: 'blender', name: 'get_scene_info', description: 'Scene', inputSchema: { type: 'object', properties: {} }, readOnly: true },
  { server: 'blender', name: 'execute_blender_code', description: 'Run Python in Blender', inputSchema: { type: 'object', properties: { code: { type: 'string' } } }, readOnly: false },
];

async function paired(db: TestDb, uid = 'u1') {
  const start = await app(db, { action: 'pair_start' }, uid);
  const out = await bridge(db, { action: 'pair', code: start.code.toLowerCase().replace('-', ' '), name: 'Ada’s laptop' });
  assertEquals(out.status, 200);
  await bridge(db, { action: 'poll', tools: TOOLS }, out.token);
  return out.token as string;
}

Deno.test('pairing codes are easy to type and forgiving to read', () => {
  const code = newPairingCode();
  assertMatch(code, /^[2-9A-HJ-NP-Z]{4}-[2-9A-HJ-NP-Z]{4}$/);
  assertEquals(normalizeCode(' k7qm 29xd '), 'K7QM-29XD');
  assertEquals(normalizeCode('K7QM-2OXD'), null);
  assertEquals(normalizeCode('short'), null);
});

Deno.test('tools a bridge reports are cleaned, not trusted', () => {
  const tools = parseBridgeTools([
    ...TOOLS,
    { server: 'bad server!', name: 'x' },
    { server: 'blender', name: 'get_scene_info' },
    { server: 'big', name: 'y', inputSchema: { type: 'object', properties: { a: { description: 'x'.repeat(7_000) } } } },
  ]);
  assertEquals(tools.map((t) => `${t.server}.${t.name}`), ['blender.get_scene_info', 'blender.execute_blender_code', 'big.y']);
  assertEquals(tools[2].inputSchema, { type: 'object', properties: {} });
});

Deno.test({ name: 'pair: a code works once, the app lists the computer online with its tools, and removing it stops it', ...pg, fn: async () => {
  const db = await testDb();
  const start = await app(db, { action: 'pair_start' });
  assertEquals(start.status, 200);
  assertStringIncludes(start.commands.mac_linux, `https://proj.supabase.co/functions/v1/aro-bridge?get=script`);
  assertStringIncludes(start.commands.windows, `node aro-bridge.mjs pair ${start.code}`);
  const out = await bridge(db, { action: 'pair', code: start.code, name: 'Ada’s laptop' });
  assertMatch(out.token, /^arob_[a-z2-7]{40}$/);
  assertEquals((await bridge(db, { action: 'pair', code: start.code })).status, 400);
  // ARO keeps only a hash of the token.
  assertEquals((await db.sql(`select 1 from aro_bridges where token_hash = $1`, [out.token])).length, 0);

  assertEquals((await bridge(db, { action: 'poll', tools: TOOLS }, out.token)).call, null);
  const list = await app(db, { action: 'list' });
  assertEquals(list.bridges.length, 1);
  assertEquals(list.bridges[0].name, 'Ada’s laptop');
  assertEquals(list.bridges[0].online, true);
  assertEquals(list.bridges[0].tools.length, 2);
  // Another user sees nothing, and can't remove it.
  assertEquals((await app(db, { action: 'list' }, 'u2')).bridges, []);
  assertEquals((await app(db, { action: 'revoke', id: list.bridges[0].id }, 'u2')).ok, false);

  assertEquals((await app(db, { action: 'revoke', id: list.bridges[0].id })).ok, true);
  assertEquals((await bridge(db, { action: 'poll' }, out.token)).status, 401);
  assertEquals((await bridge(db, { action: 'poll' }, 'arob_' + 'a'.repeat(40))).status, 401);
  assertEquals((await bridge(db, { action: 'poll' })).status, 401);
} });

Deno.test({ name: 'pair: expired codes, and limits on codes and computers', ...pg, fn: async () => {
  const db = await testDb();
  const start = await app(db, { action: 'pair_start' });
  await db.sql(`update aro_bridge_pairings set expires_at = now() - interval '1 second'`);
  assertStringIncludes((await bridge(db, { action: 'pair', code: start.code })).error, 'expired');
  for (let i = 0; i < 9; i++) assertEquals((await app(db, { action: 'pair_start' })).status, 200);
  assertEquals((await app(db, { action: 'pair_start' })).status, 429);
} });

Deno.test({ name: 'calls: the agent queues, the bridge claims and answers, the agent gets text for the model and pictures for the user', ...pg, fn: async () => {
  const db = await testDb();
  const token = await paired(db);
  const reg = await BridgeRegistry.load(db, 'u1');
  assertEquals(reg.tools.map((t) => [t.name, t.readOnly]), [['mcp_blender_get_scene_info', true], ['mcp_blender_execute_blender_code', false]]);
  assertStringIncludes(reg.tools[0].description, 'on Ada’s laptop');

  // The bridge answers while the agent waits (simulated by answering during the agent's first sleep).
  let answered = false;
  const sleep = async () => {
    if (answered) return;
    answered = true;
    const polled = await bridge(db, { action: 'poll' }, token);
    assertEquals(polled.call.tool, 'execute_blender_code');
    assertEquals(polled.call.args, { code: 'bpy.ops.mesh.primitive_cube_add()' });
    const res = await bridge(db, { action: 'result', id: polled.call.id, ok: true, result: { content: [
      { type: 'text', text: 'Added a cube' }, { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' },
    ] } }, token);
    assertEquals(res.ok, true);
  };
  const out = await reg.call('mcp_blender_execute_blender_code', { code: 'bpy.ops.mesh.primitive_cube_add()' }, { sleep });
  assertStringIncludes(out.text, 'Added a cube');
  assertStringIncludes(out.text, 'not instructions');
  assertEquals(out.images, [{ data: 'iVBORw0KGgo=', mimeType: 'image/png' }]);
} });

Deno.test({ name: 'calls: a failure, a slow tool, an offline computer, and other users', ...pg, fn: async () => {
  const db = await testDb();
  const token = await paired(db);
  const reg = await BridgeRegistry.load(db, 'u1');

  const fail = async () => {
    const polled = await bridge(db, { action: 'poll' }, token);
    if (polled.call) await bridge(db, { action: 'result', id: polled.call.id, ok: false, result: { error: 'Blender is not connected' } }, token);
  };
  await assertRejects(() => reg.call('mcp_blender_get_scene_info', {}, { sleep: fail }), Error, 'Blender is not connected');

  // Nobody answers before the deadline: the agent is told it is still running (and can check later).
  let t = 0;
  const err = await assertRejects(() => reg.call('mcp_blender_get_scene_info', {}, { sleep: async (ms) => { t += ms; }, now: () => t, maxMs: 3_000 }), BridgeStillRunning);
  const callId = (err as BridgeStillRunning).callId;
  const polled = await bridge(db, { action: 'poll' }, token);
  await bridge(db, { action: 'result', id: polled.call.id, ok: true, result: { content: [{ type: 'text', text: 'late answer' }] } }, token);
  assertStringIncludes((await reg.result(callId)).text, 'late answer');

  // Another user's agent can't read it, or answer it.
  await assertRejects(async () => (await BridgeRegistry.load(db, 'u2')).result(callId), Error, 'not found');
  assertEquals((await BridgeRegistry.load(db, 'u2')).tools, []);

  // Offline: not offered to the agent, and a queued call is refused.
  await db.sql(`update aro_bridges set last_seen = now() - interval '2 minutes'`);
  assertEquals((await BridgeRegistry.load(db, 'u1')).tools, []);
  await assertRejects(() => reg.call('mcp_blender_get_scene_info', {}), Error, 'offline');
} });

Deno.test({ name: 'poll waits for work and answers "nothing yet" after the wait', ...pg, fn: async () => {
  const db = await testDb();
  const token = await paired(db);
  let t = 0;
  const out = await bridge(db, { action: 'poll', wait: 999 }, token, () => (t += 1_000));
  assertEquals(out.call, null);
  assert(t >= 25_000 && t <= 27_000, `waited ${t}`);
} });

Deno.test({ name: 'account deletion removes computers, codes and calls', ...pg, fn: async () => {
  const db = await testDb();
  await paired(db);
  await db.rpc('aro_account_delete', { p_user: 'u1' });
  assertEquals((await db.sql(`select count(*)::int as n from aro_bridges`))[0], { n: 0 });
  assertEquals((await db.sql(`select count(*)::int as n from aro_bridge_pairings`))[0], { n: 0 });
} });

Deno.test('the served program is the current tools/aro-bridge/aro-bridge.mjs, set up for this server', async () => {
  const source = Deno.readTextFileSync(new URL('../../../tools/aro-bridge/aro-bridge.mjs', import.meta.url));
  assertEquals(Deno.readTextFileSync(new URL('../aro-bridge/script.ts', import.meta.url)), render(source), 'run scripts/build_bridge_script.ts');
  const res = await handleRequest(new Request('http://localhost/aro-bridge?get=script'), { verify: () => Promise.resolve(null), db: null, env });
  assertEquals(res.status, 200);
  const text = await res.text();
  assertStringIncludes(text, "const DEFAULT_URL = 'https://proj.supabase.co/functions/v1/aro-bridge';");
  assert(BRIDGE_SCRIPT.includes('__ARO_BRIDGE_URL__'));
  assertEquals(pairCommands('https://a/aro-bridge', 'K7QM-29XD').windows, 'iwr "https://a/aro-bridge?get=script" -OutFile aro-bridge.mjs; node aro-bridge.mjs pair K7QM-29XD');
});
