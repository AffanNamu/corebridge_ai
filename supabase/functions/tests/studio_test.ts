// ARO Code Workspace mode (aro-studio): create with tools, without GitHub. Tools on the user's computer come through
// ARO Bridge (here a fake bridge answering from the database), online MCP servers work as in aro-agent.

import { assert, assertEquals, assertMatch, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as bridgeFn } from '../aro-bridge/handler.ts';
import { handleRequest, systemPrompt } from '../aro-studio/handler.ts';
import { parseWorkspace } from '../aro-studio/state.ts';
import type { StorageApi } from '../_shared/storage.ts';
import { events, scriptedModel } from './agent_harness.ts';
import { forgetLearned } from '../_shared/vision/capability.ts';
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
  const p = systemPrompt([{ name: 'mcp_blender_x', server: 'blender', remoteName: 'execute_blender_code', description: '', inputSchema: {}, readOnly: false, cls: 'write' }], ['Studio PC']);
  assertStringIncludes(p, 'blender (execute_blender_code)');
  assertStringIncludes(p, 'execute_blender_code (on the user\'s computer) runs Python');
  assertStringIncludes(systemPrompt([], [], true), 'cloud_blender runs Python');
  assert(!systemPrompt([], [], true).includes('execute_blender_code'));
  assertStringIncludes(p, 'never makes 3D models, figures or likenesses of people or characters');
  assertStringIncludes(systemPrompt([], []), 'Connect your computer');
});

Deno.test({ name: 'no tools yet: ARO answers and says how to connect them; only ARO\'s own tools are offered', ...pg, fn: async () => {
  const db = await testDb();
  const model = scriptedModel([{ text: 'Connect your computer first.' }]);
  const out = await call(db, { message: 'Make a low-poly house in Blender' }, model);
  assertEquals(out.find((e) => e.type === 'tools').servers, []);
  assertEquals(out.at(-1), { type: 'done', status: 'completed' });
  assertEquals(model.seen[0].tools.map((t: { name?: string; function?: { name: string } }) => t.name ?? t.function?.name).sort(), ['calculate', 'check_connection', 'date_math', 'read_webpage', 'web_search']);
  assertStringIncludes(model.seen[0].messages[0].content, 'No tools are connected yet');
  assertStringIncludes(model.seen[0].messages[0].content, 'call check_connection');
} });

