// node --test tools/aro-bridge/test/*.test.mjs
// `add desktop`: the bridge's own desktop tools, which call NVIDIA's NOCA computer controller. The answers replayed here
// were recorded from the real controller (supabase/functions/tests/fixtures/noca_computer_ccf20b8.json).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DesktopServer, describeServer, desktopAction, desktopFromArgs, outcomeOf, run } from '../aro-bridge.mjs';

const FIXTURE = JSON.parse(readFileSync(new URL('../../../supabase/functions/tests/fixtures/noca_computer_ccf20b8.json', import.meta.url), 'utf8'));
const dir = mkdtempSync(join(tmpdir(), 'arob-desk-'));
const tokenFile = join(dir, 'service-auth-token');
writeFileSync(tokenFile, 'secret-token-value\n');
const SPEC = { builtin: 'desktop', computer: 'https://localhost:8000', tokenFile };

/** Replays the recorded controller answers in order, keeping what was asked. */
function replay(log = FIXTURE.log) {
  const asked = [];
  let i = 0;
  const impl = async (base, method, path, body) => {
    asked.push({ base, method, path, body });
    const rec = log[i++];
    assert.ok(rec, `no recorded answer for ${method} ${path}`);
    assert.equal(`${method} ${path.split('?')[0]}`, `${rec.method} ${rec.path.split('?')[0]}`);
    return { status: rec.status, json: rec.json };
  };
  return { impl, asked };
}

const text = (r) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const viewOf = (r) => text(r).match(/^View: (\S+)$/m)[1];

test('add desktop: https only, a token file, the terminal only when asked; the token never shown', () => {
  const d = desktopFromArgs(['--token-file', tokenFile]);
  assert.equal(d.name, 'desktop');
  assert.deepEqual(d.server, { builtin: 'desktop', computer: 'https://localhost:8000', tokenFile });
  const t = desktopFromArgs(['--token-file', tokenFile, '--terminal']);
  assert.equal(t.server.terminal, 'https://localhost:8002');
  assert.equal(desktopFromArgs(['--token-file', tokenFile, '--terminal', 'https://pc.lan:9002']).server.terminal, 'https://pc.lan:9002');
  assert.match(desktopFromArgs(['--token-file', tokenFile, '--computer', 'http://localhost:8000']), /must be an https/);
  assert.match(desktopFromArgs([]), /Give the NOCA token file/);
  assert.match(desktopFromArgs(['--token-file', join(dir, 'missing')]), /There is no token file/);
  assert.match(desktopFromArgs(['--token-file', tokenFile, '--ca', join(dir, 'missing.pem')]), /no certificate file/);
  const line = describeServer(t.server);
  assert.match(line, /NOCA computer controller at https:\/\/localhost:8000, terminal at https:\/\/localhost:8002/);
  assert.ok(!line.includes('secret-token-value'));
});

test('the recorded session: windows, a picture, click, type, Save — with the same words ARO read', async () => {
  const { impl, asked } = replay();
  const d = new DesktopServer('desktop', SPEC, { requestImpl: impl });
  const tools = await d.start();
  assert.deepEqual(tools.map((t) => `${t.name}${t.readOnly ? ' (read)' : ''}`),
    ['desktop_windows (read)', 'desktop_screenshot (read)', 'desktop_click', 'desktop_type', 'desktop_key', 'desktop_scroll']);
  const want = FIXTURE.results;
  const w = await d.call('desktop_windows', {});
  assert.equal(text(w), want[0].text);
  const notes = text(w).match(/"ARO Test Notes" (?:\(focused\) )?window (\S+)/)[1];
  let r = await d.call('desktop_screenshot', { window: notes });
  assert.equal(text(r), want[1].text);
  assert.ok(r.content.some((c) => c.type === 'image' && c.mimeType === 'image/png' && c.data.length > 1000));
  r = await d.call('desktop_click', { view: viewOf(r), x: 200, y: 69 }, { callId: 'call-1' });
  assert.equal(text(r), want[2].text);
  r = await d.call('desktop_type', { view: viewOf(r), text: 'Buy milk' }, { callId: 'call-2' });
  assert.equal(text(r), want[3].text);
  r = await d.call('desktop_click', { view: viewOf(r), x: 72, y: 120 }, { callId: 'call-3' });
  assert.equal(text(r), want[4].text);
  assert.match(text(r), /^Outcome: sent$/m);
  // What went to the controller: the view of the latest picture, one action, a key from ARO's call id.
  const actions = asked.filter((a) => a.path === '/actions').map((a) => a.body);
  assert.deepEqual(actions.map((b) => b.idempotency_key), ['aro-call-1', 'aro-call-2', 'aro-call-3']);
  assert.deepEqual(actions[0].actions, [{ action: 'click', target: { point: { space: 'capture_px', x: 200, y: 69 } }, button: 'left', count: 1 }]);
  assert.deepEqual(actions[1].actions, [{ action: 'type_text', target: { focused: true }, text: 'Buy milk' }]);
  assert.equal(actions[1].state_id, viewOf({ content: [{ type: 'text', text: want[2].text }] }), 'typing uses the picture the click returned');
});

