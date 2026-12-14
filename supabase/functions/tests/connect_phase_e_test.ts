// ARO Connect phase E (docs/ARO_CONNECT.md): custom connectors. Calls the user writes (or takes from a template for a
// self-hosted tool) run from ARO's cloud for public https addresses, or through ARO Bridge for anything else, where
// the computer keeps the address and the key. The user picks every call's class; ARO's own rating is shown with it.

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { bridgeCommand, compileCustom, parseCustomCalls, TEMPLATES } from '../_shared/connect/custom.ts';
import { BridgeRegistry, HTTP_TOOL, parseBridgeTools } from '../_shared/bridge.ts';
import { handleRequest as connect } from '../aro-connect/handler.ts';
import { handleRequest as bridgeFn } from '../aro-bridge/handler.ts';
import { handleRequest as studio } from '../aro-studio/handler.ts';
import { events, scriptedModel, verify } from './agent_harness.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 11)));
const env = (n: string) => ({ ARO_SECRETS_KEY: KEY, SUPABASE_URL: 'https://proj.supabase.co' } as Record<string, string>)[n];
const resolveDns = (host: string, type: 'A' | 'AAAA') =>
  Promise.resolve(type === 'AAAA' ? [] : host.endsWith('.lan') ? ['192.168.1.20'] : ['93.184.216.34']);
const GITEA_KEY = 'gitea_0123456789abcdef';

const call = (over: Record<string, unknown> = {}) => ({ name: 'list_items', method: 'GET', path: '/items', description: 'Lists items.', cls: 'read', ...over });

// ------------------------------------------------------------------ the form

Deno.test('custom calls: checked before anything is saved', () => {
  assertEquals(parseCustomCalls([]), 'Add at least one call.');
  assertStringIncludes(parseCustomCalls([call({ name: '1bad' })]) as string, 'starts with a letter');
  assertStringIncludes(parseCustomCalls([call(), call()]) as string, 'Two calls');
  assertStringIncludes(parseCustomCalls([call({ method: 'TRACE' })]) as string, 'GET, POST');
  for (const path of ['items', '/a/../b', '/a?x=1', '/a b', '/{x', '/a/{1x}', '/{id}/{id}']) {
    assert(typeof parseCustomCalls([call({ path })]) === 'string', path);
  }
  assertStringIncludes(parseCustomCalls([call({ cls: undefined })]) as string, 'pick what the call does');
  assertStringIncludes(parseCustomCalls([call({ path: '/items/{id}', query: [{ name: 'id' }] })]) as string, 'both in the path and the query');
  const ok = parseCustomCalls([call({ method: 'GET', body: [{ name: 'x' }], bodyAny: true, description: 'Lists​ items.' })]);
  assert(Array.isArray(ok));
  assertEquals(ok[0].body, [], 'GET has no body');
  assertEquals(ok[0].bodyAny, false);
  assertEquals(ok[0].description, 'Lists items.', 'invisible characters are removed');
});

Deno.test('custom calls compile to operations: path values, query, body fields; ARO rates each one', async () => {
  const calls = parseCustomCalls([
    call({ name: 'get_item', path: '/items/{id}', query: [{ name: 'expand', type: 'boolean' }] }),
    call({ name: 'create_item', method: 'POST', path: '/items', cls: 'write', body: [{ name: 'title', required: true }, { name: 'count', type: 'integer' }] }),
    call({ name: 'run_job', method: 'POST', path: '/jobs/{id}/execute', cls: 'write', bodyAny: true }),
    call({ name: 'delete_item', method: 'DELETE', path: '/items/{id}', cls: 'read' }),
  ]);
  assert(Array.isArray(calls));
  const ops = Object.fromEntries((await compileCustom(calls)).map((o) => [o.id, o]));
  assertEquals(ops.get_item.params.map((p) => [p.key, p.in, p.required]), [['id', 'path', true], ['expand', 'query', false]]);
  assertEquals(ops.get_item.input.required, ['id']);
  assertEquals(ops.get_item.cls, 'read');
  assertEquals((ops.create_item.input.properties!.body as any).required, ['title']);
  assertEquals((ops.create_item.input.properties!.body as any).additionalProperties, false);
  assertEquals(ops.create_item.exact, true);
  assertEquals(ops.run_job.cls, 'destructive', 'running something is rated destructive');
  assertEquals(ops.run_job.exact, false, 'any JSON body: ARO can\'t check every rule');
  assertEquals(ops.delete_item.cls, 'destructive', 'ARO rates it by its method, whatever the user picked');
  assertEquals(calls.find((c) => c.name === 'delete_item')!.cls, 'read', "the user's pick is kept with the call");
  const again = await compileCustom(calls);
  assertEquals(again.map((o) => o.hash), Object.values(ops).map((o) => o.hash), 'the same calls give the same fingerprints');
});

