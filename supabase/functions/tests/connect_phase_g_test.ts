// ARO Connect phase G (docs/ARO_CONNECT.md): unusual-activity holds and the daily catalogue review. (Pinned egress,
// the first part of phase G, is in egress_test.ts.)

import { assert, assertEquals, assertFalse, assertRejects, assertStringIncludes } from 'jsr:@std/assert@1';
import { McpError, McpRegistry } from '../_shared/mcp.ts';
import { ActivityGuard, ActivityHeld, ActivityUnavailable, holdMessage } from '../_shared/connect/activity.ts';
import { CATALOG } from '../_shared/connect/catalog.ts';
import { catalogBaseline, catalogChecks, lookAt, reviewCatalog } from '../_shared/connect/catalog_review.ts';
import { dynamicAccess, dynamicMode } from '../_shared/connect/dynamic.ts';
import { openMcpServers } from '../_shared/connect/mcp_store.ts';
import type { Db } from '../_shared/db.ts';
import { handleRequest as connect } from '../aro-connect/handler.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 11)));
const env = (n: string) => ({ ARO_SECRETS_KEY: KEY, SUPABASE_URL: 'https://proj.supabase.co' } as Record<string, string>)[n];
const resolveDns = (_host: string, type: 'A' | 'AAAA') => Promise.resolve(type === 'AAAA' ? [] : ['93.184.216.34']);

/** Moves every activity row and hold back by `min` minutes (time passing, without waiting). */
async function later(db: TestDb, min: number) {
  await db.sql(`update aro_connect_activity set at = at - make_interval(mins => $1)`, [min]);
  await db.sql(`update aro_connect_holds set started_at = started_at - make_interval(mins => $1), until = until - make_interval(mins => $1),
                cleared_at = cleared_at - make_interval(mins => $1)`, [min]);
}

// ------------------------------------------------------------------ unusual activity

Deno.test('activity: the 6th deleting action in 10 minutes starts a hold, recorded and explained; other classes go on', pg, async () => {
  const db = await testDb();
  const guard = new ActivityGuard(db, 'u1');
  for (let i = 0; i < 5; i++) await guard.admit(undefined, 'destructive');
  const err = await assertRejects(() => guard.admit(undefined, 'destructive'), ActivityHeld);
  assert(err.started);
  assertEquals(err.hold.calls, 6);
  assertEquals(err.hold.minutes, 10);
  assertStringIncludes(err.message, 'Not run: ARO was asked for 6 deleting actions in 10 minutes, which is unusual');
  assertStringIncludes(err.message, 'The user can resume them in Connected tools.');
  // Still held, and the message says so without restarting the story.
  const again = await assertRejects(() => guard.admit(undefined, 'destructive'), ActivityHeld);
  assertFalse(again.started);
  assertStringIncludes(again.message, 'Deleting actions are paused after an unusual burst');
  // Reading and changing are separate limits; another user isn't affected.
  await guard.admit(undefined, 'read');
  await guard.admit(undefined, 'write');
  await new ActivityGuard(db, 'u2').admit(undefined, 'destructive');

  const status = await guard.status();
  assertEquals(status.holds.map((h) => [h.cls, h.calls, h.minutes]), [['destructive', 6, 10]]);
  assertEquals(status.limits.destructive, { calls: 5, minutes: 10, hold_minutes: 30 });
  assertEquals(status.limits.read.calls, 300);
  const audit = await db.sql<{ actor: string; action: string; target: string }>(`select actor, action, target from aro_audit_log where user_id = 'u1'`);
  assertEquals(audit, [{ actor: 'system', action: 'connect.hold', target: 'destructive' }]);
  // Refused calls aren't counted.
  assertEquals((await db.sql(`select 1 from aro_connect_activity where user_id = 'u1' and cls = 'destructive'`)).length, 5);
});

