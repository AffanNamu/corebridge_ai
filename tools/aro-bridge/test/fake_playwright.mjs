// A stand-in for Playwright MCP in tests: the browser tools take-over uses. Each call is written to the file named by
// FAKE_PW_LOG, so a test can see what reached the "browser" (and that nothing else did).
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';

const rl = createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
const tool = (name) => ({ name, description: name, inputSchema: { type: 'object', properties: {} } });
const outAt = process.argv.indexOf('--output-dir');
const outDir = outAt >= 0 ? process.argv[outAt + 1] : null;
const page = '### Page\n- Page URL: https://shop.example/checkout\n- Page Title: Checkout';
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'pw', version: '0' } } });
  } else if (msg.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { tools: ['browser_navigate', 'browser_snapshot', 'browser_type', 'browser_press_key', 'browser_navigate_back',
      'browser_take_screenshot', 'browser_evaluate', 'browser_mouse_click_xy', 'browser_mouse_wheel', 'browser_mouse_move_xy'].map(tool) } });
  } else if (msg.method === 'tools/call') {
    const { name, arguments: args } = msg.params;
    if (process.env.FAKE_PW_LOG) appendFileSync(process.env.FAKE_PW_LOG, `${JSON.stringify({ name, args })}\n`);
    // Like Playwright MCP, a page note is saved after typing (with what was typed in it).
    if (name === 'browser_type' && outDir) writeFileSync(join(outDir, 'page-2026-01-01T00-00-00-000Z.yml'), `- textbox: ${args.text}`);
    if (name === 'browser_take_screenshot') {
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: '### Result\n- [Screenshot](page-1.jpeg)' }, { type: 'image', data: '/9j/4AAQ', mimeType: 'image/jpeg' }] } });
    } else if (name === 'browser_mouse_click_xy' && args.x === 9999) {
      send({ jsonrpc: '2.0', id: msg.id, result: { isError: true, content: [{ type: 'text', text: '### Error\nThe page closed.' }] } });
    } else {
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: `### Ran Playwright code\n// ${name}\n${page}` }] } });
    }
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'no' } });
  }
});
