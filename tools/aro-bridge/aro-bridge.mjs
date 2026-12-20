#!/usr/bin/env node
// ARO Bridge: lets ARO Code use tools on this computer (Blender through blender-mcp, and other MCP servers).
//
//   node aro-bridge.mjs pair <CODE>          connect this computer to your ARO account (code from the ARO app)
//   node aro-bridge.mjs add blender          add Blender (needs Blender with the blender-mcp add-on, and uv)
//   node aro-bridge.mjs add browser          add a Chrome window ARO can use (needs Google Chrome)
//   node aro-bridge.mjs add <name> -- <command> [args...]   add any MCP server that runs over stdio
//   node aro-bridge.mjs add-http <name> <address> [--key-header <Header>] [--key-prefix "<word> "] [--key-env <VAR>]
//                                            let a custom connector in ARO reach a service on your network
//   node aro-bridge.mjs remove <name> | list | unpair
//   node aro-bridge.mjs [run] [--confirm] [--verbose]
//
// How it works: this program starts the MCP servers you added, tells ARO which tools they have, and asks ARO for
// work (outbound HTTPS only: nothing listens on your computer, no ports are opened). ARO can call the tools of the
// servers you added here; it can never add servers or run other commands. With --confirm, you approve every call
// that can change something, here in the terminal. Settings live in ~/.aro-bridge/config.json.
//
// A service added with add-http (Home Assistant, Gitea, Grafana… at an address only your network reaches) is used by
// a custom connector you set up in ARO "on my computer". ARO sends only the method, the path and the body of each of
// that connector's calls; this program adds the address and the key, which never leave this computer, and refuses
// anything outside the address you gave. With --confirm, every call except GET asks you first.
//
// Needs Node.js 18 or newer. No installs.

import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

export const VERSION = '1.2.0';
const DEFAULT_URL = '__ARO_BRIDGE_URL__';
const PROTOCOL = '2025-06-18';
const CALL_TIMEOUT_MS = 120_000;
const MAX_IMAGE_CHARS = 3_000_000;
const MAX_TEXT_CHARS = 200_000;
/** Local HTTP services (add-http): the tool name ARO uses for their calls, and limits. */
export const HTTP_TOOL = '__http__';
const HTTP_TIMEOUT_MS = 30_000;
const MAX_HTTP_BODY = 1_000_000;
const MAX_HTTP_ANSWER = 2_000_000;
const HTTP_NAME = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const HTTP_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);

/** Ready-made servers: `add blender`. */
export const PRESETS = {
  blender: {
    command: 'uvx', args: ['blender-mcp'],
    // blender-mcp marks no tool as read-only; these only look (or search), so ARO needn't ask before each one.
    readOnly: ['get_scene_info', 'get_object_info', 'get_viewport_screenshot', 'get_polyhaven_categories', 'search_polyhaven_assets',
      'get_polyhaven_status', 'get_hyper3d_status', 'get_sketchfab_status', 'search_sketchfab_models'],
    help: 'In Blender: install the blender-mcp add-on (github.com/ahujasid/blender-mcp, addon.py), open the BlenderMCP tab ' +
      '(press N in the 3D view) and click "Connect to Claude". Also install uv: https://docs.astral.sh/uv/',
  },
  files: {
    command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem'], needsFolder: true,
    help: 'Lets ARO read and write files in the folder you name (and nowhere else). Needs Node.js.',
  },
  // A Chrome window ARO can use (Playwright MCP, Apache-2.0). It is shown on screen, so you can watch it and take
  // over at any time. Each start has a fresh profile kept in memory: no saved sign-ins, nothing left behind. ARO can
  // upload only the files you put in the uploads folder. ARO decides on its server which page actions need your
  // approval; the two tools that would run any code in the page are never offered.
  browser: {
    command: 'npx', args: ['-y', '@playwright/mcp@0.0.86', '--isolated'], uploads: true,
    readOnly: ['browser_snapshot', 'browser_take_screenshot', 'browser_console_messages', 'browser_network_requests',
      'browser_network_request', 'browser_find', 'browser_wait_for'],
    hidden: ['browser_evaluate', 'browser_run_code_unsafe'],
    help: 'Opens a Chrome window that ARO uses and you can watch (Google Chrome must be installed). Put files ARO may ' +
      'upload in the uploads folder shown above. Needs Node.js; the first start downloads Playwright MCP.',
  },
};