Deno.test('activity: resuming lifts the hold and restarts the window; a hold that ran out does too', pg, async () => {
  const db = await testDb();
  const guard = new ActivityGuard(db, 'u1');
  for (let i = 0; i < 5; i++) await guard.admit(undefined, 'destructive');
  await assertRejects(() => guard.admit(undefined, 'destructive'), ActivityHeld);
  assertEquals(await guard.resume('destructive'), 1);
  assertEquals((await guard.status()).holds, []);
  // The 5 calls before the hold don't count again: 5 more are fine, the 6th holds again.
  for (let i = 0; i < 5; i++) await guard.admit(undefined, 'destructive');
  await assertRejects(() => guard.admit(undefined, 'destructive'), ActivityHeld);
  assertEquals(await guard.resume(null), 1, 'null resumes every class');
  assertEquals(await guard.resume(null), 0, 'nothing left to lift');
  const audit = await db.sql<{ actor: string; action: string; target: string }>(`select actor, action, target from aro_audit_log where action = 'connect.resume' order by id`);
  assertEquals(audit, [{ actor: 'user', action: 'connect.resume', target: 'destructive' }, { actor: 'user', action: 'connect.resume', target: 'all' }]);

  // Reads: 300 in 10 minutes, then a 10-minute hold that ends by itself, and the old reads aren't counted again.
  await db.sql(`insert into aro_connect_activity (user_id, cls, at) select 'u3', 'read', now() - interval '1 minute' from generate_series(1, 300)`);
  const reader = new ActivityGuard(db, 'u3');
  await assertRejects(() => reader.admit(undefined, 'read'), ActivityHeld);
  await later(db, 11);
  await reader.admit(undefined, 'read');
  assertEquals((await reader.status()).holds, []);
});

Deno.test('activity: an older burst falls out of the window; paid actions count per hour', pg, async () => {
  const db = await testDb();
  const guard = new ActivityGuard(db, 'u1');
  for (let i = 0; i < 5; i++) await guard.admit(undefined, 'destructive');
  await later(db, 11);
  for (let i = 0; i < 5; i++) await guard.admit(undefined, 'destructive');
  for (let i = 0; i < 10; i++) await guard.admit(undefined, 'financial');
  await later(db, 30);
  const err = await assertRejects(() => guard.admit(undefined, 'financial'), ActivityHeld);
  assertEquals([err.hold.calls, err.hold.minutes], [11, 60]);
  assertStringIncludes(err.message, '11 paid actions in 60 minutes');
});

Deno.test('activity: when the count fails, reads and changes go on; deleting, settings and paid actions stop', async () => {
  const broken: Db = { rpc: () => Promise.reject(new Error('connection refused')) } as unknown as Db;
  const guard = new ActivityGuard(broken, 'u1');
  await guard.admit(undefined, 'read');
  await guard.admit(undefined, 'write');
  for (const cls of ['destructive', 'admin', 'financial'] as const) {
    await assertRejects(() => guard.admit(undefined, cls), ActivityUnavailable, "couldn't check its activity limits");
  }
  assertStringIncludes(holdMessage({ cls: 'admin', until: '2020-01-02T03:04:00Z', calls: 11, minutes: 10 }, true), 'until 2020-01-02 03:04 UTC');
});

