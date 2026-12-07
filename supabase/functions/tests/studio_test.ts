// ARO Code Workspace mode (aro-studio): create with tools, without GitHub. Tools on the user's computer come through
// ARO Bridge (here a fake bridge answering from the database), online MCP servers work as in aro-agent.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as bridgeFn } from '../aro-bridge/handler.ts';
import { handleRequest, systemPrompt } from '../aro-studio/handler.ts';
import { parseWorkspace } from '../aro-studio/state.ts';
import type { StorageApi } from '../_shared/storage.ts';
import { events, scriptedModel } from './agent_harness.ts';
import { type TestDb, testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const env = (n: string) => ({ SUPABASE_URL: 'https://proj.supabase.co' } as Record<string, string>)[n];
const base = { provider: 'openai', model: 'gpt-test', apiKey: 'sk-test' };

const BLENDER_TOOLS = [
  { server: 'blender', name: 'get_scene_info', description: 'Scene', inputSchema: { type: 'object', properties: {} }, readOnly: true },
  { server: 'blender', name: 'execute_blender_code', description: 'Run Python', inputSchema: { type: 'object', properties: { code: { type: 'string' } } }, readOnly: false },
  { server: 'blender', name: 'get_viewport_screenshot', description: 'Viewport', inputSchema: { type: 'object', properties: {} }, readOnly: true },
];

const post = (db: TestDb, body: Record<string, unknown>, token?: string) =>
  bridgeFn(new Request('http://localhost/aro-bridge', { method: 'POST', body: JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {} }),
    { verify: () => Promise.resolve({ uid: 'u1' } as any), db, env, sleep: () => Promise.resolve() }).then((r) => r.json());

/** Pairs a fake computer with Blender, and returns a `sleep` that lets it answer waiting calls like the real program. */
async function fakeComputer(db: TestDb, answer: (call: any) => any) {
  const { code } = await post(db, { action: 'pair_start' });
  const { token } = await post(db, { action: 'pair', code, name: 'Studio PC' });
  await post(db, { action: 'poll', tools: BLENDER_TOOLS }, token);
  const ran: any[] = [];
  const sleep = async () => {
    const { call } = await post(db, { action: 'poll' }, token);
    if (!call) return;
    ran.push(call);
    await post(db, { action: 'result', id: call.id, ok: true, result: answer(call) }, token);
  };
  return { sleep, ran };
}

function fakeStorage() {
  const saved: string[] = [];
  const storage: StorageApi = {
    signedUploadUrl: () => Promise.reject(new Error('no')), download: () => Promise.reject(new Error('no')),
    upload: (_b, path) => (saved.push(path), Promise.resolve()),
    signedDownloadUrl: (_b, path) => Promise.resolve(`https://files.example/${path}`),
    list: () => Promise.resolve([]), remove: () => Promise.resolve(),
  };
  return { storage, saved };
}

function call(db: TestDb | null, body: Record<string, unknown>, model: ReturnType<typeof scriptedModel>, extra: Record<string, unknown> = {}) {
  return handleRequest(new Request('http://localhost/aro-studio', { method: 'POST', body: JSON.stringify({ ...base, ...body }) }), {
    verify: () => Promise.resolve({ uid: 'u1' } as any), db, env,
    fetchImpl: (async (_u: string, init: RequestInit) => Response.json(model.handler(JSON.parse(String(init.body))))) as typeof fetch,
    ...extra,
  }).then(events);
}

const blenderAnswer = (c: any) => c.tool === 'get_scene_info'
  ? { content: [{ type: 'text', text: 'Scene: Cube, Camera, Light' }] }
  : c.tool === 'get_viewport_screenshot'
  ? { content: [{ type: 'image', data: PNG, mimeType: 'image/png' }] }
  : { content: [{ type: 'text', text: `ran ${c.args.code.length} characters of Python` }] };

Deno.test('the prompt: tools by server, Blender guidance, and the people rule', () => {
  const p = systemPrompt([{ name: 'mcp_blender_x', server: 'blender', remoteName: 'execute_blender_code', description: '', inputSchema: {}, readOnly: false }], ['Studio PC']);
  assertStringIncludes(p, 'blender (execute_blender_code)');
  assertStringIncludes(p, 'execute_blender_code runs Python');
  assertStringIncludes(p, 'never makes 3D models, figures or likenesses of people or characters');
  assertStringIncludes(systemPrompt([], []), 'Connect your computer');
});

Deno.test({ name: 'no tools yet: ARO answers and says how to connect them (no empty tool list sent)', ...pg, fn: async () => {
  const db = await testDb();
  const model = scriptedModel([{ text: 'Connect your computer first.' }]);
  const out = await call(db, { message: 'Make a low-poly house in Blender' }, model);
  assertEquals(out.find((e) => e.type === 'tools').servers, []);
  assertEquals(out.at(-1), { type: 'done', status: 'completed' });
  assert(!('tools' in model.seen[0]));
  assertStringIncludes(model.seen[0].messages[0].content, 'No tools are connected yet');
} });

Deno.test({ name: 'Blender on the user\'s computer: looks first, asks before changing, "allow for this session", pictures for the user', ...pg, fn: async () => {
  const db = await testDb();
  const pc = await fakeComputer(db, blenderAnswer);
  const { storage, saved } = fakeStorage();
  const code = 'import bpy\nbpy.ops.mesh.primitive_cube_add(size=2)';
  const model = scriptedModel([
    { text: 'Let me look at the scene.', calls: [{ name: 'mcp_blender_get_scene_info', args: {} }] },
    { calls: [{ name: 'mcp_blender_execute_blender_code', args: { code } }] },
    { calls: [{ name: 'mcp_blender_get_viewport_screenshot', args: {} }] },
    { text: 'Added a cube.' },
    { calls: [{ name: 'mcp_blender_execute_blender_code', args: { code: 'bpy.ops.object.shade_smooth()' } }] },
    { text: 'Smoothed it.' },
  ]);
  const deps = { sleep: pc.sleep, storage };

  // 1. The read-only look runs at once; the change waits for approval.
  let out = await call(db, { message: 'Add a cube' }, model, deps);
  assertEquals(out.find((e) => e.type === 'tools').servers, [{ server: 'blender', where: 'Studio PC', ok: true, tools: 3 }]);
  assertStringIncludes(out.find((e) => e.type === 'tool_result').output, 'Scene: Cube, Camera, Light');
  const confirm = out.find((e) => e.type === 'confirm');
  assertEquals([confirm.server, confirm.tool], ['blender', 'execute_blender_code']);
  assertStringIncludes(confirm.details[0], 'primitive_cube_add');
  assertEquals(out.at(-1).status, 'awaiting_confirmation');
  assertEquals(pc.ran.map((c) => c.tool), ['get_scene_info']);
  let state = out.find((e) => e.type === 'state').state;
  assertEquals(state.kind, 'workspace');

  // 2. Approved for the session: it runs, the screenshot is kept and shown, and ARO finishes.
  out = await call(db, { continue: true, state, confirm: { id: confirm.id, approve: true, always: true } }, model, deps);
  assertEquals(pc.ran.map((c) => c.tool), ['get_scene_info', 'execute_blender_code', 'get_viewport_screenshot']);
  const image = out.find((e) => e.type === 'image');
  assert(image.url.startsWith('https://files.example/u1/workspace/'));
  assertEquals(saved.length, 1);
  assertEquals(out.at(-1).status, 'completed');
  state = out.find((e) => e.type === 'state').state;
  assertEquals(state.trusted, ['blender']);
  // The model saw the scene and the run, but not the picture itself.
  assert(!JSON.stringify(model.seen.at(-1)).includes(PNG));

  // 3. Next message: Blender is allowed, so no approval is asked.
  out = await call(db, { message: 'Smooth it', state }, model, deps);
  assertEquals(out.filter((e) => e.type === 'confirm'), []);
  assertEquals(pc.ran.at(-1).args, { code: 'bpy.ops.object.shade_smooth()' });
  assertEquals(out.at(-1).status, 'completed');

  // Checkpoints are kept on the server too.
  const saved2 = await db.rpc<any>('aro_agent_load', { p_user: 'u1', p_session: state.sessionId });
  assertEquals(saved2.repo, 'workspace');
} });

Deno.test({ name: 'declining: the change never runs and ARO is told not to try it again', ...pg, fn: async () => {
  const db = await testDb();
  const pc = await fakeComputer(db, blenderAnswer);
  const model = scriptedModel([
    { calls: [{ name: 'mcp_blender_execute_blender_code', args: { code: 'bpy.ops.object.delete()' } }] },
    { text: 'OK, I left the scene as it was.' },
  ]);
  let out = await call(db, { message: 'Clean up' }, model, { sleep: pc.sleep, storage: null });
  const confirm = out.find((e) => e.type === 'confirm');
  out = await call(db, { continue: true, state: out.find((e) => e.type === 'state').state, confirm: { id: confirm.id, approve: false } }, model, { sleep: pc.sleep, storage: null });
  assertEquals(pc.ran, []);
  assertStringIncludes(JSON.stringify(model.seen.at(-1).messages), 'The user declined this call');
  assertEquals(out.at(-1).status, 'completed');
  assertEquals(out.find((e) => e.type === 'state').state.trusted, []);
} });

Deno.test({ name: 'a computer that went offline is not offered; "bridge: false" leaves computers out', ...pg, fn: async () => {
  const db = await testDb();
  await fakeComputer(db, blenderAnswer);
  let model = scriptedModel([{ text: 'ok' }]);
  let out = await call(db, { message: 'hi', bridge: false }, model);
  assertEquals(out.find((e) => e.type === 'tools').servers, []);
  await db.sql(`update aro_bridges set last_seen = now() - interval '5 minutes'`);
  model = scriptedModel([{ text: 'ok' }]);
  out = await call(db, { message: 'hi' }, model);
  assertEquals(out.find((e) => e.type === 'tools').servers, []);
} });

Deno.test('state: bad states are refused; pending calls survive the round trip', () => {
  assertEquals(parseWorkspace({ version: 1, kind: 'repo' }), 'Invalid workspace state');
  const s = parseWorkspace({
    version: 1, kind: 'workspace', sessionId: 'x', title: 't', transcript: [], trusted: ['blender', 5], checkpoint: 2,
    run: { phase: 'awaiting_confirmation', calls: [{ id: 'c1', name: 'mcp_blender_x', args: {} }], done: [] },
  });
  assert(typeof s !== 'string');
  assertEquals(s.trusted, ['blender']);
  assertEquals(s.run?.calls[0].id, 'c1');
  assertEquals(s.sessionId.length, 36);
});