test('refused here: unknown windows and views, password managers, the terminal when not added', async () => {
  const roots = [
    { root_id: 'root_pm', app_name: 'Bitwarden', title: 'Vault', capabilities: ['visual_observe', 'visual_action'] },
    { root_id: 'root_ok', app_name: 'gedit', title: 'notes.txt', capabilities: ['visual_observe', 'visual_action'], focused: true },
    { root_id: 'root_sem', app_name: 'x', title: 'semantic only', capabilities: ['semantic_observe'] },
  ];
  const impl = async (_b, method, path) => {
    if (path === '/health/live') return { status: 200, json: { ok: true, data: {} } };
    if (path.startsWith('/accessibility/windows')) return { status: 200, json: { ok: true, data: { roots } } };
    throw new Error(`unexpected ${method} ${path}`);
  };
  const d = new DesktopServer('desktop', SPEC, { requestImpl: impl });
  await d.start();
  const w = text(await d.call('desktop_windows', {}));
  assert.match(w, /a password manager: hidden from ARO/);
  assert.ok(!w.includes('Bitwarden') && !w.includes('root_pm') && !w.includes('semantic only'));
  assert.match(w, /gedit — "notes.txt" \(focused\) window root_ok/);
  await assert.rejects(d.call('desktop_screenshot', { window: 'root_pm' }), /never looks at password managers/);
  await assert.rejects(d.call('desktop_screenshot', { window: 'root_nope' }), /Unknown window id/);
  await assert.rejects(d.call('desktop_click', { view: 'state_made_up', x: 1, y: 1 }), /Unknown view/);
  await assert.rejects(d.call('terminal_run', { command: 'ls' }), /terminal isn't added/);
});

test('a big picture comes as a file from the controller; an expired view is explained', async () => {
  const impl = async (_b, method, path, _body, opts) => {
    if (path === '/health/live') return { status: 200, json: { ok: true, data: {} } };
    if (path.startsWith('/accessibility/windows')) return { status: 200, json: { ok: true, data: { roots: [{ root_id: 'root_a', app_name: 'Paint', title: 'big', capabilities: ['visual_observe'] }] } } };
    if (path.startsWith('/screenshot/')) {
      return { status: 200, json: { ok: true, data: { state: { header: { state_id: 'state_1' }, geometry: { image_width_px: 3000, image_height_px: 2000 },
        image: { disposition: 'artifact', artifact_id: 'art_9', media_type: 'image/png' } } } } };
    }
    if (path === '/artifacts/art_9') { assert.equal(opts?.binary, true); return { status: 200, body: Buffer.from('PNGDATA') }; }
    if (path === '/actions') return { status: 409, json: { ok: false, error: { code: 'state_expired', message: 'expired' } } };
    throw new Error(`unexpected ${method} ${path}`);
  };
  const d = new DesktopServer('desktop', SPEC, { requestImpl: impl });
  await d.start();
  await d.call('desktop_windows', {});
  const r = await d.call('desktop_screenshot', { window: 'root_a' });
  assert.equal(r.content[1].data, Buffer.from('PNGDATA').toString('base64'));
  assert.match(text(r), /The picture is 3000×2000 pixels/);
  await assert.rejects(d.call('desktop_click', { view: 'state_1', x: 5, y: 5 }), /This view has expired or the window changed. Take a new screenshot./);
});

test('outcomes in words: sent, unknown (never repeat), refused, failed', () => {
  assert.equal(outcomeOf({ execution: { status: 'dispatched' }, dispatched: true }).word, 'sent');
  assert.equal(outcomeOf({ execution: { status: 'unknown' } }).word, 'unknown');
  assert.equal(outcomeOf({ dispatched: false, execution: { status: 'failed', native_call_started: true } }).word, 'unknown',
    'a native call that started may have arrived');
  assert.match(outcomeOf({ execution: { status: 'refused' }, error: { message: 'occluded' } }).text, /refused it before sending anything \(occluded\)/);
  assert.equal(outcomeOf({ execution: { status: 'not_dispatched' } }).word, 'failed');
});

test('keys and points become controller actions; bad ones are refused', () => {
  assert.deepEqual(desktopAction('desktop_key', { keys: 'Enter' }), { action: 'key_press', target: { focused: true }, key: 'enter' });
  assert.deepEqual(desktopAction('desktop_key', { keys: 'ctrl+s' }), { action: 'hotkey', target: { focused: true }, keys: ['ctrl', 's'] });
  assert.throws(() => desktopAction('desktop_key', { keys: 'ctrl+$(rm)' }), /Give keys like/);
  assert.throws(() => desktopAction('desktop_click', { x: -1, y: 2 }), /x and y/);
  assert.deepEqual(desktopAction('desktop_scroll', { x: 1, y: 2, direction: 'up', amount: 99 }),
    { action: 'scroll', target: { point: { space: 'capture_px', x: 1, y: 2 } }, direction: 'up', amount: 20 });
  assert.equal(desktopAction('desktop_launch', {}), null);
});

test('run: an added desktop answers ARO\'s calls in this program, keyed by the call id', async () => {
  const sent = [];
  const callId = '00000000-0000-0000-0000-0000000000d1';
  const fetchImpl = async (_url, init) => {
    const body = JSON.parse(init.body);
    sent.push(body);
    if (body.action === 'poll') return new Response(JSON.stringify({ call: { id: callId, server: 'desktop', tool: 'desktop_windows', args: {} } }));
    return new Response('{}');
  };
  const { impl, asked } = replay(FIXTURE.log.slice(0, 2));
  await run({ url: 'https://aro.test/aro-bridge', token: 'arob_test', servers: { desktop: SPEC } }, { fetchImpl, log: () => {}, once: true, desktopRequestImpl: impl });
  assert.deepEqual(sent[0].tools.map((t) => t.name).slice(0, 2), ['desktop_windows', 'desktop_screenshot']);
  assert.equal(sent[1].ok, true);
  assert.match(sent[1].result.content[0].text, /ARO Test Notes/);
  assert.deepEqual(asked.map((a) => a.path.split('?')[0]), ['/health/live', '/accessibility/windows']);
  assert.ok(!JSON.stringify(sent).includes('secret-token-value'), 'the controller token never goes to ARO');
});