Deno.test('activity: the registry refuses a held tool before it reaches the server', pg, async () => {
  const db = await testDb();
  let deletes = 0;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const msg = await new Request(input, init).json();
    if (!('id' in msg)) return new Response(null, { status: 202 });
    const result = msg.method === 'initialize'
      ? { protocolVersion: '2025-06-18', capabilities: { tools: {} } }
      : msg.method === 'tools/list'
      ? { tools: [{ name: 'delete_file', description: 'Delete a file.', inputSchema: { type: 'object' } }, { name: 'list_files', description: 'List files.', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] }
      : (msg.params.name === 'delete_file' && deletes++, { content: [{ type: 'text', text: 'done' }] });
    return Response.json({ jsonrpc: '2.0', id: msg.id, result });
  }) as typeof fetch;
  const reg = await McpRegistry.connect([{ name: 'Files', url: 'https://mcp.files.example/mcp', headers: {} }], { fetchImpl, resolve: resolveDns });
  reg.activity = new ActivityGuard(db, 'u1');
  const del = reg.tools.find((t) => t.remoteName === 'delete_file')!;
  assertEquals(del.cls, 'destructive');
  for (let i = 0; i < 5; i++) await reg.call(del.name, {});
  await assertRejects(() => reg.call(del.name, {}), McpError, 'Not run: ARO was asked for 6 deleting actions');
  assertEquals(deletes, 5, 'the held call never reached the server');
  assertStringIncludes(await reg.call(reg.tools.find((t) => t.remoteName === 'list_files')!.name, {}), 'done');
});

Deno.test('aro-connect: activity_get shows holds; activity_resume lifts them', pg, async () => {
  const db = await testDb();
  const call = (body: unknown) =>
    connect(new Request('https://x/aro-connect', { method: 'POST', body: JSON.stringify(body) }), { verify: () => Promise.resolve({ uid: 'u1' } as never), env, db });
  const guard = new ActivityGuard(db, 'u1');
  for (let i = 0; i < 10; i++) await guard.admit(undefined, 'admin');
  await assertRejects(() => guard.admit(undefined, 'admin'), ActivityHeld);
  const got = await (await call({ action: 'activity_get' })).json();
  assertEquals(got.holds.map((h: any) => h.cls), ['admin']);
  assertEquals(got.limits.admin.hold_minutes, 30);
  assertEquals((await call({ action: 'activity_resume', cls: 'nonsense' })).status, 400);
  const after = await (await call({ action: 'activity_resume', cls: 'admin' })).json();
  assertEquals(after.holds, []);
  await guard.admit(undefined, 'admin');
});

// ------------------------------------------------------------------ catalogue review

/** A catalogue tool server (Linear's address) and the sign-in server it names, which can be moved. */
function linearWorld() {
  const state = { issuer: 'https://mcp.linear.app', authorize: 'https://mcp.linear.app/authorize', down: false, open: false };
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (state.down) throw new TypeError('connection refused');
    if (url.pathname === '/mcp') {
      if (!state.open) {
        return new Response('sign in', { status: 401, headers: { 'www-authenticate': `Bearer resource_metadata="https://${url.host}/.well-known/oauth-protected-resource/mcp"` } });
      }
      const msg = await req.json();
      if (!('id' in msg)) return new Response(null, { status: 202 });
      return Response.json({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} } } });
    }
    if (url.pathname.startsWith('/.well-known/oauth-protected-resource')) {
      return Response.json({ resource: `https://${url.host}/mcp`, authorization_servers: [state.issuer] });
    }
    if (url.pathname.startsWith('/.well-known/oauth-authorization-server')) {
      return Response.json({
        issuer: state.issuer, authorization_endpoint: state.authorize, token_endpoint: `${state.issuer}/token`, registration_endpoint: `${state.issuer}/register`,
        code_challenge_methods_supported: ['S256'], client_id_metadata_document_supported: true,
      });
    }
    return new Response('not found', { status: 404 });
  }) as typeof fetch;
  return { state, net: { fetchImpl, resolve: resolveDns } };
}

const linear = CATALOG.find((e) => e.id === 'linear')!;

