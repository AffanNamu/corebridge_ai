// node --test tools/aro-bridge/test/*.test.mjs
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { browserProfileFolder, checkInput, forgetSignIns, insideFolder, main, loadConfig, POSITION_TOOLS, profileInUse, serverFromArgs, StdioServer, uploadsFolder, withTakeover } from '../aro-bridge.mjs';

const FAKE = { command: process.execPath, args: [fileURLToPath(new URL('./fake_mcp_server.mjs', import.meta.url))] };

test('add browser: pinned Playwright MCP, a fresh profile, its own folder, code-running tools hidden', () => {
  const b = serverFromArgs(['browser']);
  assert.equal(b.server.command, 'npx');
  assert.deepEqual(b.server.args.slice(0, 4), ['-y', '@playwright/mcp@0.0.86', '--isolated', '--caps=vision']);
  assert.equal(b.server.takeover, true);
  assert.ok(!b.server.args.includes('--headless'), 'the window is shown, so the user can watch and take over');
  assert.equal(b.server.cwd, uploadsFolder());
  assert.deepEqual(b.server.args.slice(-2), ['--output-dir', join(uploadsFolder(), '.aro-output')]);
  assert.deepEqual(b.server.hidden, ['browser_evaluate', 'browser_run_code_unsafe', ...POSITION_TOOLS]);
  assert.ok(b.server.readOnly.includes('browser_snapshot') && !b.server.readOnly.includes('browser_click'));
  assert.match(b.help, /Uploads folder: .*ARO Browser Files/);
});

test('add browser --keep-sign-ins: its own profile on this computer instead of a fresh one', () => {
  const b = serverFromArgs(['browser'], { keepSignIns: true });
  assert.ok(!b.server.args.includes('--isolated'));
  const at = b.server.args.indexOf('--user-data-dir');
  assert.equal(b.server.args[at + 1], browserProfileFolder());
  assert.equal(b.server.keepSignIns, true);
  assert.deepEqual(b.server.hidden, ['browser_evaluate', 'browser_run_code_unsafe', ...POSITION_TOOLS], 'page code stays off');
  assert.match(b.help, /on this computer only: ARO never receives them/);
  assert.match(b.help, /forget-sign-ins/);
  assert.match(serverFromArgs(['blender'], { keepSignIns: true }), /only for the browser/);
  assert.equal(serverFromArgs(['browser']).server.keepSignIns, undefined);
});

test('add --keep-sign-ins through main makes a private profile folder; forget-sign-ins deletes it, not while open', async () => {
  const home = mkdtempSync(join(tmpdir(), 'arob-keep-'));
  const before = process.env.ARO_BRIDGE_HOME;
  process.env.ARO_BRIDGE_HOME = home;
  try {
    const lines = [];
    await main(['add', 'browser', '--keep-sign-ins'], { log: (l) => lines.push(l) });
    const profile = browserProfileFolder();
    assert.equal(profile, join(home, 'browser-profile'));
    assert.ok(existsSync(profile));
    if (process.platform !== 'win32') assert.equal(statSync(profile).mode & 0o777, 0o700);
    assert.equal(loadConfig(join(home, 'config.json')).servers.browser.keepSignIns, true);
    assert.ok(lines.some((l) => /Sign-ins are kept in/.test(l)));

    writeFileSync(join(profile, 'Cookies'), 'x');
    if (process.platform !== 'win32') {
      symlinkSync('somehost-123', join(profile, 'SingletonLock')); // Chrome's lock: a link to nowhere
      assert.ok(profileInUse(profile));
      assert.throws(() => forgetSignIns(profile), /still open/);
      assert.ok(existsSync(join(profile, 'Cookies')));
    }
    const out = [];
    if (process.platform !== 'win32') {
      const { rmSync } = await import('node:fs');
      rmSync(join(profile, 'SingletonLock'));
    }
    await main(['forget-sign-ins'], { log: (l) => out.push(l) });
    assert.match(out[0], /Deleted the browser's kept sign-ins/);
    assert.ok(!existsSync(profile));
    assert.match(forgetSignIns(profile), /no kept sign-ins/);
  } finally {
    if (before === undefined) delete process.env.ARO_BRIDGE_HOME;
    else process.env.ARO_BRIDGE_HOME = before;
  }
});

test('insideFolder: only files really inside the folder', () => {
  const root = mkdtempSync(join(tmpdir(), 'arob-up-'));
  const folder = join(root, 'files');
  mkdirSync(join(folder, 'sub'), { recursive: true });
  writeFileSync(join(folder, 'cv.pdf'), 'x');
  writeFileSync(join(folder, 'sub', 'plan.txt'), 'x');
  writeFileSync(join(root, 'secret.txt'), 'x');
  assert.ok(insideFolder(folder, 'cv.pdf'));
  assert.ok(insideFolder(folder, join(folder, 'sub', 'plan.txt')));
  assert.ok(!insideFolder(folder, '../secret.txt'));
  assert.ok(!insideFolder(folder, join(root, 'secret.txt')));
  assert.ok(!insideFolder(folder, 'missing.pdf'));
  assert.ok(!insideFolder(folder, '.'), 'the folder itself is not a file');
  if (process.platform !== 'win32') {
    symlinkSync(join(root, 'secret.txt'), join(folder, 'link.txt'));
    assert.ok(!insideFolder(folder, 'link.txt'), 'a link pointing outside is refused');
  }
});

test('hidden tools are never offered or run; paths outside the folder are refused before the server sees them', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'arob-cwd-'));
  writeFileSync(join(folder, 'ok.txt'), 'x');
  const s = new StdioServer('browser', { ...FAKE, cwd: folder, hidden: ['make'] });
  const tools = await s.start();
  try {
    assert.deepEqual(tools.map((t) => t.name).sort(), ['look', 'shot']);
    await assert.rejects(s.call('make', { size: 1 }), /turned off on this computer/);
    await assert.rejects(s.call('look', { paths: ['/etc/hosts'] }), /can only use files in/);
    const ok = await s.call('look', { paths: ['ok.txt'] });
    assert.equal(ok.content[0].text, 'a scene with 1 object');
  } finally {
    s.stop();
  }
});

