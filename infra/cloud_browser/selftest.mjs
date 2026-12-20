// Self-test for the ARO Cloud Browser image, run offline in CI before the image is pushed: the bridge starts the
// headless browser exactly as `aro-bridge cloud` does, opens a local page, reads it, fills a field and takes the
// page picture the live view shows. Usage: node selftest.mjs [path to aro-bridge.mjs] [path to Playwright MCP cli.js]
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const bridgePath = process.argv[2] ?? '/opt/aro-bridge/aro-bridge.mjs';
const mcp = process.argv[3] ?? '/opt/pwmcp/node_modules/@playwright/mcp/cli.js';
const { cloudConfig, StdioServer } = await import(pathToFileURL(bridgePath).href);

const page = '<!doctype html><title>ARO self-test</title><h1>Cloud browser</h1><label>Name <input name="n"></label>';
const http = createServer((_q, r) => { r.writeHead(200, { 'content-type': 'text/html' }); r.end(page); });
await new Promise((ok) => http.listen(0, '127.0.0.1', ok));
const url = `http://127.0.0.1:${http.address().port}/`;

const cfg = cloudConfig({ ARO_BRIDGE_URL: 'https://selftest.invalid/aro-bridge', ARO_CLOUD_TOKEN: 'arob_' + 'a'.repeat(40), ARO_CLOUD_MCP: mcp, ...(process.env.ARO_CLOUD_CHROME ? { ARO_CLOUD_CHROME: process.env.ARO_CLOUD_CHROME } : {}) });
if (typeof cfg === 'string') throw new Error(cfg);
const server = new StdioServer('browser', cfg.servers.browser);
const fail = (msg) => { console.error(`✗ ${msg}`); server.stop(); http.close(); process.exit(1); };
try {
  const tools = await server.start();
  const names = tools.map((t) => t.name);
  for (const need of ['browser_navigate', 'browser_snapshot', 'browser_type', 'browser_take_screenshot']) if (!names.includes(need)) fail(`no ${need}`);
  if (names.includes('browser_evaluate')) fail('browser_evaluate must stay hidden');
  const call = async (tool, args) => {
    const r = await server.call(tool, args);
    if (r.isError) fail(`${tool}: ${(r.content ?? []).map((c) => c.text ?? '').join(' ').slice(0, 300)}`);
    return r;
  };
  await call('browser_navigate', { url });
  const snap = await call('browser_snapshot', {});
  const text = snap.content.map((c) => c.text ?? '').join('\n');
  if (!text.includes('Cloud browser')) fail('the page was not read');
  const ref = text.match(/textbox "Name[^"]*" \[ref=(\w+)\]/)?.[1];
  if (!ref) fail('no Name field in the snapshot');
  await call('browser_type', { element: 'Name', target: ref, text: 'ARO' });
  const shot = await call('browser_take_screenshot', { type: 'jpeg' });
  const img = shot.content.find((c) => c.type === 'image');
  if (!img || img.mimeType !== 'image/jpeg' || img.data.length < 1000) fail('no page picture');
  console.log(`✓ cloud browser: ${names.length} tools, page read, field filled, picture ${Math.round(img.data.length * 0.75 / 1024)} KB`);
} catch (err) {
  fail(err.message);
}
server.stop();
http.close();
process.exit(0);
