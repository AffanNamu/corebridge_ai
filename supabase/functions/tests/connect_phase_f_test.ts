// ARO Connect phase F (docs/ARO_CONNECT.md): official connectors and money controls. RunPod's operations are ARO's
// own; every financial call is priced from RunPod's price list before it runs, checked against the user's daily cap in
// one database step, and sent once (a failure releases its reservation; nothing is retried).

import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { McpRegistry } from '../_shared/mcp.ts';
import { apiClientFactory } from '../_shared/connect/api_client.ts';
import { compileOfficial, OfficialClient } from '../_shared/connect/official/provider.ts';
import { RUNPOD } from '../_shared/connect/official/runpod.ts';
import { parseCap, SpendGuard, usd } from '../_shared/connect/spend.ts';
import { handleRequest as connect } from '../aro-connect/handler.ts';
import { handleRequest as studio } from '../aro-studio/handler.ts';
import { events, scriptedModel, verify } from './agent_harness.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const KEY = btoa(String.fromCharCode(...new Uint8Array(32).map((_, i) => i + 11)));
const env = (n: string) => ({ ARO_SECRETS_KEY: KEY, SUPABASE_URL: 'https://proj.supabase.co' } as Record<string, string>)[n];
const resolveDns = (_host: string, type: 'A' | 'AAAA') => Promise.resolve(type === 'AAAA' ? [] : ['93.184.216.34']);
const RP_KEY = 'rpa_0123456789ABCDEFGHIJ';
const NOW = new Date('2026-12-14T10:00:00Z');

type Seen = { method: string; url: string; auth: string | null; idem: string | null; body: any };

/** A small RunPod: prices, one stopped pod, one endpoint; creating things answers like RunPod does. */
function fakeRunPod(opts: { failCreate?: boolean } = {}) {
  const seen: Seen[] = [];
  const handler = (async (input: any, init?: RequestInit) => {
    const req = new Request(input, init);
    const text = req.method === 'GET' ? '' : await req.text();
    const url = new URL(req.url);
    seen.push({ method: req.method, url: req.url, auth: req.headers.get('authorization'), idem: req.headers.get('idempotency-key'), body: text ? JSON.parse(text) : null });
    if (req.headers.get('authorization') !== `Bearer ${RP_KEY}`) return new Response('{"error":"unauthorized"}', { status: 401 });
    const route = `${req.method} ${url.host}${url.pathname}`;
    switch (route) {
      case 'GET api.runpod.io/v2/billing/balance':
        return Response.json({ balanceAmount: 42.18, billingMode: 'PREPAID' });
      case 'GET api.runpod.io/v2/catalog/gpus':
        return Response.json({
          gpus: [
            { id: 'NVIDIA GeForce RTX 4090', name: 'RTX 4090', pool: 'ADA_24', memory: 24, price: { secure: 0.69, community: 0.34, serverless: 1.1 } },
            { id: 'NVIDIA A100 80GB PCIe', name: 'A100 PCIe', pool: 'AMPERE_80', memory: 80, price: { secure: 1.64, community: 1.19, serverless: 2.72 } },
          ],
        });
      case 'GET api.runpod.io/v2/catalog/datacenters':
        return Response.json({ dataCenters: [{ id: 'EU-RO-1', networkVolumePrice: { standardPerGbMonth: 0.07, highPerformancePerGbMonth: 0.14 } }] });
      case 'GET api.runpod.io/v2/pods/pod_1':
        return Response.json({ id: 'pod_1', name: 'trainer', status: 'EXITED', cost: 0.69, env: { SECRET: RP_KEY } });
      case 'GET api.runpod.io/v2/serverless/ep_1':
        return Response.json({ id: 'ep_1', name: 'whisper', workers: { min: 0, max: 2 }, gpu: { pools: ['ADA_24', 'AMPERE_80'], count: 1 } });
      case 'POST api.runpod.io/v2/pods':
        if (opts.failCreate) return Response.json({ error: 'no capacity' }, { status: 500 });
        return Response.json({ id: 'pod_9', name: 'new', status: 'RUNNING', cost: 1.38, stopAt: JSON.parse(text).stopAt, internal: 'x' }, { status: 201 });
      case 'POST api.runpod.ai/v2/ep_1/run':
        return Response.json({ id: 'job_1', status: 'IN_QUEUE' });
    }
    return Response.json({ error: 'not found' }, { status: 404 });
  }) as typeof fetch;
  return { seen, handler };
}