Deno.test('templates: every one is a valid set of calls, with the bridge command for it', async () => {
  for (const t of TEMPLATES) {
    const parsed = parseCustomCalls(t.calls);
    assert(Array.isArray(parsed), `${t.id}: ${parsed}`);
    assertEquals((await compileCustom(parsed)).length, t.calls.length);
    assert(t.address.startsWith('http://'), t.id);
  }
  assertEquals(bridgeCommand('gitea', 'http://localhost:3000', TEMPLATES.find((t) => t.id === 'gitea')!.auth),
    'node aro-bridge.mjs add-http gitea http://localhost:3000 --key-header Authorization --key-prefix "token "');
  assertEquals(bridgeCommand('prometheus', 'http://localhost:9090', { type: 'none', help: '' }), 'node aro-bridge.mjs add-http prometheus http://localhost:9090');
});

// ------------------------------------------------------------------ helpers

function connectCall(db: TestDb, body: Record<string, unknown>, fetchImpl: typeof fetch = () => Promise.reject(new Error('no network'))) {
  const req = new Request('http://localhost/aro-connect', { method: 'POST', body: JSON.stringify(body) });
  return connect(req, { verify, db, env, fetchImpl, resolveDns }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

const choices = (ops: any[]) => ops.map((o) => ({ op: o.op, def_hash: o.def_hash, enabled: o.proposed.enabled, cls: o.proposed.cls }));

function studioCall(db: TestDb, message: string, model: ReturnType<typeof scriptedModel>, world: typeof fetch) {
  const all = ((input: any, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    return url.startsWith('https://git.example.com') ? world(input, init) : Promise.resolve(Response.json(model.handler(JSON.parse(String(init!.body)))));
  }) as typeof fetch;
  return studio(new Request('http://localhost/aro-studio', { method: 'POST', body: JSON.stringify({ provider: 'openai', model: 'gpt-test', apiKey: 'sk-test', message }) }), {
    verify, env, db, storage: null, fetchImpl: all, resolveDns,
  }).then(events);
}

function bridgeReq(db: TestDb, body: Record<string, unknown>, token?: string, uid = 'u1') {
  return bridgeFn(new Request('http://localhost/aro-bridge', {
    method: 'POST', body: JSON.stringify(body), headers: token ? { authorization: `Bearer ${token}` } : {},
  }), { verify: () => Promise.resolve({ uid } as any), db, env, sleep: () => Promise.resolve() }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

/** A paired computer that offers local services (and one ordinary tool). */
async function computer(db: TestDb, services: string[]) {
  const start = await bridgeReq(db, { action: 'pair_start' });
  const paired = await bridgeReq(db, { action: 'pair', code: start.code, name: 'Home server' });
  await bridgeReq(db, {
    action: 'poll',
    tools: [
      ...services.map((s) => ({ server: s, name: HTTP_TOOL, http: true, description: '', inputSchema: { type: 'object', properties: {} }, readOnly: false })),
      { server: 'blender', name: 'get_scene_info', description: 'Scene', inputSchema: { type: 'object', properties: {} }, readOnly: true },
    ],
  }, paired.token);
  return paired.token as string;
}

// ------------------------------------------------------------------ from ARO's cloud

const giteaCalls = () => TEMPLATES.find((t) => t.id === 'gitea')!.calls;

Deno.test('a custom connector from the cloud: only public https; a template\'s key with its prefix; the user\'s classes decide', pg, async () => {
  const db = await testDb();
  const seen: { method: string; url: string; auth: string | null; body: string }[] = [];
  const world = (async (input: any, init?: RequestInit) => {
    const req = new Request(input, init);
    const body = req.method === 'GET' ? '' : await req.text();
    seen.push({ method: req.method, url: req.url, auth: req.headers.get('authorization'), body });
    if (req.headers.get('authorization') !== `token ${GITEA_KEY}`) return new Response('no', { status: 401 });
    if (req.url.startsWith('https://git.example.com/api/v1/repos/ada/site/issues')) return Response.json([{ number: 7, title: 'Broken link', note: GITEA_KEY }]);
    return new Response('nf', { status: 404 });
  }) as typeof fetch;

  // Private and plain-http addresses are only reachable through ARO Bridge.
  for (const base_url of ['http://git.example.com', 'https://gitea.lan', 'https://192.168.1.20']) {
    const out = await connectCall(db, { action: 'api_import', source: { kind: 'custom', via: 'cloud', base_url, calls: giteaCalls() } });
    assertEquals(out.status, 400, base_url);
    assertStringIncludes(out.error, 'ARO Bridge');
  }

  // The user marks reading issues "changes things", so ARO asks first even though it only reads.
  const calls = giteaCalls().map((c) => (c.name === 'list_issues' ? { ...c, cls: 'write' } : c));
  const source = { kind: 'custom', via: 'cloud', base_url: 'https://git.example.com/', calls, template: 'gitea' };
  const imp = await connectCall(db, { action: 'api_import', source });
  assertEquals(imp.status, 200, JSON.stringify(imp));
  assertEquals(imp.way, 'custom');
  assertEquals(imp.title, 'Gitea or Forgejo');
  assertEquals(imp.servers, ['https://git.example.com']);
  const listIssues = imp.ops.find((o: any) => o.op === 'list_issues');
  assertEquals([listIssues.cls, listIssues.proposed.cls, listIssues.proposed.enabled], ['read', 'write', true], "ARO's rating, the user's pick, used");
  assertEquals(listIssues.definition.call, 'GET /api/v1/repos/{owner}/{repo}/issues');

  const auth = { type: 'api_key', in: 'header', name: 'Authorization', prefix: 'token ', value: GITEA_KEY };
  const added = await connectCall(db, { action: 'api_add', name: 'Gitea', source, auth, ops: choices(imp.ops) });
  assertEquals(added.status, 200, JSON.stringify(added));
  assertEquals(added.ops.find((o: any) => o.op === 'list_issues').cls, 'write');
  assertFalse(JSON.stringify(await db.sql('select * from aro_connections, aro_connectors')).includes(GITEA_KEY), 'the key is sealed');
  const listed = await connectCall(db, { action: 'list', kind: 'api' });
  assertEquals(listed.apis.map((a: any) => [a.way, a.via, a.template, a.ops]), [['custom', 'cloud', 'gitea', 5]]);

  // Workspace: getting one issue runs; listing (marked "changes things" by the user) asks first.
  const model = scriptedModel([
    { calls: [{ name: 'mcp_gitea_get_issue', args: { owner: 'ada', repo: 'site', index: '7' } }] },
    { calls: [{ name: 'mcp_gitea_list_issues', args: { owner: 'ada', repo: 'site' } }] },
    { text: 'Asked.' },
  ]);
  const out = await studioCall(db, 'Look at issue 7 on ada/site, then list the issues', model, world);
  assertEquals(seen.map((s) => `${s.method} ${s.url}`), ['GET https://git.example.com/api/v1/repos/ada/site/issues/7']);
  assertEquals(seen[0].auth, `token ${GITEA_KEY}`);
  assertStringIncludes(out.find((e) => e.type === 'tool_result').output, 'Broken link');
  assertFalse(JSON.stringify(model.seen).includes(GITEA_KEY));
  assertEquals(out.find((e) => e.type === 'confirm')?.cls, 'write');

  // Editing: the form comes back with the classes in use; a new address needs the key again.
  const re = await connectCall(db, { action: 'api_import', id: added.connection.id });
  assertEquals(re.custom.calls.find((c: any) => c.name === 'list_issues').cls, 'write');
  assertEquals(re.custom.base_url, 'https://git.example.com');
  const moved = await connectCall(db, {
    action: 'api_add', id: added.connection.id, source: { ...source, base_url: 'https://git2.example.com' }, ops: choices(re.ops),
  });
  assertEquals(moved.status, 400);
  assertStringIncludes(moved.error, 'enter the key again');
  await db.pg.close();
});

// ------------------------------------------------------------------ through ARO Bridge

Deno.test('a custom connector through ARO Bridge: the computer keeps the address and key; local services are never raw tools', pg, async () => {
  const db = await testDb();
  const token = await computer(db, ['homeassistant']);

  // What the bridge reported: the service by name only, and no tool for it.
  const reg = await BridgeRegistry.load(db, 'u1');
  assertEquals(reg.tools.map((t) => t.name), ['mcp_blender_get_scene_info']);
  assertEquals(parseBridgeTools([{ server: 'Home Assistant!', name: HTTP_TOOL, http: true }]), [], 'odd service names are dropped');

  const ha = TEMPLATES.find((t) => t.id === 'homeassistant')!;
  const source = { kind: 'custom', via: 'bridge', service: 'homeassistant', calls: ha.calls, template: 'homeassistant' };
  const imp = await connectCall(db, { action: 'api_import', source });
  assertEquals(imp.status, 200, JSON.stringify(imp));
  assertEquals(imp.servers, ['bridge://homeassistant']);
  assertEquals(imp.bridge, { service: 'homeassistant', found: true, online: true, computer: 'Home server' });
  const missing = await connectCall(db, { action: 'api_import', source: { ...source, service: 'grafana' } });
  assertEquals(missing.bridge.found, false);

  // A key here is refused: it belongs in ARO Bridge.
  const withKey = await connectCall(db, { action: 'api_add', name: 'Home', source, auth: { type: 'bearer', value: 'ha-token-123456' }, ops: choices(imp.ops) });
  assertEquals(withKey.status, 400);
  assertStringIncludes(withKey.error, 'ARO Bridge keeps the key');
  const added = await connectCall(db, { action: 'api_add', name: 'Home', source, ops: choices(imp.ops) });
  assertEquals(added.status, 200, JSON.stringify(added));
  assertEquals(added.connection.host, 'homeassistant');
  const stored = JSON.stringify(await db.sql('select * from aro_connectors'));
  assertFalse(stored.includes('192.168'), 'no address is stored for it');

  // The computer answers ARO's requests while the agent waits.
  const asked: any[] = [];
  let stop = false;
  const loop = (async () => {
    while (!stop) {
      const polled = await bridgeReq(db, { action: 'poll' }, token);
      if (polled.call) {
        asked.push(polled.call);
        await bridgeReq(db, {
          action: 'result', id: polled.call.id, ok: true,
          result: { status: 200, contentType: 'application/json', text: JSON.stringify({ entity_id: 'light.kitchen', state: 'on' }) },
        }, token);
      } else {
        await new Promise((r) => setTimeout(r, 50));
      }
    }
  })();
  const model = scriptedModel([
    { calls: [{ name: 'mcp_home_get_state', args: { entity_id: 'light.kitchen' } }] },
    { calls: [{ name: 'mcp_home_call_service', args: { domain: 'light', service: 'turn_off', body: { entity_id: 'light.kitchen' } } }] },
    { text: 'Asked.' },
  ]);
  const out = await studioCall(db, 'Is the kitchen light on? Then switch it off', model, () => Promise.reject(new Error('no network')));
  stop = true;
  await loop;
  assertEquals(asked.length, 1, 'only the read ran; switching off asks first');
  assertEquals([asked[0].server, asked[0].tool], ['homeassistant', HTTP_TOOL]);
  assertEquals(asked[0].args.method, 'GET');
  assertEquals(asked[0].args.path, '/api/states/light.kitchen');
  assertFalse(Object.keys(asked[0].args.headers).some((h) => /authorization/i.test(h)), 'ARO sends no key');
  assertStringIncludes(out.find((e) => e.type === 'tool_result').output, '"state":"on"');
  assertEquals(out.find((e) => e.type === 'confirm')?.cls, 'write');
  assertFalse(JSON.stringify(model.seen[0].tools ?? []).includes(HTTP_TOOL), 'the raw service is never offered to the model');

  // Checking it again: fine while the computer offers it; a clear message once it is removed.
  const ok = await connectCall(db, { action: 'test', id: added.connection.id });
  assertEquals(ok.error, undefined);
  const bridges = await bridgeReq(db, { action: 'list' });
  await bridgeReq(db, { action: 'revoke', id: bridges.bridges[0].id });
  const gone = await connectCall(db, { action: 'test', id: added.connection.id });
  assertStringIncludes(gone.error, 'No computer offers "homeassistant"');
  await db.pg.close();
});

Deno.test('templates action lists the self-hosted tools with the bridge command for each', pg, async () => {
  const db = await testDb();
  const out = await connectCall(db, { action: 'templates' });
  assertEquals(out.status, 200);
  assertEquals(out.templates.map((t: any) => t.id), TEMPLATES.map((t) => t.id));
  assertEquals(out.templates[0].bridge_command, 'node aro-bridge.mjs add-http homeassistant http://homeassistant.local:8123 --key-header Authorization --key-prefix "Bearer "');
  await db.pg.close();
});