Deno.test({ name: 'no repository: "make me a GitHub repo" → ARO checks, the chat gets a Connect card, ARO waits', ...pg, fn: async () => {
  const db = await testDb();
  const model = scriptedModel([
    { calls: [{ name: 'check_connection', args: { provider: 'github', reason: 'to create the repository' } }] },
    { text: 'Tap Connect GitHub above, then tell me to go on.' },
  ]);
  const out = await call(db, { message: 'Create a GitHub repo for my portfolio' }, model);
  const card = out.find((e) => e.type === 'connect');
  assertEquals(card?.provider, 'github');
  assertEquals(card?.status, 'missing');
  assertEquals(card?.reason, 'to create the repository');
  assertStringIncludes(JSON.stringify(model.seen[1].messages), 'Stop here and wait');
  assertEquals(out.at(-1), { type: 'done', status: 'completed' });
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
  assertEquals(confirm.details[0], 'This may change things in blender.');
  assertStringIncludes(confirm.details.join('\n'), 'primitive_cube_add');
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
  // The model (it reads images) gets the screenshot once, to check its work; the session never stores it.
  const after = model.seen.at(-1).messages;
  const pictures = after.at(-1);
  assertEquals(pictures.role, 'user');
  assertStringIncludes(pictures.content[0].text, 'Pictures from the tool results above (mcp_blender_get_viewport_screenshot)');
  assertEquals(pictures.content[1], { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG}` } });
  assert(!JSON.stringify(state).includes(PNG), 'not in the saved state');
  const [checkpoint] = await db.sql<any>('select state from aro_agent_checkpoints where session_id = $1', [state.sessionId]);
  assert(checkpoint && !JSON.stringify(checkpoint.state).includes(PNG), 'not in the checkpoint');
  assertStringIncludes(model.seen.at(-1).messages[0].content, 'Check your work with your own eyes');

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

// ── Cloud Blender (ARO_CLOUD_BLENDER=on): builds in the sandbox, saved to the Library ──────────────────────────────

function cloudSetup(opts: { slow?: () => boolean; fail?: boolean; /** What ARO Vision says (none: it is not set up). */ look?: (body: any) => string } = {}) {
  const jobs: any[] = [];
  let polls = 0;
  const sandbox = (url: URL, body: any): Response | null => {
    if (url.hostname !== 'sandbox.example') return null;
    if (url.pathname.endsWith('/run')) {
      jobs.push(body.input);
      return Response.json({ id: `job-${String(jobs.length).padStart(8, '0')}` });
    }
    polls++;
    if (opts.slow?.()) return Response.json({ status: 'IN_PROGRESS', output: { stage: 'building' } });
    return Response.json({
      status: 'COMPLETED',
      output: opts.fail
        ? { exit_code: 2, timed_out: false, output: 'The script stopped with an error.\nNameError: name x is not defined', duration_ms: 500 }
        : jobs.at(-1)?.animation
        ? { exit_code: 0, timed_out: false, output: 'ok', duration_ms: 20_000, animation: { ...jobs.at(-1).animation, objects: 13, moving: true, camera: true, preview_frames: [1, 64, 128, 192] } }
        : { exit_code: 0, timed_out: false, output: 'ok', duration_ms: 3_400, blender: { objects: 5, vertices: 264, faces: 142, size_m: [1.2, 0.7, 0.775], bytes: 30_500, poster: true, views: true, version: '4.2.23', files: Object.fromEntries((jobs.at(-1)?.formats ?? []).map((f: string) => [f, 41_000])) } },
    });
  };
  const cloudEnv = (n: string) => ({
    SUPABASE_URL: 'https://proj.supabase.co', SANDBOX_URL: 'https://sandbox.example/v2/x', SANDBOX_API_KEY: 'k', ARO_CLOUD_BLENDER: 'on',
    ...(opts.look ? { ARO_MODEL_BASE_URL: 'https://api.runpod.ai/v2/aro/openai/v1', ARO_MODEL_API_KEY: 'k' } : {}),
  } as Record<string, string>)[n];
  const eyes = (body: any): Response | null => {
    // The money left on RunPod, or a provider's list of models: not a turn of the model.
    if (!body?.messages) return Response.json({ data: { myself: { clientBalance: 50 } } });
    if (!opts.look) return null;
    if (!JSON.stringify(body.messages).includes('You are ARO Vision')) return null;
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: opts.look(body) }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  };
  return { jobs, sandbox, eyes, cloudEnv };
}

let clock = 1_800_000_000_000;

function callCloud(db: TestDb, body: Record<string, unknown>, model: ReturnType<typeof scriptedModel>, c: ReturnType<typeof cloudSetup>, storage: StorageApi) {
  return handleRequest(new Request('http://localhost/aro-studio', { method: 'POST', body: JSON.stringify({ ...base, ...body }) }), {
    verify: () => Promise.resolve({ uid: 'u1' } as any), db, env: c.cloudEnv, storage,
    // A clock that moves only when someone waits, so a build still running doesn't spin the test for real minutes.
    now: () => clock, sleep: (ms: number) => { clock += ms; return Promise.resolve(); },
    fetchImpl: (async (u: string, init: RequestInit = {}) => {
      const parsed = init.body ? JSON.parse(String(init.body)) : undefined;
      return c.sandbox(new URL(u), parsed) ?? c.eyes(parsed) ?? Response.json(model.handler(parsed));
    }) as typeof fetch,
  }).then(events);
}

function cloudStorage() {
  const s = fakeStorage();
  const png = Uint8Array.from(atob(PNG), (c) => c.charCodeAt(0));
  return {
    ...s,
    storage: {
      ...s.storage,
      signedUploadUrl: (_b: string, path: string) => Promise.resolve(`https://upload.example/${path}`),
      // What the sandbox uploaded: the preview and the views sheet.
      download: (_b: string, path: string) => path.endsWith('.png') ? Promise.resolve({ body: png, contentType: 'image/png' }) : Promise.reject(new Error('no')),
    } as StorageApi,
  };
}

const TABLE = 'import bpy\nbpy.ops.mesh.primitive_cube_add()';

Deno.test({ name: 'cloud Blender: builds the script in the sandbox, saves a GLB to the Library and shows the preview', ...pg, fn: async () => {
  const db = await testDb();
  const c = cloudSetup();
  const { storage } = cloudStorage();
  const model = scriptedModel([
    { calls: [{ name: 'cloud_blender', args: { title: 'Wooden table', script: TABLE } }] },
    { text: 'Your table is in the Library.' },
  ]);
  const out = await callCloud(db, { message: 'Make a wooden table' }, model, c, storage);
  assertEquals(c.jobs.length, 1);
  assertEquals(c.jobs[0].mode, 'blender');
  assertEquals(c.jobs[0].code, TABLE);
  assertMatch(c.jobs[0].upload_url, /^https:\/\/upload\.example\/u1\/3d\/blender-[0-9a-f-]{36}\/model\.glb$/);
  assertMatch(c.jobs[0].poster_upload_url, /\/thumbnail\.png$/);
  assertEquals(out.filter((e) => e.type === 'confirm'), [], 'a cloud build makes a new file only: no approval');
  const saved = out.find((e) => e.type === 'model');
  assertEquals(saved.title, 'Wooden table');
  assert(out.some((e) => e.type === 'image' && e.url.endsWith('/thumbnail.png')));
  const assets = await db.rpc<any[]>('aro_asset_list', { p_user: 'u1', p_filter: {} });
  assertEquals(assets.length, 1);
  assertEquals([assets[0].kind, assets[0].title, assets[0].source], ['model3d', 'Wooden table', 'agent']);
  assertStringIncludes(JSON.stringify(model.seen[1].messages), 'Saved to the user');
  assertStringIncludes(model.seen[0].messages[0].content, 'Cloud Blender');
  assertEquals(out.at(-1).status, 'completed');
} });

Deno.test({ name: 'cloud Blender: a build still running is collected later; a failing script comes back to ARO to fix', ...pg, fn: async () => {
  const db = await testDb();
  let model: ReturnType<typeof scriptedModel>;
  // Still building until the model's second turn (the first wait ends without a result).
  let c = cloudSetup({ slow: () => model.seen.length < 2 });
  const { storage } = cloudStorage();
  model = scriptedModel([
    { calls: [{ name: 'cloud_blender', args: { title: 'Crate', script: TABLE } }] },
    { calls: [{ name: 'cloud_blender_result', args: { job_id: 'job-00000001' } }] },
    { text: 'Done.' },
  ]);
  const first = await callCloud(db, { message: 'A crate' }, model, c, storage);
  assertStringIncludes(first.find((e) => e.type === 'tool_result').output, 'Still building');
  assertEquals(first.at(-1).status, 'paused', 'the wait used the run\'s time, so it pauses');
  const kept = first.find((e) => e.type === 'state').state;
  assertEquals(kept.cloudBuilds.map((b: any) => [b.jobId, b.title]), [['job-00000001', 'Crate']]);
  const out = await callCloud(db, { message: 'continue', state: kept }, model, c, storage);
  assert(out.some((e) => e.type === 'model'), 'collected with cloud_blender_result');
  assertEquals(out.find((e) => e.type === 'state').state.cloudBuilds, []);

  c = cloudSetup({ fail: true });
  model = scriptedModel([{ calls: [{ name: 'cloud_blender', args: { title: 'Bad', script: 'x' } }] }, { text: 'I will fix it.' }]);
  const failed = await callCloud(db, { message: 'Try again' }, model, c, storage);
  const r = failed.find((e) => e.type === 'tool_result');
  assertEquals(r.ok, false);
  assertStringIncludes(r.output, 'NameError');
  assertEquals((await db.rpc<any[]>('aro_asset_list', { p_user: 'u1', p_filter: {} })).length, 1);
} });

Deno.test({ name: 'cloud Blender is not offered unless switched on', ...pg, fn: async () => {
  const db = await testDb();
  const model = scriptedModel([{ text: 'ok' }]);
  await call(db, { message: 'hi' }, model, { storage: cloudStorage().storage });
  assert(!JSON.stringify(model.seen[0]).includes('cloud_blender'));
} });

Deno.test({ name: 'cloud Blender: a model that reads images checks the preview and the four views; a text-only model gets numbers', ...pg, fn: async () => {
  const db = await testDb();
  const c = cloudSetup();
  const { storage } = cloudStorage();
  let model = scriptedModel([
    { calls: [{ name: 'cloud_blender', args: { title: 'Chair', script: TABLE } }] },
    { text: 'Checked the four views: the legs touch the seat. Done.' },
  ]);
  const out = await callCloud(db, { message: 'A chair' }, model, c, storage);
  assertMatch(c.jobs[0].views_upload_url, /\/views\.png$/);
  assertEquals(out.filter((e) => e.type === 'image').map((e) => e.label), ['Preview', 'Front, right, back and left']);
  const pictures = model.seen[1].messages.at(-1);
  assertEquals(pictures.role, 'user');
  assertEquals(pictures.content.filter((p: any) => p.type === 'image_url').length, 2);
  assertStringIncludes(JSON.stringify(model.seen[1].messages), 'top row: front, right; bottom row: back, left');
  assertStringIncludes(model.seen[0].messages[0].content, 'Check your work with your own eyes');
  assert(!JSON.stringify(out.find((e) => e.type === 'state').state).includes(PNG));
  const [asset] = await db.rpc<any[]>('aro_asset_list', { p_user: 'u1', p_filter: {} });
  assertStringIncludes(JSON.stringify(asset), '/views.png');

  // Qwen's text models (like ARO 1.5) don't read images: no pictures, and they're told to check the numbers instead.
  model = scriptedModel([{ calls: [{ name: 'cloud_blender', args: { title: 'Stool', script: TABLE } }] }, { text: 'Done.' }]);
  await callCloud(db, { message: 'A stool', provider: 'qwen', model: 'qwen-plus', apiKey: 'sk-q' }, model, cloudSetup(), storage);
  assert(!JSON.stringify(model.seen[1]).includes(PNG));
  assertStringIncludes(model.seen[0].messages[0].content, 'You cannot see pictures in this session');
} });

Deno.test({ name: 'cloud Blender with a model that can\'t see: ARO Vision looks at the views, and the model gets what it found', ...pg, fn: async () => {
  forgetLearned();
  const db = await testDb();
  const looks: any[] = [];
  const c = cloudSetup({ look: (body) => { looks.push(body); return 'PROBLEM: front view: the left leg ends above the floor\nGOOD: the seat'; } });
  const { storage } = cloudStorage();
  const model = scriptedModel([{ calls: [{ name: 'cloud_blender', args: { title: 'Stool', script: TABLE } }] }, { text: 'Fixed.' }]);
  const out = await callCloud(db, { message: 'A stool with three legs', provider: 'qwen', model: 'qwen-plus', apiKey: 'sk-q' }, model, c, storage);
  assertEquals(looks.length, 1);
  assertStringIncludes(JSON.stringify(looks[0]), 'A stool with three legs');
  assertStringIncludes(model.seen[0].messages[0].content, 'ARO Vision looks at the pictures from your 3D tools');
  const said = JSON.stringify(model.seen[1].messages);
  assertStringIncludes(said, 'PROBLEM: front view: the left leg ends above the floor');
  assert(!said.includes(PNG));
  assert(out.some((e) => e.type === 'status' && e.text === 'Looking at what was built…'));
} });

Deno.test({ name: 'cloud Blender: "for Unity" gets an FBX next to the GLB, listed on the model and in the Library', ...pg, fn: async () => {
  const db = await testDb();
  const c = cloudSetup();
  const { storage } = cloudStorage();
  const model = scriptedModel([
    { calls: [{ name: 'cloud_blender', args: { title: 'Market stall', script: TABLE, formats: ['fbx', 'blend'] } }] },
    { text: 'Here is your FBX for Unity.' },
  ]);
  const out = await callCloud(db, { message: 'Design a market stall and give me the FBX for Unity' }, model, c, storage);
  assertEquals(c.jobs[0].formats, ['fbx']);
  assertMatch(c.jobs[0].format_upload_urls.fbx, /^https:\/\/upload\.example\/u1\/3d\/blender-[0-9a-f-]{36}\/model\.fbx$/);
  const saved = out.find((e) => e.type === 'model');
  assertEquals(saved.files.map((f: any) => [f.format, f.label, f.bytes]), [['fbx', 'FBX', 41_000]]);
  assertStringIncludes(out.find((e) => e.type === 'tool_result').output, 'Saved to the user\'s Library as GLB, FBX');
  assertStringIncludes(model.seen[0].messages[0].content, 'game engine (Unity');
  assertStringIncludes(JSON.stringify(model.seen[0].tools), 'fbx (Unity, Unreal, game engines)');
  const [asset] = await db.rpc<any[]>('aro_asset_list', { p_user: 'u1', p_filter: {} });
  const files = await db.rpc<any>('aro_asset_model', { p_user: 'u1', p_id: asset.id });
  assertEquals(files.meta.files.map((f: any) => f.format), ['fbx']);
} });


Deno.test({ name: 'cloud Blender animation: previews four frames in the chat, then renders the video as a background job', ...pg, fn: async () => {
  const db = await testDb();
  await db.sql(`update aro_engines set status = 'live' where id = 'video.blender'`);
  const c = cloudSetup();
  const { storage } = cloudStorage();
  const SPIN = 'import bpy\nbpy.ops.mesh.primitive_cube_add()\nbpy.context.object.keyframe_insert("rotation_euler", frame=ARO_FRAMES)';
  const model = scriptedModel([
    { calls: [{ name: 'cloud_blender_animation', args: { title: 'Spinning logo', script: SPIN, aspect: '1:1' } }] },
    { calls: [{ name: 'cloud_blender_animation', args: { title: 'Spinning logo', script: SPIN, aspect: '1:1', render: true } }] },
    { text: 'Your animation is rendering.' },
  ]);
  const out = await callCloud(db, { message: 'Make a 3D animation of a spinning logo' }, model, c, storage);
  // The preview: one sandbox job, four small frames of an 8 s, 24 fps square video.
  assertEquals(c.jobs.length, 1);
  assertEquals(c.jobs[0].animation, { frames: 192, fps: 24, width: 1080, height: 1080, samples: 8, style: 'realistic', preview: true });
  assertMatch(c.jobs[0].poster_upload_url, /^https:\/\/upload\.example\/u1\/videos\/previews\/blender-[0-9a-f-]{36}\.png$/);
  assert(out.some((e) => e.type === 'image' && e.tool === 'cloud_blender_animation' && /start, a third/.test(e.label)));
  assertStringIncludes(JSON.stringify(model.seen[1].messages), 'render: true');
  assertEquals(model.seen[1].messages.at(-1).content.filter((p: any) => p.type === 'image_url').length, 1, 'ARO sees the preview sheet');
  // The render: a background job with the checked script, no more sandbox jobs from the chat.
  const job = out.find((e) => e.type === 'job');
  assertEquals([job.engine, job.title], ['video.blender', 'Spinning logo']);
  assert(job.minutes >= 2);
  const [row] = await db.sql<any>(`select engine, input from aro_jobs where id = '${job.job_id}'`);
  assertEquals(row.engine, 'video.blender');
  assertEquals([row.input.script, row.input.seconds, row.input.aspect], [SPIN, 8, '1:1']);
  assertEquals(c.jobs.length, 1);
  assertStringIncludes(model.seen[0].messages[0].content, 'cloud_blender_animation');
} });

Deno.test('Workspace prompt: reads dictated or mistyped words for what the user meant', () => {
  const p = systemPrompt([], []);
  assertStringIncludes(p, '"report" or "rapport" for "repo"');
  assertStringIncludes(p, '"at dish" for "this"');
});

Deno.test({ name: 'a run cut off before its state reached the app is recovered by session id; a re-sent message is not doubled', ...pg, fn: async () => {
  const db = await testDb();
  const sessionId = crypto.randomUUID();
  const first = await call(db, { message: 'Plan a trip', sessionId }, scriptedModel([{ text: 'Here is a plan.' }]), { storage: null });
  assertEquals(first.find((e) => e.type === 'state').state.sessionId, sessionId);

  // The app never got that state (the connection dropped): Continue sends the message again with resend.
  const follow = scriptedModel([{ text: 'Carrying on.' }]);
  const resumed = await call(db, { continue: true, resend: true, sessionId, message: 'Plan a trip' }, follow, { storage: null });
  assert(resumed.some((e) => e.type === 'status' && e.text.includes('Recovered your progress')));
  const back = resumed.find((e) => e.type === 'state').state;
  assertEquals(back.sessionId, sessionId);
  const asked = back.transcript.filter((m: any) => m.role === 'user' && JSON.stringify(m).includes('Plan a trip'));
  assertEquals(asked.length, 1);
  assertStringIncludes(JSON.stringify(back.transcript), 'Here is a plan.');

  // Nothing saved under this id yet: the re-sent message starts the task.
  const fresh = crypto.randomUUID();
  const start = scriptedModel([{ text: 'Starting.' }]);
  const begun = await call(db, { continue: true, resend: true, sessionId: fresh, message: 'Write a poem' }, start, { storage: null });
  assertEquals(begun.find((e) => e.type === 'state').state.sessionId, fresh);
  assert(start.seen[0].messages.some((m: any) => m.role === 'user' && m.content === 'Write a poem'));
  // Another user's checkpoint is never loaded.
  assertEquals(await db.rpc('aro_agent_load', { p_user: 'someone-else', p_session: sessionId }), null);
} });