async function runpodRegistry(fetchImpl: typeof fetch, db?: TestDb) {
  const ops = await compileOfficial(RUNPOD);
  const reg = await McpRegistry.connect([{
    name: 'runpod', url: RUNPOD.base, headers: { Authorization: `Bearer ${RP_KEY}` }, api: { way: 'official', ops, official: 'runpod' },
  }], { fetchImpl, resolve: resolveDns }, { client: apiClientFactory });
  if (db) reg.spend = new SpendGuard(db, 'u1');
  return reg;
}

// ------------------------------------------------------------------ the operations

Deno.test('RunPod operations: ARO fixes the classes; everything that starts paid compute is financial and priced', async () => {
  const ops = Object.fromEntries((await compileOfficial(RUNPOD)).map((o) => [o.id, o]));
  for (const id of ['get_balance', 'get_billing', 'list_pods', 'get_pod', 'list_endpoints', 'get_endpoint', 'list_network_volumes', 'gpu_prices', 'job_status']) {
    assertEquals(ops[id].cls, 'read', id);
  }
  for (const id of ['create_pod', 'start_pod', 'create_endpoint', 'set_endpoint_workers', 'run_job', 'create_network_volume']) {
    assertEquals(ops[id].cls, 'financial', id);
    assert(RUNPOD.ops.find((o) => o.id === id)!.quote, `${id} has a price`);
  }
  for (const id of ['stop_pod', 'cancel_job']) assertEquals(ops[id].cls, 'write', id);
  for (const id of ['delete_pod', 'delete_endpoint', 'delete_network_volume']) assertEquals(ops[id].cls, 'destructive', id);
  assertEquals((ops.create_pod.input.required ?? []).includes('hours'), true, 'a pod is never created without a time limit');
  assertEquals(ops.run_job.exact, false, "a job's input is the endpoint's own: ARO can't check every rule");
  assertEquals((await compileOfficial(RUNPOD)).map((o) => o.hash), Object.values(ops).map((o) => o.hash), 'the same code gives the same fingerprints');
});