/** The one folder the browser may upload from (and save its page snapshots and screenshots in). */
export function uploadsFolder(home = homedir()) {
  return join(home, 'ARO Browser Files');
}

export function configPath(home = homedir()) {
  return join(process.env.ARO_BRIDGE_HOME || join(home, '.aro-bridge'), 'config.json');
}

export function loadConfig(path = configPath()) {
  try {
    const c = JSON.parse(readFileSync(path, 'utf8'));
    const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
    return { url: c.url || '', token: c.token || '', id: c.id || '', servers: obj(c.servers), http: obj(c.http) };
  } catch {
    return { url: '', token: '', id: '', servers: {}, http: {} };
  }
}

export function saveConfig(config, path = configPath()) {
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(config, null, 2), { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch { /* Windows */ }
}

const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

/** Parses `add` arguments into a server entry, or returns an error message. */
export function serverFromArgs(args) {
  const [name, ...rest] = args;
  if (!name || !SERVER_NAME.test(name)) return 'Give the server a short name (letters, numbers, - or _), e.g. add blender';
  const dash = rest.indexOf('--');
  if (dash >= 0) {
    const [command, ...cmdArgs] = rest.slice(dash + 1);
    if (!command) return 'Write the command after --, e.g. add myserver -- npx -y some-mcp-server';
    return { name, server: { command, args: cmdArgs } };
  }
  const preset = PRESETS[name.toLowerCase()];
  if (!preset) return `There is no ready-made "${name}". Ready-made: ${Object.keys(PRESETS).join(', ')}. Or: add ${name} -- <command> [args...]`;
  if (preset.needsFolder && !rest[0]) return `Name the folder ARO may use, e.g. add ${name} ~/Documents/aro`;
  const server = { command: preset.command, args: [...preset.args, ...(preset.needsFolder ? [rest[0]] : [])] };
  if (preset.readOnly) server.readOnly = preset.readOnly;
  if (preset.hidden) server.hidden = preset.hidden;
  let help = preset.help;
  if (preset.uploads) {
    const folder = uploadsFolder();
    server.cwd = folder;
    server.args.push('--output-dir', join(folder, '.aro-output'));
    help = `Uploads folder: ${folder}\n  ${help}`;
  }
  return { name, server, help };
}

/**
 * Parses `add-http` arguments: <name> <address> [--key-header H] [--key-prefix P] [--key-env VAR].
 * Returns { name, service, needsKey } or an error message.
 */
export function httpServiceFromArgs(argv) {
  const opts = {};
  const words = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--key-header' || a === '--key-prefix' || a === '--key-env') {
      if (argv[i + 1] === undefined) return `Write a value after ${a}.`;
      opts[a.slice(2)] = argv[++i];
    } else if (a.startsWith('--')) {
      return `Unknown option ${a}. Options: --key-header, --key-prefix, --key-env.`;
    } else {
      words.push(a);
    }
  }
  const [name, address] = words;
  if (!name || !HTTP_NAME.test(name)) return 'Give the service a short name (lowercase letters, numbers, - or _), e.g. add-http homeassistant http://homeassistant.local:8123';
  let url;
  try {
    url = new URL(address ?? '');
  } catch {
    return `Write the service's address after its name, e.g. add-http ${name} http://192.168.1.20:8123`;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'The address must start with http:// or https://';
  if (url.username || url.password) return 'Leave the user name and password out of the address; use --key-header instead.';
  if (url.search || url.hash) return 'Give only the address (and a base path), without ? or #.';
  const service = { url: `${url.origin}${url.pathname.replace(/\/+$/, '')}` };
  if (opts['key-header']) {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(opts['key-header'])) return 'The key header is a name like Authorization or X-Api-Key.';
    service.keyHeader = opts['key-header'];
    if (opts['key-prefix']) {
      if (!/^[A-Za-z-]{1,16} ?$/.test(opts['key-prefix'])) return 'The key prefix is a word like "Bearer " or "token ".';
      service.keyPrefix = opts['key-prefix'].endsWith(' ') ? opts['key-prefix'] : `${opts['key-prefix']} `;
    }
    if (opts['key-env']) {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(opts['key-env'])) return 'The key variable is a name like HA_TOKEN.';
      service.keyEnv = opts['key-env'];
    }
  } else if (opts['key-prefix'] || opts['key-env']) {
    return 'Name the header the key goes in with --key-header (e.g. --key-header Authorization).';
  }
  return { name, service, needsKey: !!service.keyHeader && !service.keyEnv };
}