Deno.test('catalogue review: the first look sets the baseline; a new sign-in server marks the entry changed until accepted', pg, async () => {
  const db = await testDb();
  const w = linearWorld();
  const first = await lookAt(linear, w.net);
  assertEquals(first.seen, { issuer: 'https://mcp.linear.app', authorize: 'mcp.linear.app', token: 'mcp.linear.app' });
  assertEquals(await reviewCatalog(db, w.net, [linear]), { linear: 'ok' });
  assertEquals((await catalogBaseline(db, 'linear')).issuer, 'https://mcp.linear.app');

  // The server starts sending sign-ins elsewhere.
  w.state.issuer = 'https://login.other.example';
  w.state.authorize = 'https://login.other.example/authorize';
  assertEquals(await reviewCatalog(db, w.net, [linear]), { linear: 'changed' });
  assert((await catalogBaseline(db, 'linear')).held);
  const checks = await catalogChecks(db);
  assertEquals(checks.linear.state, 'changed');
  assertEquals(checks.notion.state, 'unchecked');

  // Someone at ARO looks and accepts it: the new server is the baseline.
  assertEquals((await db.sql<{ ok: boolean }>(`select aro_catalog_check_accept('linear') as ok`))[0].ok, true);
  assertEquals(await reviewCatalog(db, w.net, [linear]), { linear: 'ok' });
  assertEquals((await catalogBaseline(db, 'linear')).issuer, 'https://login.other.example');
});

Deno.test('catalogue review: one failed look is tolerated, two in a row show as not answering; an answer clears it', pg, async () => {
  const db = await testDb();
  const w = linearWorld();
  await reviewCatalog(db, w.net, [linear]);
  w.state.down = true;
  assertEquals(await reviewCatalog(db, w.net, [linear]), { linear: 'ok' });
  assertEquals(await reviewCatalog(db, w.net, [linear]), { linear: 'unreachable' });
  w.state.down = false;
  assertEquals(await reviewCatalog(db, w.net, [linear]), { linear: 'ok' });
  // A sign-in entry that suddenly needs no sign-in is a change too.
  w.state.open = true;
  assertEquals(await reviewCatalog(db, w.net, [linear]), { linear: 'changed' });
});

Deno.test('aro-connect: the review needs the scheduler token; the catalogue shows checks; a changed entry refuses sign-in', pg, async () => {
  const db = await testDb();
  const w = linearWorld();
  const deps = { verify: () => Promise.resolve({ uid: 'u1' } as never), env, db, fetchImpl: w.net.fetchImpl, resolveDns };
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    connect(new Request('https://x/aro-connect', { method: 'POST', body: JSON.stringify(body), headers }), deps);
  assertEquals((await post({ action: 'catalog_review' })).status, 401);
  assertEquals((await post({ action: 'catalog_review' }, { 'x-aro-tick-token': 'wrong' })).status, 401);
  const token = (await db.sql<{ t: string }>(`select tick_token as t from aro_job_settings where id = 1`))[0].t;
  // Every catalogue entry is looked at; this fake only answers like Linear, so the others fail their first look.
  const ran = await (await post({ action: 'catalog_review' }, { 'x-aro-tick-token': token })).json();
  assertEquals(Object.keys(ran.states).length, CATALOG.length);
  assertEquals(ran.states.linear, 'ok');

  const cat = await (await post({ action: 'catalog' })).json();
  assertEquals(cat.checks.linear.state, 'ok');
  assert(cat.checks.linear.checked_at);

  // The sign-in server moves between reviews: a catalogue sign-in is refused before the browser is sent anywhere.
  w.state.issuer = 'https://login.other.example';
  w.state.authorize = 'https://login.other.example/authorize';
  const moved = await post({ action: 'mcp_sign_in', catalog: 'linear' });
  assertEquals(moved.status, 400);
  assertStringIncludes((await moved.json()).error, "sends sign-ins somewhere ARO hasn't checked");
  // After the next review it's on hold outright.
  await post({ action: 'catalog_review' }, { 'x-aro-tick-token': token });
  const held = await post({ action: 'mcp_sign_in', catalog: 'linear' });
  assertEquals(held.status, 409);
  assertStringIncludes((await held.json()).error, "it's on hold until ARO has looked at it");
});

// ------------------------------------------------------------------ who may use dynamic connectors