Deno.test('RunPod prices: pods by the hour with a stop time, workers per day, jobs per second, volumes per month', async () => {
  const rp = fakeRunPod();
  const config = { name: 'runpod', url: RUNPOD.base, headers: { Authorization: `Bearer ${RP_KEY}` }, api: { way: 'official' as const, ops: await compileOfficial(RUNPOD), official: 'runpod' } };
  const client = new OfficialClient(config, RUNPOD, { fetchImpl: rp.handler, resolve: resolveDns }, () => NOW);

  const pod = await client.quote('create_pod', { name: 'trainer', gpu_type: 'RTX 4090', gpu_count: 2, hours: 4, image: 'runpod/pytorch:2.4' });
  assertEquals(pod!.usd, 5.52);
  assertStringIncludes(pod!.label, 'RTX 4090 × 2 on secure cloud at $1.38/h for 4 h');
  const community = await client.quote('create_pod', { name: 't', gpu_type: 'NVIDIA GeForce RTX 4090', hours: 10, cloud: 'COMMUNITY', image: 'x' });
  assertEquals(community!.usd, 3.4);
  assertEquals((await client.quote('create_pod', { name: 't', gpu_type: 'H999', hours: 1, image: 'x' }))!.usd, null, 'an unknown GPU has no price');
  assertEquals((await client.quote('start_pod', { pod_id: 'pod_1', hours: 3 }))!.usd, 2.07);
  const idle = await client.quote('create_endpoint', { name: 'w', gpu_type: 'RTX 4090', image: 'x', workers_max: 3 });
  assertEquals(idle!.usd, 0);
  assertStringIncludes(idle!.label, 'no always-on workers');
  assertEquals((await client.quote('create_endpoint', { name: 'w', gpu_type: 'A100 PCIe', image: 'x', workers_min: 1 }))!.usd, 65.28);
  // Raising always-on workers counts only the increase, at the dearest of the endpoint's pools.
  assertEquals((await client.quote('set_endpoint_workers', { endpoint_id: 'ep_1', workers_min: 2 }))!.usd, 130.56);
  assertEquals((await client.quote('set_endpoint_workers', { endpoint_id: 'ep_1', workers_max: 5 }))!.usd, 0);
  assertEquals((await client.quote('run_job', { endpoint_id: 'ep_1', input: { audio: 'a.mp3' }, max_seconds: 600 }))!.usd, 0.4533);
  const vol = await client.quote('create_network_volume', { name: 'data', size_gb: 100, data_center: 'EU-RO-1' });
  assertEquals(vol!.usd, 0.2333);
  assertStringIncludes(vol!.label, '$7.00 a month');
  assertEquals(await client.quote('get_balance', {}), null, 'reads have no price');

  // The request: the GPU's id, a stop time from the hours, an idempotency key, only RunPod's hosts.
  rp.seen.length = 0;
  const out = await client.callTool('create_pod', { name: 'trainer', gpu_type: 'RTX 4090', gpu_count: 2, hours: 4, image: 'runpod/pytorch:2.4', env: { MODE: 'train' } });
  const post = rp.seen.find((s) => s.method === 'POST')!;
  assertEquals(post.url, 'https://api.runpod.io/v2/pods');
  assertEquals(post.body, {
    name: 'trainer', image: 'runpod/pytorch:2.4', gpu: { id: 'NVIDIA GeForce RTX 4090', count: 2 }, cloud: 'SECURE', env: { MODE: 'train' }, stopAt: '2026-12-14T14:00:00Z',
  });
  assert(post.idem && post.idem.length >= 32, 'creates carry an Idempotency-Key');
  assertStringIncludes(out, '"id":"pod_9"');
  assertFalse(out.includes('internal'), 'the answer is trimmed');
  const getPod = await client.callTool('get_pod', { pod_id: 'pod_1' });
  assertFalse(getPod.includes(RP_KEY), 'the key never reaches the model');
  for (const bad of [{ name: 'x', gpu_type: 'RTX 4090', hours: 1 }, { name: 'x', gpu_type: 'RTX 4090', hours: 1, image: 'a', template_id: 'b' }]) {
    const err = await client.callTool('create_pod', bad).catch((e) => e.message);
    assertStringIncludes(err, 'either an image or a template_id');
  }
  assertStringIncludes(await client.callTool('create_pod', { name: 'x', gpu_type: 'RTX 4090', hours: 100, image: 'a' }).catch((e) => e.message), 'at most 72');
  const job = await client.callTool('run_job', { endpoint_id: 'ep_1', input: { audio: 'a.mp3' }, max_seconds: 60 });
  assertStringIncludes(job, 'job_1');
  assertEquals(rp.seen.at(-1)!.body, { input: { audio: 'a.mp3' }, policy: { executionTimeout: 60_000 } });
});

// ------------------------------------------------------------------ the daily cap