test('aro_fetch_file: saves a Library file from ARO only, inside the uploads folder, at most 25 MB', async () => {
  const { fetchIntoFolder, FETCH_MAX_BYTES } = await import('../aro-bridge.mjs');
  const { readFileSync } = await import('node:fs');
  const folder = mkdtempSync(join(tmpdir(), 'arob-fetch-'));
  const origin = 'https://p.supabase.co';
  const seen = [];
  const ok = (body, headers = {}) => async (url, init) => {
    seen.push({ url, redirect: init.redirect });
    return new Response(body, { status: 200, headers });
  };
  const path = await fetchIntoFolder(folder, { url: `${origin}/storage/v1/object/sign/assets/u/cv.pdf?token=t`, name: 'My CV.pdf' }, origin, ok('PDF!'));
  assert.equal(path, join(folder, '.aro-library', 'My CV.pdf'));
  assert.equal(readFileSync(path, 'utf8'), 'PDF!');
  assert.ok(insideFolder(folder, path), 'the browser may upload it');
  assert.equal(seen[0].redirect, 'error', 'a redirect elsewhere is refused');
  if (process.platform !== 'win32') assert.equal(statSync(path).mode & 0o777, 0o600);

  await assert.rejects(fetchIntoFolder(folder, { url: 'https://evil.example/x', name: 'a.pdf' }, origin, ok('x')), /only come from ARO/);
  await assert.rejects(fetchIntoFolder(folder, { url: `${origin}/x`, name: '../a.pdf' }, origin, ok('x')), /can't be saved/);
  await assert.rejects(fetchIntoFolder(folder, { url: 'not a url', name: 'a.pdf' }, origin, ok('x')), /not a download link/);
  await assert.rejects(fetchIntoFolder(folder, { url: `${origin}/x`, name: 'a.pdf' }, origin, ok('x', { 'content-length': String(FETCH_MAX_BYTES + 1) })), /larger than 25 MB/);
  const big = new Uint8Array(FETCH_MAX_BYTES + 1);
  await assert.rejects(fetchIntoFolder(folder, { url: `${origin}/x`, name: 'big.bin' }, origin, ok(big)), /larger than 25 MB/);
  assert.ok(!existsSync(join(folder, '.aro-library', 'big.bin')), 'nothing is written when it is too large');
  await assert.rejects(fetchIntoFolder(folder, { url: `${origin}/x`, name: 'a.pdf' }, origin, async () => new Response('no', { status: 403 })), /answered 403/);
});

test('aro_fetch_file is offered only on a server with an uploads folder and a known ARO address', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'arob-fetch2-'));
  const origin = 'https://p.supabase.co';
  const withFolder = new StdioServer('browser', { ...FAKE, cwd: folder }, { fileOrigin: origin, fetchImpl: async () => new Response('hi') });
  try {
    const tools = await withFolder.start();
    const fetchTool = tools.find((t) => t.name === 'aro_fetch_file');
    assert.ok(fetchTool && !fetchTool.readOnly);
    const out = await withFolder.call('aro_fetch_file', { url: `${origin}/f`, name: 'note.txt' });
    assert.match(out.content[0].text, /^Saved: .*\.aro-library[\\/]note\.txt$/);
  } finally {
    withFolder.stop();
  }
  const plain = new StdioServer('other', FAKE, { fileOrigin: origin });
  try {
    assert.ok(!(await plain.start()).some((t) => t.name === 'aro_fetch_file'));
    await assert.rejects(plain.call('aro_fetch_file', { url: `${origin}/f`, name: 'n.txt' }), /can't take files/);
  } finally {
    plain.stop();
  }
});

