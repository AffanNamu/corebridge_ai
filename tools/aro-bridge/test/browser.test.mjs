// node --test tools/aro-bridge/test/*.test.mjs
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { browserProfileFolder, forgetSignIns, insideFolder, main, loadConfig, profileInUse, serverFromArgs, StdioServer, uploadsFolder } from '../aro-bridge.mjs';

const FAKE = { command: process.execPath, args: [fileURLToPath(new URL('./fake_mcp_server.mjs', import.meta.url))] };

test('add browser: pinned Playwright MCP, a fresh profile, its own folder, code-running tools hidden', () => {
  const b = serverFromArgs(['browser']);
  assert.equal(b.server.command, 'npx');
  assert.deepEqual(b.server.args.slice(0, 3), ['-y', '@playwright/mcp@0.0.86', '--isolated']);
  assert.ok(!b.server.args.includes('--headless'), 'the window is shown, so the user can watch and take over');
  assert.equal(b.server.cwd, uploadsFolder());
  assert.deepEqual(b.server.args.slice(-2), ['--output-dir', join(uploadsFolder(), '.aro-output')]);
  assert.deepEqual(b.server.hidden, ['browser_evaluate', 'browser_run_code_unsafe']);
  assert.ok(b.server.readOnly.includes('browser_snapshot') && !b.server.readOnly.includes('browser_click'));
  assert.match(b.help, /Uploads folder: .*ARO Browser Files/);
});

test('add browser --keep-sign-ins: its own profile on this computer instead of a fresh one', () => {
  const b = serverFromArgs(['browser'], { keepSignIns: true });
  assert.ok(!b.server.args.includes('--isolated'));
  const at = b.server.args.indexOf('--user-data-dir');
  assert.equal(b.server.args[at + 1], browserProfileFolder());
  assert.equal(b.server.keepSignIns, true);
  assert.deepEqual(b.server.hidden, ['browser_evaluate', 'browser_run_code_unsafe'], 'page code stays off');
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