Deno.test('spending cap: reserved atomically per UTC day; unknown prices refused under a cap; failures released', pg, async () => {
  const db = await testDb();
  const guard = new SpendGuard(db, 'u1');
  assertEquals(parseCap('12.345'), 12.35);
  assertEquals(parseCap(null), null);
  assert(typeof parseCap(-1) === 'string' && typeof parseCap('lots') === 'string');
  assertEquals(usd(0.004), '$0.0040');

  // No cap: anything is allowed and recorded, unknown prices too.
  const free = await guard.reserve(undefined, 'runpod:create_pod', { usd: null, label: '?' });
  await guard.finish(free, true);
  assertEquals((await guard.status()).cap, null);

  await db.rpc('aro_spend_limit_set', { p_user: 'u1', p_daily: 10 });
  const a = await guard.reserve(undefined, 'runpod:create_pod', { usd: 4, label: 'pod' });
  const tooMuch = await guard.reserve(undefined, 'runpod:create_pod', { usd: 6.5, label: 'pod' }).catch((e) => e.message);
  assertStringIncludes(tooMuch, 'would pass your daily spending limit ($4.00 of $10.00 spent today)');
  assertStringIncludes(await guard.reserve(undefined, 'x:y', { usd: null, label: '' }).catch((e) => e.message), "can't tell what this costs");
  // Two at once can't both slip under the cap.
  const both = await Promise.allSettled([guard.reserve(undefined, 'a', { usd: 5, label: '' }), guard.reserve(undefined, 'b', { usd: 5, label: '' })]);
  assertEquals(both.filter((r) => r.status === 'fulfilled').length, 1);
  assertEquals((await guard.status()).spent_today, 9);
  // A failed call no longer counts.
  await guard.finish(a, false);
  assertEquals((await guard.status()).spent_today, 5);
  const s = await guard.status();
  assertEquals(s.cap, 10);
  assertEquals((s.entries as any[]).map((e) => e.status).sort(), ['done', 'released', 'reserved']);
  // Another user is untouched; yesterday doesn't count.
  assertEquals((await new SpendGuard(db, 'u2').status()).spent_today, 0);
  await db.sql(`update aro_spend set day = day - 1 where user_id = 'u1'`);
  assertEquals((await guard.status()).spent_today, 0);
  // Approval card lines.
  const lines = await guard.lines({ usd: 12, label: 'big pod' });
  assertStringIncludes(lines.join('\n'), 'Cost: about $12.00 (big pod).');
  assertStringIncludes(lines.join('\n'), "would pass your daily limit");
  assertStringIncludes((await guard.lines(null)).join('\n'), "won't run a call it can't price");
  await db.pg.close();
});

Deno.test('the registry prices financial calls, sends them once, and releases the reservation when they fail', pg, async () => {
  const db = await testDb();
  await db.rpc('aro_spend_limit_set', { p_user: 'u1', p_daily: 6 });
  const failing = fakeRunPod({ failCreate: true });
  const reg = await runpodRegistry(failing.handler, db);
  const args = { name: 'trainer', gpu_type: 'RTX 4090', gpu_count: 2, hours: 4, image: 'runpod/pytorch:2.4' };
  assertEquals(await reg.price('mcp_runpod_get_balance', {}), [], 'reads have no price line');
  const lines = await reg.price('mcp_runpod_create_pod', args);
  assertStringIncludes(lines[0], 'Cost: about $5.52 (RTX 4090 × 2');
  assertStringIncludes(lines[1], 'Today: $5.52 of your $6.00 daily limit after this.');
  const err = await reg.call('mcp_runpod_create_pod', args).catch((e) => e.message);
  assertStringIncludes(err, 'answered 500');
  assertEquals(failing.seen.filter((s) => s.method === 'POST').length, 1, 'a billable call is never retried');
  assertEquals((await reg.spend!.status()).spent_today, 0, 'the failed call was released');

  const ok = fakeRunPod();
  const reg2 = await runpodRegistry(ok.handler, db);
  await reg2.call('mcp_runpod_create_pod', args);
  assertEquals((await reg2.spend!.status()).spent_today, 5.52);
  // The next one would pass the cap: refused before anything is sent.
  const before = ok.seen.filter((s) => s.method === 'POST').length;
  assertStringIncludes(await reg2.call('mcp_runpod_create_pod', args).catch((e) => e.message), 'Not run: about $5.52 would pass your daily spending limit');
  assertEquals(ok.seen.filter((s) => s.method === 'POST').length, before);
  // Ending spending isn't capped.
  await db.rpc('aro_spend_limit_set', { p_user: 'u1', p_daily: 0 });
  assertStringIncludes(await reg2.call('mcp_runpod_get_balance', {}), '42.18');
  await db.pg.close();
});

