// ARO's cloud computer: `aro-bridge cloud` runs one headless browser session from the environment and switches off
// when idle, at its time limit, or when ARO ends the session.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { cloudConfig, run } from '../aro-bridge.mjs';

const FAKE = { command: process.execPath, args: [fileURLToPath(new URL('./fake_mcp_server.mjs', import.meta.url))] };
const TOKEN = 'arob_' + 'a'.repeat(40);

test('cloud: settings from the environment, a headless browser and nothing else', () => {
  const c = cloudConfig({ ARO_BRIDGE_URL: 'https://p.supabase.co/functions/v1/aro-bridge', ARO_CLOUD_TOKEN: TOKEN, ARO_CLOUD_MCP: '/opt/pwmcp/cli.js', ARO_CLOUD_IDLE_SECONDS: '120' });
  assert.equal(typeof c, 'object');
  assert.deepEqual(Object.keys(c.servers), ['browser']);
  const b = c.servers.browser;
  assert.equal(b.command, 'node');
  assert.deepEqual(b.args.slice(0, 7), ['/opt/pwmcp/cli.js', '--isolated', '--headless', '--browser', 'chromium', '--no-sandbox', '--output-dir']);
  assert.ok(b.hidden.includes('browser_evaluate'), 'the tools that run page code stay off');
  assert.ok(b.readOnly.includes('browser_take_screenshot'));
  assert.equal(c.idleMs, 120_000);
  assert.equal(c.maxMs, 30 * 60_000);
  assert.equal(cloudConfig({ ARO_BRIDGE_URL: 'https://x', ARO_CLOUD_TOKEN: TOKEN, ARO_CLOUD_IDLE_SECONDS: '5', ARO_CLOUD_MAX_MINUTES: '999' }).idleMs, 30_000, 'at least 30 s');
  assert.equal(cloudConfig({ ARO_BRIDGE_URL: 'https://x', ARO_CLOUD_TOKEN: TOKEN, ARO_CLOUD_MAX_MINUTES: '999' }).maxMs, 120 * 60_000, 'at most 2 hours');
  assert.match(cloudConfig({ ARO_BRIDGE_URL: 'http://x', ARO_CLOUD_TOKEN: TOKEN }), /https/);
  assert.match(cloudConfig({ ARO_BRIDGE_URL: 'https://x', ARO_CLOUD_TOKEN: 'nope' }), /token/);
});

function aro(calls) {
  const sent = [];
  const fetchImpl = async (_u, init) => {
    const body = JSON.parse(init.body);
    sent.push(body);
    if (body.action === 'poll') {
      const next = calls.shift();
      if (next === 401) return new Response(JSON.stringify({ error: 'This session has ended.' }), { status: 401 });
      return Response.json({ call: next ?? null });
    }
    return Response.json({ ok: true });
  };
  return { sent, fetchImpl };
}

test('cloud: switches off after the idle time, counting from the last call', async () => {
  let t = 0;
  const { sent, fetchImpl } = aro([null, { id: 'c1', server: 'fake', tool: 'make', args: { size: 1 } }, null, null, null, null]);
  const now = () => (t += 50_000);
  const logs = [];
  const why = await run({ url: 'https://aro.test/aro-bridge', token: TOKEN, servers: { fake: FAKE } }, { fetchImpl, log: (l) => logs.push(l), idleMs: 120_000, now });
  assert.match(why, /No work for 120 s/);
  assert.equal(sent.filter((b) => b.action === 'result').length, 1, 'the call ran');
  assert.ok(sent.filter((b) => b.action === 'poll').length >= 3, 'kept asking for work until idle');
});

test('cloud: stops when ARO ends the session, and at the time limit', async () => {
  const ended = aro([null, 401]);
  assert.equal(await run({ url: 'https://aro.test/aro-bridge', token: TOKEN, servers: {} }, { fetchImpl: ended.fetchImpl, log: () => {}, idleMs: 600_000, now: () => 0 }), 'ARO ended this session.');
  let t = 0;
  const long = aro(Array(50).fill({ id: 'x', server: 'nope', tool: 'n', args: {} }));
  const why = await run({ url: 'https://aro.test/aro-bridge', token: TOKEN, servers: {} }, { fetchImpl: long.fetchImpl, log: () => {}, idleMs: 60_000, maxMs: 300_000, now: () => (t += 40_000) });
  assert.match(why, /time limit/);
  // A paired computer (no limits) still reports a lost pairing as an error.
  await assert.rejects(run({ url: 'https://aro.test/aro-bridge', token: TOKEN, servers: {} }, { fetchImpl: aro([401]).fetchImpl, log: () => {} }), /ended/);
});
