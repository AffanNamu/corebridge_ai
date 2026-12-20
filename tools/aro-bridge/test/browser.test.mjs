// node --test tools/aro-bridge/test/*.test.mjs
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { insideFolder, serverFromArgs, StdioServer, uploadsFolder } from '../aro-bridge.mjs';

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