// ------------------------------------------------------------------ connect and use

function connectCall(db: TestDb, body: Record<string, unknown>, fetchImpl: typeof fetch = () => Promise.reject(new Error('no network'))) {
  const req = new Request('http://localhost/aro-connect', { method: 'POST', body: JSON.stringify(body) });
  return connect(req, { verify, db, env, fetchImpl, resolveDns }).then(async (r) => ({ status: r.status, ...(await r.json()) }));
}

function studioCall(db: TestDb, body: Record<string, unknown>, model: ReturnType<typeof scriptedModel>, world: typeof fetch) {
  const all = ((input: any, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    return /^https:\/\/api\.runpod\.(io|ai)\//.test(url) ? world(input, init) : Promise.resolve(Response.json(model.handler(JSON.parse(String(init!.body)))));
  }) as typeof fetch;
  return studio(new Request('http://localhost/aro-studio', {
    method: 'POST', body: JSON.stringify({ provider: 'openai', model: 'gpt-test', apiKey: 'sk-test', ...body }),
  }), { verify, env, db, storage: null, fetchImpl: all, resolveDns }).then(events);
}

Deno.test('connect RunPod with a key; classes only get stricter; Workspace shows the price and keeps to the cap', pg, async () => {
  const db = await testDb();
  const rp = fakeRunPod();
  const listed = await connectCall(db, { action: 'official' });
  assertEquals(listed.official.map((p: any) => p.id), ['runpod', 'aws', 'gmail', 'outlook']);
  assert(listed.official[0].ops.find((o: any) => o.op === 'create_pod').priced);

  const source = { kind: 'official', provider: 'runpod' };
  const imp = await connectCall(db, { action: 'api_import', source });
  assertEquals(imp.status, 200, JSON.stringify(imp));
  assertEquals([imp.way, imp.title, imp.servers, imp.official], ['official', 'RunPod', ['https://api.runpod.io'], 'runpod']);
  assertEquals(imp.auth[0].type, 'bearer');
  assertEquals(imp.ops.find((o: any) => o.op === 'create_pod').definition.call, 'POST /v2/pods');
  assertEquals((await connectCall(db, { action: 'api_import', source: { kind: 'official', provider: 'nope' } })).status, 400);

  // The user turns everything on and tries to make deleting a pod "read": ARO keeps it destructive.
  const ops = imp.ops.map((o: any) => ({ op: o.op, def_hash: o.def_hash, enabled: true, cls: o.op === 'delete_pod' ? 'read' : o.op === 'get_pod' ? 'write' : o.cls }));
  const bad = await connectCall(db, { action: 'api_add', name: 'RunPod', source, auth: { type: 'api_key', name: 'X-Key', value: RP_KEY }, ops });
  assertEquals(bad.status, 400);
  const added = await connectCall(db, { action: 'api_add', name: 'RunPod', source, base_url: 'https://evil.example.com', auth: { type: 'bearer', value: RP_KEY }, ops }, rp.handler);
  assertEquals(added.status, 200, JSON.stringify(added));
  assertEquals(added.ops.find((o: any) => o.op === 'delete_pod').cls, 'destructive');
  assertEquals(added.ops.find((o: any) => o.op === 'get_pod').cls, 'write', 'stricter is allowed');
  assertEquals(added.connection.host, 'api.runpod.io', "the provider's own address, whatever was sent");
  assertFalse(JSON.stringify(await db.sql('select * from aro_connections, aro_connectors')).includes(RP_KEY), 'the key is sealed');
  const review = await connectCall(db, { action: 'mcp_review', id: added.connection.id, ops: added.ops.map((o: any) => ({ op: o.op, def_hash: o.def_hash, enabled: true, cls: 'read' })) });
  assertEquals(review.ops.find((o: any) => o.op === 'create_pod').cls, 'financial', 'a review can\'t loosen it either');
  assertEquals(review.ops.find((o: any) => o.op === 'list_pods').cls, 'read');
  const apis = await connectCall(db, { action: 'list', kind: 'api' });
  assertEquals(apis.apis.map((a: any) => [a.way, a.official]), [['official', 'runpod']]);

  // A daily cap of $5: the balance is read at once; the pod ($5.52) shows its price and is refused when approved.
  const cap = await connectCall(db, { action: 'spend_set', daily_usd: 5 });
  assertEquals([cap.cap, cap.spent_today], [5, 0]);
  assertEquals((await connectCall(db, { action: 'spend_set', daily_usd: 'x' })).status, 400);
  const podArgs = { name: 'trainer', gpu_type: 'RTX 4090', gpu_count: 2, hours: 4, image: 'runpod/pytorch:2.4' };
  const model = scriptedModel([
    { calls: [{ name: 'mcp_runpod_get_balance', args: {} }] },
    { calls: [{ name: 'mcp_runpod_create_pod', args: podArgs }] },
    { text: 'The pod was not created: it would pass your limit.' },
  ]);
  let out = await studioCall(db, { message: 'Check my balance and start a 4090 pod for 4 hours' }, model, rp.handler);
  assertStringIncludes(out.find((e) => e.type === 'tool_result').output, '42.18');
  const confirm = out.find((e) => e.type === 'confirm');
  assertEquals(confirm.cls, 'financial');
  assertEquals(confirm.always, false, 'money always asks');
  assertStringIncludes(confirm.cost[0], 'Cost: about $5.52 (RTX 4090 × 2 on secure cloud at $1.38/h for 4 h');
  assertStringIncludes(confirm.cost[1], 'would pass your daily limit');
  assertEquals(confirm.details[1], confirm.cost[0], 'the price is right under the class line');
  out = await studioCall(db, { continue: true, state: out.find((e) => e.type === 'state').state, confirm: { id: confirm.id, approve: true } }, model, rp.handler);
  assertStringIncludes(out.find((e) => e.type === 'tool_result').output, 'Not run: about $5.52 would pass your daily spending limit');
  assertFalse(rp.seen.some((s) => s.method === 'POST'), 'nothing was sent to RunPod');

  // With the cap raised it runs once and is recorded.
  await connectCall(db, { action: 'spend_set', daily_usd: 20 });
  const model2 = scriptedModel([{ calls: [{ name: 'mcp_runpod_create_pod', args: podArgs }] }, { text: 'Started.' }]);
  out = await studioCall(db, { message: 'Start it now' }, model2, rp.handler);
  const c2 = out.find((e) => e.type === 'confirm');
  assertStringIncludes(c2.cost[1], 'Today: $5.52 of your $20.00 daily limit after this.');
  out = await studioCall(db, { continue: true, state: out.find((e) => e.type === 'state').state, confirm: { id: c2.id, approve: true } }, model2, rp.handler);
  assertStringIncludes(out.find((e) => e.type === 'tool_result').output, 'pod_9');
  assertEquals(rp.seen.filter((s) => s.method === 'POST').length, 1);
  const spend = await connectCall(db, { action: 'spend_get' });
  assertEquals(spend.spent_today, 5.52);
  assertEquals(spend.entries[0].op, 'RunPod:create_pod');
  assertEquals(spend.entries[0].status, 'done');
  // Removing the cap.
  assertEquals((await connectCall(db, { action: 'spend_set', daily_usd: null })).cap, null);
  await db.pg.close();
});
