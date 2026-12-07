// node --test tools/aro-bridge/test/*.test.mjs
import assert from 'node:assert/strict';
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig, run, saveConfig, serverFromArgs, StdioServer, trimResult } from '../aro-bridge.mjs';

const FAKE = { command: process.execPath, args: [fileURLToPath(new URL('./fake_mcp_server.mjs', import.meta.url))] };

test('add: presets, custom commands and helpful errors', () => {
  const b = serverFromArgs(['blender']);
  assert.deepEqual([b.server.command, b.server.args], ['uvx', ['blender-mcp']]);
  assert.ok(b.server.readOnly.includes('get_scene_info'));
  assert.ok(!b.server.readOnly.includes('execute_blender_code'));
  assert.deepEqual(serverFromArgs(['mine', '--', 'npx', '-y', 'x-mcp']).server, { command: 'npx', args: ['-y', 'x-mcp'] });
  assert.match(serverFromArgs(['files']), /Name the folder/);
  assert.match(serverFromArgs(['nope']), /no ready-made/);
  assert.match(serverFromArgs(['bad name!']), /short name/);
});

test("config is saved privately and read back", () => {
  const path = join(mkdtempSync(join(tmpdir(), 'arob-')), 'sub', 'config.json');
  saveConfig({ url: 'https://x', token: 'arob_t', id: '1', servers: { a: { command: 'c', args: [] } } }, path);
  assert.equal(loadConfig(path).token, 'arob_t');
  if (process.platform !== 'win32') {
    assert.equal(statSync(path).mode & 0o777, 0o600);
  }
  assert.deepEqual(loadConfig(join(tmpdir(), 'missing-aro.json')).servers, {});
});

test('a stdio MCP server: tools, read-only hints, calls, and a crash', async () => {
  const s = new StdioServer('fake', FAKE);
  const tools = await s.start();
  assert.deepEqual(tools.map((t) => [t.name, t.readOnly]), [['look', true], ['make', false], ['shot', false]]);
  assert.equal((await s.call('make', { size: 2 })).content[0].text, 'made a cube of size 2');
  await assert.rejects(s.call('crash', {}), /stopped/);
  assert.equal(s.proc, null);
  // The next call starts it again.
  assert.equal((await s.call('look', {})).content[0].text, 'a scene with 1 object');
  s.stop();
});

test('a missing command is reported plainly', async () => {
  const s = new StdioServer('x', { command: 'surely-not-a-command-aro', args: [] });
  await assert.rejects(s.start(), /was not found|stopped/);
});

test('results: long text is cut and oversized pictures left out', () => {
  const big = 'A'.repeat(3_000_001);
  const out = trimResult({ content: [{ type: 'text', text: 'x'.repeat(300_000) }, { type: 'image', data: big, mimeType: 'image/png' }, { type: 'image', data: 'abc', mimeType: 'image/png' }] });
  assert.equal(out.content[0].text.length, 200_000);
  assert.equal(out.content[1].text, '[a picture was left out: too large]');
  assert.equal(out.content[2].data, 'abc');
});

test('run: reports tools, takes a call, sends the result back', async () => {
  const sent = [];
  const queue = [{ id: '00000000-0000-0000-0000-000000000001', server: 'fake', tool: 'make', args: { size: 3 } }];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.equal(init.headers.authorization, 'Bearer arob_test');
    sent.push(body);
    if (body.action === 'poll') return new Response(JSON.stringify({ call: queue.shift() ?? null }));
    return new Response(JSON.stringify({ ok: true }));
  };
  const logs = [];
  await run({ url: 'https://aro.test/aro-bridge', token: 'arob_test', servers: { fake: FAKE } }, { fetchImpl, log: (l) => logs.push(l), once: true });
  assert.deepEqual(sent[0].tools.map((t) => t.name), ['look', 'make', 'shot']);
  assert.equal(sent[1].action, 'result');
  assert.equal(sent[1].ok, true);
  assert.equal(sent[1].result.content[0].text, 'made a cube of size 3');
  assert.ok(logs.some((l) => l.includes('→ fake.make')));
});

test('run: a call for a tool that is not here fails cleanly', async () => {
  const sent = [];
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    sent.push(body);
    if (body.action === 'poll') return new Response(JSON.stringify({ call: { id: '00000000-0000-0000-0000-000000000002', server: 'other', tool: 'rm', args: {} } }));
    return new Response('{}');
  };
  await run({ url: 'https://aro.test/aro-bridge', token: 'arob_test', servers: {} }, { fetchImpl, log: () => {}, once: true });
  assert.equal(sent[1].ok, false);
  assert.match(sent[1].result.error, /not available on this computer/);
});

test('run: needs pairing first', async () => {
  await assert.rejects(run({ url: 'x', token: '', servers: {} }, { log: () => {} }), /Pair this computer first/);
});
