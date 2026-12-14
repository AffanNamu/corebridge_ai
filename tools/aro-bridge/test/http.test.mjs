// node --test tools/aro-bridge/test/*.test.mjs
// Local HTTP services (add-http) for custom connectors: the address and key stay on this computer, and ARO's requests
// can't leave the address the user gave.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { HTTP_TOOL, httpCall, httpServiceFromArgs, main, run } from '../aro-bridge.mjs';

test('add-http: address, key header, prefix and helpful errors', () => {
  const ok = httpServiceFromArgs(['homeassistant', 'http://homeassistant.local:8123/', '--key-header', 'Authorization', '--key-prefix', 'Bearer']);
  assert.deepEqual(ok, { name: 'homeassistant', service: { url: 'http://homeassistant.local:8123', keyHeader: 'Authorization', keyPrefix: 'Bearer ' }, needsKey: true });
  assert.deepEqual(httpServiceFromArgs(['prom', 'http://10.0.0.5:9090']), { name: 'prom', service: { url: 'http://10.0.0.5:9090' }, needsKey: false });
  assert.equal(httpServiceFromArgs(['n8n', 'http://x:5678', '--key-header', 'X-N8N-API-KEY', '--key-env', 'N8N_KEY']).needsKey, false);
  assert.match(httpServiceFromArgs(['Bad Name', 'http://x']), /short name/);
  assert.match(httpServiceFromArgs(['a', 'ftp://x']), /http:\/\/ or https:\/\//);
  assert.match(httpServiceFromArgs(['a', 'http://u:p@x']), /user name and password/);
  assert.match(httpServiceFromArgs(['a', 'http://x/?q=1']), /without \? or #/);
  assert.match(httpServiceFromArgs(['a', 'http://x', '--key-prefix', 'Bearer']), /--key-header/);
  assert.match(httpServiceFromArgs(['a', 'http://x', '--wat']), /Unknown option/);
});

test('a call: the key is added here, ARO\'s headers are limited, the key is hidden in the answer', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), init });
    return new Response(JSON.stringify({ state: 'on', echo: 'secret-123' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const service = { url: 'http://ha.local:8123', keyHeader: 'Authorization', keyPrefix: 'Bearer ', key: 'secret-123' };
  const out = await httpCall('ha', service, {
    method: 'POST', path: '/api/services/light/turn_on?x=1', body: '{"entity_id":"light.kitchen"}',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer from-aro', Host: 'evil' },
  }, fetchImpl);
  assert.equal(seen[0].url, 'http://ha.local:8123/api/services/light/turn_on?x=1');
  assert.equal(seen[0].init.headers.Authorization, 'Bearer secret-123', 'the key from this computer, not from ARO');
  assert.equal(seen[0].init.headers.Host, undefined);
  assert.equal(seen[0].init.redirect, 'manual');
  assert.equal(out.status, 200);
  assert.ok(!out.text.includes('secret-123'), 'the key is hidden in the answer');
  assert.match(out.text, /\[hidden\]/);
});

test('a call can\'t leave the address: other hosts, climbing out of the base path, odd methods', async () => {
  const fetchImpl = async () => new Response('x');
  const service = { url: 'http://nas.local:8000/paperless' };
  await assert.rejects(httpCall('p', service, { method: 'GET', path: '//evil.example/x' }, fetchImpl), /isn't usable/);
  await assert.rejects(httpCall('p', service, { method: 'GET', path: '/../admin' }, fetchImpl), /would leave/);
  await assert.rejects(httpCall('p', service, { method: 'GET', path: 'api' }, fetchImpl), /isn't usable/);
  await assert.rejects(httpCall('p', service, { method: 'TRACE', path: '/api' }, fetchImpl), /not a method/);
  await assert.rejects(httpCall('p', service, { method: 'GET', path: '/api', body: 'x' }, fetchImpl), /has no body/);
  const ok = await httpCall('p', service, { method: 'GET', path: '/api/documents/' }, async (url) => new Response(String(url)));
  assert.equal(ok.text, 'http://nas.local:8000/paperless/api/documents/');
});

test('redirects are not followed; a key from a variable that isn\'t set is reported', async () => {
  const out = await httpCall('g', { url: 'http://g.local' }, { method: 'GET', path: '/x' },
    async () => new Response(null, { status: 302, headers: { location: 'http://elsewhere/' } }));
  assert.equal(out.status, 302);
  assert.match(out.text, /doesn't follow/);
  await assert.rejects(httpCall('g', { url: 'http://g.local', keyHeader: 'X-Key', keyEnv: 'ARO_TEST_UNSET_VAR' }, { method: 'GET', path: '/x' }, async () => new Response('')),
    /Set ARO_TEST_UNSET_VAR/);
});

test('run: reports local services by name only, and answers their calls', async () => {
  const sent = [];
  const queue = [{ id: '00000000-0000-0000-0000-000000000003', server: 'prom', tool: HTTP_TOOL, args: { method: 'GET', path: '/api/v1/query?query=up' } }];
  const fetchImpl = async (url, init) => {
    if (String(url).startsWith('http://prom.local')) return new Response('{"status":"success"}', { headers: { 'content-type': 'application/json' } });
    const body = JSON.parse(init.body);
    sent.push(body);
    if (body.action === 'poll') return new Response(JSON.stringify({ call: queue.shift() ?? null }));
    return new Response('{}');
  };
  await run({ url: 'https://aro.test/aro-bridge', token: 'arob_test', servers: {}, http: { prom: { url: 'http://prom.local:9090' } } }, { fetchImpl, log: () => {}, once: true });
  assert.deepEqual(sent[0].tools, [{ server: 'prom', name: HTTP_TOOL, http: true, description: '', inputSchema: { type: 'object', properties: {} }, readOnly: false }]);
  assert.ok(!JSON.stringify(sent[0]).includes('prom.local'), 'the address is not sent to ARO');
  assert.equal(sent[1].ok, true);
  assert.deepEqual(sent[1].result, { status: 200, contentType: 'application/json', text: '{"status":"success"}' });
});

test('add-http saves the service and its key privately; list shows no key', async () => {
  const home = mkdtempSync(join(tmpdir(), 'arob-http-'));
  process.env.ARO_BRIDGE_HOME = home;
  try {
    const logs = [];
    await main(['add-http', 'gitea', 'http://localhost:3000', '--key-header', 'Authorization', '--key-prefix', 'token'], {
      log: (l) => logs.push(l), readKey: async () => 'gitea-key-1\n',
    });
    const saved = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    assert.deepEqual(saved.http.gitea, { url: 'http://localhost:3000', keyHeader: 'Authorization', keyPrefix: 'token ', key: 'gitea-key-1' });
    const listed = [];
    await main(['list'], { log: (l) => listed.push(l) });
    assert.ok(listed.some((l) => l.includes('gitea: http://localhost:3000')));
    assert.ok(!listed.join('\n').includes('gitea-key-1'));
    await main(['remove', 'gitea'], { log: () => {} });
    assert.deepEqual(JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')).http, {});
  } finally {
    delete process.env.ARO_BRIDGE_HOME;
  }
});