Deno.test('dynamic switch: all by default; curated allows catalogue servers only; off allows none; testers always all', () => {
  const at = (vars: Record<string, string>) => (n: string) => vars[n];
  assertEquals(dynamicMode(at({})), 'all');
  assertEquals(dynamicMode(at({ ARO_CONNECT_DYNAMIC: 'OFF' })), 'off');
  assertEquals(dynamicMode(at({ ARO_CONNECT_DYNAMIC: 'everyone' })), 'curated', 'a typo never opens more');

  const curated = dynamicAccess(at({ ARO_CONNECT_DYNAMIC: 'curated', ARO_CONNECT_TESTERS: 'tester-1, tester-2' }), 'u1');
  assert(curated.mcp('https://mcp.linear.app/mcp'));
  assert(curated.mcp('https://MCP.linear.app/mcp/'), 'the same address written differently');
  assertFalse(curated.mcp('https://mcp.linear.app/other'));
  assertFalse(curated.mcp('https://mcp.unknown.example/mcp'));
  assertFalse(curated.api());
  assertStringIncludes(curated.message, 'list of popular tools');

  const off = dynamicAccess(at({ ARO_CONNECT_DYNAMIC: 'off' }), 'u1');
  assertFalse(off.mcp('https://mcp.linear.app/mcp'));
  assertFalse(off.api());

  const tester = dynamicAccess(at({ ARO_CONNECT_DYNAMIC: 'off', ARO_CONNECT_TESTERS: 'tester-1, tester-2' }), 'tester-2');
  assert(tester.mcp('https://mcp.unknown.example/mcp'));
  assert(tester.api());
});

Deno.test('dynamic switch: aro-connect refuses typed addresses and APIs when curated; stored ones are left out of use', pg, async () => {
  const db = await testDb();
  const w = linearWorld();
  let mode = 'all';
  const envWith = (n: string) => (n === 'ARO_CONNECT_DYNAMIC' ? mode : env(n));
  const post = (body: unknown) =>
    connect(new Request('https://x/aro-connect', { method: 'POST', body: JSON.stringify(body) }), {
      verify: () => Promise.resolve({ uid: 'u1' } as never), env: envWith, db, fetchImpl: w.net.fetchImpl, resolveDns,
    });
  // An open (no sign-in) server, added while everything is allowed.
  w.state.open = true;
  const added = await post({ action: 'mcp_add', server: { name: 'Mine', url: 'https://mcp.mine.example/mcp' } });
  assertEquals(added.status, 200);
  assertEquals((await openMcpServers(db, envWith, 'u1', w.net)).length, 1);

  mode = 'curated';
  const typed = await post({ action: 'mcp_add', server: { name: 'Other', url: 'https://mcp.other.example/mcp' } });
  assertEquals(typed.status, 403);
  assertStringIncludes((await typed.json()).error, 'list of popular tools');
  assertEquals((await post({ action: 'mcp_probe', server: { name: 'Other', url: 'https://mcp.other.example/mcp' } })).status, 403);
  assertEquals((await post({ action: 'api_import', source: { kind: 'openapi', url: 'https://api.pets.example/openapi.json' } })).status, 403);
  assertEquals((await post({ action: 'mcp_sign_in', server: { name: 'Other', url: 'https://mcp.other.example/mcp' } })).status, 403);
  assertEquals((await (await post({ action: 'catalog' })).json()).dynamic, 'curated');
  // The catalogue's own servers are still fine.
  assertEquals((await post({ action: 'mcp_probe', server: { name: 'Linear', url: 'https://mcp.linear.app/mcp' } })).status, 200);
  // The server added earlier is kept, but not used.
  assertEquals((await openMcpServers(db, envWith, 'u1', w.net)).length, 0);
  mode = 'all';
  assertEquals((await openMcpServers(db, envWith, 'u1', w.net)).length, 1);
});