const PW = { command: process.execPath, args: [fileURLToPath(new URL('./fake_playwright.mjs', import.meta.url))] };

test('take-over: a browser set up by an older bridge gets it; other servers do not', () => {
  const old = withTakeover({ command: 'npx', args: ['-y', '@playwright/mcp@0.0.86', '--isolated'], hidden: ['browser_evaluate', 'browser_run_code_unsafe'] });
  assert.equal(old.takeover, true);
  assert.ok(old.args.includes('--caps=vision'));
  for (const t of POSITION_TOOLS) assert.ok(old.hidden.includes(t), t);
  assert.deepEqual(withTakeover({ command: 'uvx', args: ['blender-mcp'] }), { command: 'uvx', args: ['blender-mcp'] });
  // An explicit --caps choice is left alone.
  assert.deepEqual(withTakeover({ command: 'npx', args: ['@playwright/mcp@0.0.86', '--caps=pdf'] }).args, ['@playwright/mcp@0.0.86', '--caps=pdf']);
});

test('take-over input is checked: places, keys, text length, kinds', () => {
  assert.deepEqual(checkInput([{ type: 'tap', x: 10.4, y: 20 }, { type: 'scroll', dy: -300 }]), [{ type: 'tap', x: 10, y: 20 }, { type: 'scroll', dx: 0, dy: -300 }]);
  assert.throws(() => checkInput([{ type: 'tap', x: -1, y: 0 }]), /place on the page/);
  assert.throws(() => checkInput([{ type: 'key', key: 'F12' }]), /isn't available/);
  assert.throws(() => checkInput([{ type: 'text', text: 'x'.repeat(501) }]), /can't be typed/);
  assert.throws(() => checkInput([{ type: 'text', text: 'a\u0007' }]), /can't be typed/);
  assert.throws(() => checkInput([{ type: 'eval', code: '1' }]), /Use tap, text, key, scroll or back/);
  assert.throws(() => checkInput(Array(21).fill({ type: 'back' })), /at most 20/);
});

test('aro_user_input: the user\'s taps and typing reach the page, then a picture; position tools stay hidden from ARO', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'arob-take-'));
  const out = join(folder, '.aro-output');
  mkdirSync(out);
  const log = join(folder, 'calls.log');
  process.env.FAKE_PW_LOG = log;
  const s = new StdioServer('browser', { ...PW, cwd: folder, takeover: true, args: [...PW.args, '--output-dir', out] });
  try {
    const tools = (await s.start()).map((t) => t.name);
    assert.ok(tools.includes('aro_user_input'));
    assert.ok(!tools.some((t) => t.startsWith('browser_mouse')), 'ARO is never offered clicks by position');
    assert.ok(!tools.includes('browser_evaluate'));
    await assert.rejects(s.call('browser_mouse_click_xy', { x: 1, y: 1 }), /turned off on this computer/);

    writeFileSync(join(out, 'keep-me.txt'), 'x');
    const r = await s.call('aro_user_input', { actions: [{ type: 'tap', x: 120, y: 80 }, { type: 'text', text: '4242 4242' }, { type: 'key', key: 'Tab' },
      { type: 'scroll', dy: 400 }, { type: 'back' }] });
    // Playwright writes a page note while the input runs; it may hold what was typed.
    assert.equal(r.content[0].type, 'text');
    assert.match(r.content[0].text, /### Done[\s\S]*Page URL: https:\/\/shop\.example\/checkout/);
    assert.deepEqual(r.content[1], { type: 'image', data: '/9j/4AAQ', mimeType: 'image/jpeg' });
    const calls = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(calls.map((c) => c.name), ['browser_mouse_click_xy', 'browser_type', 'browser_press_key', 'browser_mouse_wheel', 'browser_navigate_back', 'browser_take_screenshot']);
    assert.deepEqual(calls[1].args, { target: ':focus', text: '4242 4242', slowly: true });
    assert.deepEqual(readdirSync(out), ['keep-me.txt'], 'only page notes are removed');

    // A failed step stops the rest and says why, still with a picture.
    writeFileSync(log, '');
    const bad = await s.call('aro_user_input', { actions: [{ type: 'tap', x: 9999, y: 1 }, { type: 'text', text: 'never' }] });
    assert.equal(bad.isError, true);
    assert.match(bad.content[0].text, /The page closed/);
    assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l).name), ['browser_mouse_click_xy', 'browser_take_screenshot']);
    await assert.rejects(s.call('aro_user_input', { actions: [{ type: 'key', key: 'F5' }] }), /isn't available/);
  } finally {
    s.stop();
    delete process.env.FAKE_PW_LOG;
  }
});

test('aro_user_input is only on a browser with take-over', async () => {
  const s = new StdioServer('blender', { ...FAKE });
  try {
    assert.ok(!(await s.start()).some((t) => t.name === 'aro_user_input'));
    await assert.rejects(s.call('aro_user_input', { actions: [] }), /can't be used by taking control/);
  } finally {
    s.stop();
  }
});