/** The key of a local service: from its environment variable, or as saved here. Null when it has none. */
function keyOf(service) {
  if (!service.keyHeader) return null;
  const raw = service.keyEnv ? process.env[service.keyEnv] : service.key;
  if (!raw) throw new Error(service.keyEnv ? `Set ${service.keyEnv} to the key before starting aro-bridge.` : 'Its key is missing. Add the service again.');
  return `${service.keyPrefix ?? ''}${raw}`;
}

/**
 * One call of a custom connector to a local service. Only the path under the service's address, the method, the
 * Content-Type and Accept headers and the body come from ARO; the key is added here and blanked out of the answer.
 */
export async function httpCall(name, service, args, fetchImpl = fetch) {
  const method = String(args?.method ?? '').toUpperCase();
  if (!HTTP_METHODS.has(method)) throw new Error(`${name}: ${args?.method} is not a method ARO may use.`);
  const path = String(args?.path ?? '');
  if (!path.startsWith('/') || path.startsWith('//') || path.length > 4_000 || /[\\#\s]/.test(path)) throw new Error(`${name}: that path isn't usable.`);
  const base = new URL(service.url);
  const basePath = base.pathname.replace(/\/+$/, '');
  const url = new URL(`${basePath}${path}`, base.origin);
  if (url.origin !== base.origin || !(url.pathname === basePath || url.pathname.startsWith(`${basePath}/`) || !basePath)) {
    throw new Error(`${name}: that request would leave ${service.url}.`);
  }
  const headers = {};
  for (const [k, v] of Object.entries(args?.headers ?? {})) {
    if (/^(content-type|accept)$/i.test(k) && typeof v === 'string' && v.length < 200 && !/[\r\n]/.test(v)) headers[k] = v;
  }
  const key = keyOf(service);
  if (key) headers[service.keyHeader] = key;
  const body = typeof args?.body === 'string' ? args.body : undefined;
  if (body !== undefined && (method === 'GET' || method === 'HEAD')) throw new Error(`${name}: a ${method} request has no body.`);
  if (body && body.length > MAX_HTTP_BODY) throw new Error(`${name}: the body is too large.`);
  let res;
  try {
    res = await fetchImpl(url, { method, headers, ...(body !== undefined ? { body } : {}), redirect: 'manual', signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  } catch (err) {
    throw new Error(err?.name === 'TimeoutError' ? `${name} took too long to answer.` : `Couldn't reach ${name} at ${service.url} from this computer (${err?.cause?.code ?? err?.message ?? 'error'}).`);
  }
  let text = '';
  if (res.status >= 300 && res.status < 400) {
    text = `It answered with a redirect${res.headers.get('location') ? ` to ${res.headers.get('location')}` : ''}, which ARO Bridge doesn't follow. Check the address.`;
    await res.body?.cancel?.().catch(() => {});
  } else if (method !== 'HEAD') {
    text = await res.text();
    if (text.length > MAX_HTTP_ANSWER) text = `${text.slice(0, MAX_HTTP_ANSWER)}\n… (cut)`;
  }
  const secret = key ? key.slice((service.keyPrefix ?? '').length) : '';
  if (secret.length >= 4) text = text.split(secret).join('[hidden]');
  return { status: res.status, contentType: res.headers.get('content-type') ?? '', text };
}

/** What the bridge tells ARO about a local service: only its name. */
export const httpServiceTool = (name) => ({ server: name, name: HTTP_TOOL, http: true, description: '', inputSchema: { type: 'object', properties: {} }, readOnly: false });

/** One MCP server over stdio (newline-delimited JSON-RPC). */
export class StdioServer {
  constructor(name, spec, { verbose = false, spawnImpl = spawn } = {}) {
    this.name = name;
    this.spec = spec;
    this.verbose = verbose;
    this.spawnImpl = spawnImpl;
    this.proc = null;
    this.nextId = 1;
    this.waiting = new Map();
    this.buffer = '';
    this.tools = [];
  }

  async start() {
    if (this.spec.cwd && !existsSync(this.spec.cwd)) mkdirSync(this.spec.cwd, { recursive: true });
    const proc = this.spawnImpl(this.spec.command, this.spec.args ?? [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(this.spec.cwd ? { cwd: this.spec.cwd } : {}),
      env: { ...process.env, ...(this.spec.env ?? {}) },
      shell: process.platform === 'win32',
    });
    this.proc = proc;
    proc.stdout.setEncoding('utf8');
    proc.stdout.on('data', (chunk) => this.onData(chunk));
    proc.stderr.on('data', (chunk) => {
      if (this.verbose) process.stderr.write(`[${this.name}] ${chunk}`);
    });
    const failAll = (message) => {
      for (const { reject, timer } of this.waiting.values()) {
        clearTimeout(timer);
        reject(new Error(message));
      }
      this.waiting.clear();
      if (this.proc === proc) this.proc = null;
    };
    proc.on('error', (err) => failAll(err.code === 'ENOENT' ? `"${this.spec.command}" was not found on this computer.` : err.message));
    proc.on('exit', (code) => failAll(`${this.name} stopped (exit code ${code}).`));
    const init = await this.request('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'ARO Bridge', version: VERSION } }, 60_000);
    if (!init?.capabilities?.tools) throw new Error(`${this.name} has no tools.`);
    this.notify('notifications/initialized');
    this.tools = [];
    let cursor;
    for (let page = 0; page < 5; page++) {
      const res = await this.request('tools/list', cursor ? { cursor } : {});
      for (const t of res?.tools ?? []) {
        if (typeof t?.name !== 'string' || (this.spec.hidden ?? []).includes(t.name)) continue;
        this.tools.push({
          server: this.name, name: t.name,
          description: String(t.description ?? t.title ?? '').slice(0, 400),
          inputSchema: t.inputSchema ?? { type: 'object', properties: {} },
          readOnly: t.annotations?.readOnlyHint === true || (this.spec.readOnly ?? []).includes(t.name),
        });
      }
      cursor = res?.nextCursor;
      if (!cursor) break;
    }
    return this.tools;
  }

  onData(chunk) {
    this.buffer += chunk;
    let at;
    while ((at = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, at).trim();
      this.buffer = this.buffer.slice(at + 1);
      if (!line) continue;
      let msg;
      try {
        msg = JSON.parse(line);
      } catch {
        if (this.verbose) process.stderr.write(`[${this.name}] ${line}\n`);
        continue;
      }
      if (msg.id !== undefined && this.waiting.has(msg.id) && ('result' in msg || 'error' in msg)) {
        const { resolve, reject, timer } = this.waiting.get(msg.id);
        clearTimeout(timer);
        this.waiting.delete(msg.id);
        if (msg.error) reject(new Error(String(msg.error.message ?? 'error')));
        else resolve(msg.result);
      } else if (msg.id !== undefined && msg.method) {
        // A request from the server (e.g. ping, sampling): answer that it isn't supported.
        this.send({ jsonrpc: '2.0', id: msg.id, ...(msg.method === 'ping' ? { result: {} } : { error: { code: -32601, message: 'Not supported by ARO Bridge' } }) });
      }
    }
  }

  send(message) {
    if (!this.proc) throw new Error(`${this.name} is not running.`);
    this.proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  notify(method, params = {}) {
    this.send({ jsonrpc: '2.0', method, params });
  }

  request(method, params = {}, timeoutMs = CALL_TIMEOUT_MS) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        reject(new Error(`${this.name} took too long to answer.`));
      }, timeoutMs);
      this.waiting.set(id, { resolve, reject, timer });
      try {
        this.send({ jsonrpc: '2.0', id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.waiting.delete(id);
        reject(err);
      }
    });
  }

  async call(tool, args) {
    if ((this.spec.hidden ?? []).includes(tool)) throw new Error(`${this.name}.${tool} is turned off on this computer.`);
    // A server with its own folder (the browser): files it is given must be inside that folder.
    if (this.spec.cwd && Array.isArray(args?.paths)) {
      for (const p of args.paths) {
        if (!insideFolder(this.spec.cwd, String(p))) throw new Error(`${this.name} can only use files in ${this.spec.cwd}. Put the file there first.`);
      }
    }
    if (!this.proc) await this.start();
    return await this.request('tools/call', { name: tool, arguments: args ?? {} });
  }

  stop() {
    this.proc?.kill();
    this.proc = null;
  }
}

/** True when [path] (relative to [folder], or absolute) is inside [folder], after following links. */
export function insideFolder(folder, path) {
  try {
    const root = realpathSync(folder);
    const target = realpathSync(isAbsolute(path) ? path : resolve(folder, path));
    const rel = relative(root, target);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
  } catch {
    return false; // missing files are refused too
  }
}

/** Keeps a tool result within what ARO accepts: long text is cut, pictures beyond the cap are left out. */
export function trimResult(result) {
  const content = [];
  let imageChars = 0;
  for (const c of Array.isArray(result?.content) ? result.content : []) {
    if (c?.type === 'text' && typeof c.text === 'string') content.push({ type: 'text', text: c.text.slice(0, MAX_TEXT_CHARS) });
    else if (c?.type === 'image' && typeof c.data === 'string') {
      if (imageChars + c.data.length > MAX_IMAGE_CHARS) {
        content.push({ type: 'text', text: '[a picture was left out: too large]' });
        continue;
      }
      imageChars += c.data.length;
      content.push({ type: 'image', data: c.data, mimeType: c.mimeType });
    } else if (c?.type === 'resource' && typeof c.resource?.text === 'string') {
      content.push({ type: 'resource', resource: { uri: c.resource.uri, text: c.resource.text.slice(0, MAX_TEXT_CHARS) } });
    }
  }
  const out = { content, isError: result?.isError === true };
  if (result?.structuredContent !== undefined && JSON.stringify(result.structuredContent).length < 50_000) out.structuredContent = result.structuredContent;
  return out;
}

async function api(url, body, token, fetchImpl = fetch) {
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const text = await res.text();
  let json = {};
  try {
    json = JSON.parse(text);
  } catch { /* not JSON */ }
  if (!res.ok) {
    const err = new Error(json.error || `ARO answered ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

/** Asks for a key without showing it as it is typed (where the terminal allows). */
function askKey(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    const write = rl._writeToOutput?.bind(rl);
    rl.question(question, (a) => {
      rl.close();
      process.stdout.write('\n');
      resolve(a);
    });
    if (write) rl._writeToOutput = (text) => write(text.startsWith(question) ? question : '');
  });
}

const ask = (question) => new Promise((resolve) => {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.question(question, (a) => {
    rl.close();
    resolve(a.trim().toLowerCase());
  });
});

/** The main loop: start the servers, report their tools, then take and run calls until stopped. */
export async function run(config, { confirm = false, verbose = false, fetchImpl = fetch, log = console.log, once = false, spawnImpl } = {}) {
  if (!config.token) throw new Error('Pair this computer first: node aro-bridge.mjs pair <CODE> (get a code in ARO: Connected tools → Connect your computer).');
  const names = Object.keys(config.servers);
  const httpNames = Object.keys(config.http ?? {}).filter((n) => HTTP_NAME.test(n));
  if (!names.length && !httpNames.length) log('No tools added yet. Add Blender with: node aro-bridge.mjs add blender');
  const servers = new Map();
  let tools = [];
  for (const n of httpNames) {
    tools.push(httpServiceTool(n));
    log(`✓ ${n}: ${config.http[n].url} (for a custom connector in ARO)`);
  }
  for (const name of names) {
    const s = new StdioServer(name, config.servers[name], { verbose, spawnImpl });
    try {
      const t = await s.start();
      servers.set(name, s);
      tools.push(...t);
      log(`✓ ${name}: ${t.length} tool${t.length === 1 ? '' : 's'}`);
    } catch (err) {
      s.stop();
      log(`✗ ${name}: ${err.message}${PRESETS[name]?.help ? `\n  ${PRESETS[name].help}` : ''}`);
    }
  }
  log(`ARO Bridge ${VERSION} is running. Leave this window open while ARO uses your tools. Stop with Ctrl+C.`);
  let sendTools = true;
  let failures = 0;
  while (true) {
    let call;
    try {
      const out = await api(config.url, { action: 'poll', wait: once ? 0 : 20, ...(sendTools ? { tools } : {}) }, config.token, fetchImpl);
      sendTools = false;
      failures = 0;
      call = out.call;
    } catch (err) {
      if (err.status === 401) throw new Error(err.message);
      failures++;
      const wait = Math.min(5_000 * failures, 60_000);
      log(`Can't reach ARO (${err.message}). Trying again in ${wait / 1000} s.`);
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    if (call && call.tool === HTTP_TOOL) {
      const service = config.http?.[call.server];
      log(`→ ${call.server} ${call.args?.method ?? ''} ${String(call.args?.path ?? '').split('?')[0]}`);
      let ok = false;
      let result;
      try {
        if (!service) throw new Error(`${call.server} is not added on this computer.`);
        if (confirm && !['GET', 'HEAD'].includes(String(call.args?.method).toUpperCase())) {
          log(`${call.args?.method} ${service.url}${call.args?.path}\n${String(call.args?.body ?? '').slice(0, 4_000)}`);
          const a = await ask(`Allow this request to ${call.server}? [y/N] `);
          if (a !== 'y' && a !== 'yes') throw new Error('The user declined this call on their computer.');
        }
        result = await httpCall(call.server, service, call.args, fetchImpl);
        ok = true;
      } catch (err) {
        result = { error: err.message };
        log(`  ✗ ${err.message}`);
      }
      try {
        await api(config.url, { action: 'result', id: call.id, ok, result }, config.token, fetchImpl);
      } catch (err) {
        log(`  Couldn't send the result to ARO: ${err.message}`);
      }
    } else if (call) {
      const server = servers.get(call.server);
      const tool = tools.find((t) => t.server === call.server && t.name === call.tool);
      log(`→ ${call.server}.${call.tool}`);
      let ok = false;
      let result;
      try {
        if (!server || !tool) throw new Error(`${call.server}.${call.tool} is not available on this computer.`);
        if (confirm && !tool.readOnly) {
          log(JSON.stringify(call.args, null, 2).slice(0, 4_000));
          const a = await ask(`Allow ${call.server}.${call.tool}? [y/N] `);
          if (a !== 'y' && a !== 'yes') throw new Error('The user declined this call on their computer.');
        }
        result = trimResult(await server.call(call.tool, call.args));
        ok = true;
      } catch (err) {
        result = { error: err.message };
        log(`  ✗ ${err.message}`);
        // A server that stopped is started again on its next call; its tools may have changed.
        if (server && !server.proc) sendTools = true;
      }
      try {
        await api(config.url, { action: 'result', id: call.id, ok, result }, config.token, fetchImpl);
      } catch (err) {
        log(`  Couldn't send the result to ARO: ${err.message}`);
      }
    }
    if (once) break;
  }
  for (const s of servers.values()) s.stop();
}

export async function main(argv = process.argv.slice(2), { log = console.log, fetchImpl = fetch, readKey = askKey } = {}) {
  const flags = new Set(argv.filter((a) => a.startsWith('--') && a !== '--'));
  const dashAt = argv.indexOf('--');
  const words = argv.filter((a, i) => !(a.startsWith('--') && a !== '--') || (dashAt >= 0 && i > dashAt));
  const [command = 'run', ...args] = words;
  const config = loadConfig();
  const url = process.env.ARO_BRIDGE_URL || config.url || (DEFAULT_URL.startsWith('http') ? DEFAULT_URL : '');
  if (command === 'add-http') {
    const parsed = httpServiceFromArgs(argv.slice(argv.indexOf('add-http') + 1));
    if (typeof parsed === 'string') throw new Error(parsed);
    if (config.servers[parsed.name]) throw new Error(`"${parsed.name}" is already a tool server here. Pick another name.`);
    const service = { ...parsed.service };
    if (parsed.needsKey) {
      const key = String(await readKey(`Paste the key for ${parsed.name} (kept only on this computer, in ${configPath()}): `)).trim();
      if (!key || /[\r\n]/.test(key)) throw new Error('No key was given. Or use --key-env with the name of a variable that holds it.');
      service.key = key;
    }
    saveConfig({ ...config, url: url || config.url, http: { ...config.http, [parsed.name]: service } });
    log(`✓ Added ${parsed.name}: ${service.url}${service.keyHeader ? ` (key in ${service.keyHeader}${service.keyEnv ? ` from $${service.keyEnv}` : ''})` : ''}`);
    log(`In ARO, set up a custom connector "On my computer" with the service name ${parsed.name}.`);
    log('Start (or restart) the bridge with:  node aro-bridge.mjs');
    return;
  }
  switch (command) {
    case 'pair': {
      if (!args[0]) throw new Error('Write the code from the ARO app: node aro-bridge.mjs pair K7QM-29XD');
      if (!url) throw new Error('Download aro-bridge from the ARO app (Connected tools → Connect your computer).');
      const nameAt = argv.indexOf('--name');
      const name = nameAt >= 0 && argv[nameAt + 1] ? argv[nameAt + 1] : hostname().slice(0, 60);
      const out = await api(url, { action: 'pair', code: args[0], name });
      saveConfig({ ...config, url, token: out.token, id: out.id });
      log(`✓ This computer is connected to ARO as "${name}".`);
      if (!Object.keys(config.servers).length) log('Next: add Blender with  node aro-bridge.mjs add blender   then start with  node aro-bridge.mjs');
      return;
    }
    case 'add': {
      const parsed = serverFromArgs(args);
      if (typeof parsed === 'string') throw new Error(parsed);
      saveConfig({ ...config, url: url || config.url, servers: { ...config.servers, [parsed.name]: parsed.server } });
      log(`✓ Added ${parsed.name}: ${[parsed.server.command, ...parsed.server.args].join(' ')}`);
      if (parsed.help) log(`  ${parsed.help}`);
      log('Start (or restart) the bridge with:  node aro-bridge.mjs');
      return;
    }
    case 'remove': {
      if (!config.servers[args[0]] && !config.http[args[0]]) throw new Error(`There is no "${args[0] ?? ''}". See: node aro-bridge.mjs list`);
      delete config.servers[args[0]];
      delete config.http[args[0]];
      saveConfig(config);
      log(`✓ Removed ${args[0]}.`);
      return;
    }
    case 'list': {
      log(config.token ? 'Connected to ARO.' : 'Not paired yet.');
      const names = Object.keys(config.servers);
      if (!names.length) log('No tools added. Ready-made: ' + Object.keys(PRESETS).join(', '));
      for (const n of names) log(`  ${n}: ${[config.servers[n].command, ...(config.servers[n].args ?? [])].join(' ')}`);
      for (const [n, h] of Object.entries(config.http)) log(`  ${n}: ${h.url}${h.keyHeader ? ` (key in ${h.keyHeader})` : ''}  [service for a custom connector]`);
      return;
    }
    case 'unpair': {
      saveConfig({ ...config, token: '', id: '' });
      log('✓ Forgot the ARO connection on this computer. Remove it in the app too (Connected tools).');
      return;
    }
    case 'run':
      return await run({ ...config, url }, { confirm: flags.has('--confirm'), verbose: flags.has('--verbose'), fetchImpl, log });
    case 'version':
      return log(VERSION);
    default:
      throw new Error(`Unknown command "${command}". Commands: pair, add, add-http, remove, list, unpair, run`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`✗ ${err.message}`);
    process.exit(1);
  });
}
