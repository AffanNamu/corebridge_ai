#!/usr/bin/env node
// ARO Bridge: lets ARO Code use tools on this computer (Blender through blender-mcp, and other MCP servers).
//
//   node aro-bridge.mjs pair <CODE>          connect this computer to your ARO account (code from the ARO app)
//   node aro-bridge.mjs add blender          add Blender (needs Blender with the blender-mcp add-on, and uv)
//   node aro-bridge.mjs add browser          add a Chrome window ARO can use (needs Google Chrome)
//   node aro-bridge.mjs add browser --keep-sign-ins
//                                            the same, but sites you sign in to stay signed in (kept on this computer)
//   node aro-bridge.mjs forget-sign-ins      delete the browser's kept sign-ins, cookies and history on this computer
//   node aro-bridge.mjs add desktop --token-file <file> [--ca <cert.pem>] [--computer <https://…>] [--terminal [<https://…>]]
//                                            let ARO see and use windows on this computer through NVIDIA's NOCA
//                                            controllers, which you run here (docs/DESKTOP.md)
//   node aro-bridge.mjs add <name> -- <command> [args...]   add any MCP server that runs over stdio
//   node aro-bridge.mjs add-http <name> <address> [--key-header <Header>] [--key-prefix "<word> "] [--key-env <VAR>]
//                                            let a custom connector in ARO reach a service on your network
//   node aro-bridge.mjs remove <name> | list | unpair
//   node aro-bridge.mjs [run] [--confirm] [--verbose]
//   node aro-bridge.mjs cloud                ARO's cloud computer only (infra/cloud_browser): a headless browser for
//                                            one session, set up from the environment; it stops when idle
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
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

export const VERSION = '1.7.0';
const DEFAULT_URL = '__ARO_BRIDGE_URL__';
const PROTOCOL = '2025-06-18';
const CALL_TIMEOUT_MS = 120_000;
const MAX_IMAGE_CHARS = 3_000_000;
const MAX_TEXT_CHARS = 200_000;
/** Local HTTP services (add-http): the tool name ARO uses for their calls, and limits. */
export const HTTP_TOOL = '__http__';
const HTTP_TIMEOUT_MS = 30_000;
/** The bridge's own tool on the browser: saves a file from the user's ARO Library into the uploads folder. */
export const FETCH_TOOL = 'aro_fetch_file';
export const FETCH_MAX_BYTES = 25 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 120_000;
/**
 * The bridge's take-over tool on the browser: the user's own taps, typing, keys and scrolling, sent from the ARO app
 * while they have control (ARO's server checks that). It answers with a picture of the page. ARO's model never gets
 * it, nor Playwright's position tools it uses (they stay hidden).
 */
export const INPUT_TOOL = 'aro_user_input';
export const POSITION_TOOLS = ['browser_mouse_click_xy', 'browser_mouse_down', 'browser_mouse_drag_xy', 'browser_mouse_move_xy',
  'browser_mouse_up', 'browser_mouse_wheel'];
const INPUT_KEYS = new Set(['Enter', 'Tab', 'Shift+Tab', 'Backspace', 'Delete', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft',
  'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Space']);
const INPUT_MAX_ACTIONS = 20;
const INPUT_MAX_TEXT = 500;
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
  // over at any time. Each start has a fresh profile kept in memory: no saved sign-ins, nothing left behind (with
  // --keep-sign-ins, its own profile on this computer instead: see browserProfileFolder). ARO can
  // upload only the files you put in the uploads folder. ARO decides on its server which page actions need your
  // approval; the two tools that would run any code in the page are never offered.
  browser: {
    command: 'npx', args: ['-y', '@playwright/mcp@0.0.86', '--isolated', '--caps=vision'], uploads: true, takeover: true,
    readOnly: ['browser_snapshot', 'browser_take_screenshot', 'browser_console_messages', 'browser_network_requests',
      'browser_network_request', 'browser_find', 'browser_wait_for'],
    hidden: ['browser_evaluate', 'browser_run_code_unsafe', ...POSITION_TOOLS],
    help: 'Opens a Chrome window that ARO uses and you can watch (Google Chrome must be installed). Put files ARO may ' +
      'upload in the uploads folder shown above. Needs Node.js; the first start downloads Playwright MCP.',
  },
};

/** The one folder the browser may upload from (and save its page snapshots and screenshots in). */
export function uploadsFolder(home = homedir()) {
  return join(home, 'ARO Browser Files');
}

/**
 * With `add browser --keep-sign-ins`: the browser's own profile (not your everyday Chrome profile). Sites you sign in
 * to in that window stay signed in between starts. It stays on this computer: ARO's server never receives its cookies
 * or passwords, only what the pages show. `forget-sign-ins` deletes it.
 */
export function browserProfileFolder(home = homedir()) {
  return join(process.env.ARO_BRIDGE_HOME || join(home, '.aro-bridge'), 'browser-profile');
}

/** True while a browser is using the profile (Chrome's lock file is there; on Linux and macOS it's a dangling link). */
export function profileInUse(folder) {
  for (const name of ['SingletonLock', 'lockfile']) {
    try {
      lstatSync(join(folder, name));
      return true;
    } catch { /* not there */ }
  }
  return false;
}

/** Deletes the kept profile. Returns what happened, as a line to show. */
export function forgetSignIns(folder = browserProfileFolder()) {
  if (!existsSync(folder)) return 'There are no kept sign-ins on this computer.';
  if (profileInUse(folder)) throw new Error('The browser is still open. Stop the bridge (Ctrl+C) and run this again.');
  rmSync(folder, { recursive: true, force: true });
  return `✓ Deleted the browser's kept sign-ins, cookies and history (${folder}).`;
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

/** One line about an added server, for `add` and `list` (never the token). */
export function describeServer(spec) {
  if (spec.builtin === 'desktop') return `NOCA computer controller at ${spec.computer}${spec.terminal ? `, terminal at ${spec.terminal}` : ''} (token file ${spec.tokenFile})`;
  return [spec.command, ...(spec.args ?? [])].join(' ');
}

const SERVER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;

/** Parses `add` arguments into a server entry, or returns an error message. */
export function serverFromArgs(args, { keepSignIns = false } = {}) {
  const [name, ...rest] = args;
  if (!name || !SERVER_NAME.test(name)) return 'Give the server a short name (letters, numbers, - or _), e.g. add blender';
  const dash = rest.indexOf('--');
  if (dash >= 0) {
    const [command, ...cmdArgs] = rest.slice(dash + 1);
    if (!command) return 'Write the command after --, e.g. add myserver -- npx -y some-mcp-server';
    return { name, server: { command, args: cmdArgs } };
  }
  const preset = PRESETS[name.toLowerCase()];
  if (!preset) return `There is no ready-made "${name}". Ready-made: ${[...Object.keys(PRESETS), 'desktop'].join(', ')}. Or: add ${name} -- <command> [args...]`;
  if (preset.needsFolder && !rest[0]) return `Name the folder ARO may use, e.g. add ${name} ~/Documents/aro`;
  const server = { command: preset.command, args: [...preset.args, ...(preset.needsFolder ? [rest[0]] : [])] };
  if (preset.readOnly) server.readOnly = preset.readOnly;
  if (preset.hidden) server.hidden = preset.hidden;
  if (preset.takeover) server.takeover = true;
  let help = preset.help;
  if (preset.uploads) {
    const folder = uploadsFolder();
    server.cwd = folder;
    server.args.push('--output-dir', join(folder, '.aro-output'));
    help = `Uploads folder: ${folder}\n  ${help}`;
  }
  if (keepSignIns) {
    if (name.toLowerCase() !== 'browser') return '--keep-sign-ins is only for the browser: add browser --keep-sign-ins';
    const profile = browserProfileFolder();
    server.args = server.args.map((a) => (a === '--isolated' ? ['--user-data-dir', profile] : [a])).flat();
    server.keepSignIns = true;
    help += `\n  Sign-ins are kept in ${profile}, on this computer only: ARO never receives them. Sign in yourself in the ` +
      'window; ARO never types passwords. Delete them any time with: node aro-bridge.mjs forget-sign-ins';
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
/**
 * A Playwright MCP browser (the browser preset, set up with any version of this program, or the cloud browser) gets
 * take-over: Playwright's position tools on, hidden from ARO, and the bridge's own aro_user_input.
 */
export function withTakeover(spec) {
  const playwright = spec.takeover || (spec.args ?? []).some((a) => /^@playwright\/mcp(@|$)/.test(String(a)));
  if (!playwright) return spec;
  const args = [...(spec.args ?? [])];
  if (!args.some((a) => String(a).startsWith('--caps'))) args.push('--caps=vision');
  const hidden = [...new Set([...(spec.hidden ?? []), 'browser_evaluate', 'browser_run_code_unsafe', ...POSITION_TOOLS])];
  return { ...spec, args, hidden, takeover: true };
}

/** Checks the take-over input (ARO's server checks it too). */
export function checkInput(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > INPUT_MAX_ACTIONS) throw new Error(`Send at most ${INPUT_MAX_ACTIONS} actions.`);
  let chars = 0;
  const n = (v, lo, hi) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? Math.round(v) : null);
  return raw.map((a) => {
    if (a?.type === 'tap') {
      const x = n(a.x, 0, 10_000), y = n(a.y, 0, 10_000);
      if (x === null || y === null) throw new Error('A tap needs a place on the page.');
      return { type: 'tap', x, y };
    }
    if (a?.type === 'text') {
      if (typeof a.text !== 'string' || !a.text) throw new Error('Type some text first.');
      chars += [...a.text].length;
      if (chars > INPUT_MAX_TEXT || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(a.text)) throw new Error('That text can\'t be typed.');
      return { type: 'text', text: a.text };
    }
    if (a?.type === 'key') {
      if (!INPUT_KEYS.has(a.key)) throw new Error('That key isn\'t available.');
      return { type: 'key', key: a.key };
    }
    if (a?.type === 'scroll') {
      const dx = n(a.dx ?? 0, -5_000, 5_000), dy = n(a.dy ?? 0, -5_000, 5_000);
      if (dx === null || dy === null) throw new Error('Scroll by at most 5,000 pixels.');
      return { type: 'scroll', dx, dy };
    }
    if (a?.type === 'back') return { type: 'back' };
    throw new Error('Use tap, text, key, scroll or back.');
  });
}

export class StdioServer {
  constructor(name, spec, { verbose = false, spawnImpl = spawn, fileOrigin = '', fetchImpl = fetch } = {}) {
    this.name = name;
    this.spec = withTakeover(spec);
    // Where Library files may come from: ARO's own server (the origin of the bridge address), nowhere else.
    this.fileOrigin = fileOrigin;
    this.fetchImpl = fetchImpl;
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
    if (this.spec.takeover) {
      this.tools.push({
        server: this.name, name: INPUT_TOOL,
        description: 'Only for the user taking control from the ARO app: their taps, typing, keys and scrolling. Never for ARO.',
        inputSchema: { type: 'object', additionalProperties: false, properties: { actions: { type: 'array', maxItems: INPUT_MAX_ACTIONS } } },
        readOnly: false,
      });
    }
    if (this.spec.cwd && this.fileOrigin) {
      this.tools.push({
        server: this.name, name: FETCH_TOOL,
        description: "Saves a file from the user's ARO Library into the browser's uploads folder, ready to upload. Returns its path.",
        inputSchema: {
          type: 'object', additionalProperties: false, required: ['url', 'name'],
          properties: { url: { type: 'string', description: 'The download link ARO made' }, name: { type: 'string', maxLength: 120 } },
        },
        readOnly: false,
      });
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
    if (tool === FETCH_TOOL) {
      if (!this.spec.cwd || !this.fileOrigin) throw new Error(`${this.name} can't take files from the Library.`);
      const path = await fetchIntoFolder(this.spec.cwd, args, this.fileOrigin, this.fetchImpl);
      return { content: [{ type: 'text', text: `Saved: ${path}` }] };
    }
    if (tool === INPUT_TOOL) {
      if (!this.spec.takeover) throw new Error(`${this.name} can't be used by taking control.`);
      return await this.userInput(checkInput(args?.actions));
    }
    // A server with its own folder (the browser): files it is given must be inside that folder.
    if (this.spec.cwd && Array.isArray(args?.paths)) {
      for (const p of args.paths) {
        if (!insideFolder(this.spec.cwd, String(p))) throw new Error(`${this.name} can only use files in ${this.spec.cwd}. Put the file there first.`);
      }
    }
    if (!this.proc) await this.start();
    return await this.request('tools/call', { name: tool, arguments: args ?? {} });
  }

  /**
   * The user's input, one action after another, then a picture of the page. What they typed is not written anywhere
   * by this program; the page notes Playwright saves while it runs are deleted afterwards (they can hold typed text).
   */
  async userInput(actions) {
    if (!this.proc) await this.start();
    const started = Date.now();
    const run = (name, a) => this.request('tools/call', { name, arguments: a });
    let page = '';
    let error = '';
    const note = (r) => {
      const text = (r?.content ?? []).filter((c) => c?.type === 'text').map((c) => c.text).join('\n');
      const url = text.match(/^- Page URL: .+$/m)?.[0];
      const title = text.match(/^- Page Title: .*$/m)?.[0];
      if (url) page = [url, title].filter(Boolean).join('\n');
      if (r?.isError || /^### Error/m.test(text)) error = text.replace(/^### Error\s*/m, '').split('\n')[0].slice(0, 300) || 'That didn\'t work on this page.';
    };
    try {
      for (const a of actions) {
        if (a.type === 'tap') note(await run('browser_mouse_click_xy', { x: a.x, y: a.y }));
        else if (a.type === 'text') note(await run('browser_type', { target: ':focus', text: a.text, slowly: true }));
        else if (a.type === 'key') note(await run('browser_press_key', { key: a.key }));
        else if (a.type === 'scroll') note(await run('browser_mouse_wheel', { deltaX: a.dx, deltaY: a.dy }));
        else if (a.type === 'back') note(await run('browser_navigate_back', {}));
        if (error) break;
      }
      const shot = await run('browser_take_screenshot', { type: 'jpeg' });
      const image = (shot?.content ?? []).find((c) => c?.type === 'image');
      return {
        content: [
          { type: 'text', text: [error ? `### Error\n${error}` : '### Done', page ? `### Page\n${page}` : ''].filter(Boolean).join('\n') },
          ...(image ? [image] : []),
        ],
        ...(error ? { isError: true } : {}),
      };
    } finally {
      this.forgetPageNotes(started);
    }
  }

  /** Deletes the page notes and pictures Playwright saved in its output folder since [since]. */
  forgetPageNotes(since) {
    const at = (this.spec.args ?? []).indexOf('--output-dir');
    const dirs = [at >= 0 ? this.spec.args[at + 1] : null, this.spec.cwd ? join(this.spec.cwd, '.playwright-mcp') : null].filter(Boolean);
    for (const dir of dirs) {
      let names = [];
      try { names = readdirSync(dir); } catch { continue; }
      for (const f of names) {
        if (!/^page-[\w.-]+\.(yml|jpeg|jpg|png)$/.test(f)) continue;
        const p = join(dir, f);
        try { if (statSync(p).mtimeMs >= since - 1000) rmSync(p, { force: true }); } catch { /* gone already */ }
      }
    }
  }

  stop() {
    this.proc?.kill();
    this.proc = null;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The desktop: windows, clicks and typing on this computer, and (if you add it) a terminal.
//
// This program doesn't control the screen itself. It talks to NVIDIA's NOCA controllers (github.com/NVIDIA/NOCA,
// Apache-2.0), which you install and start on this computer: the computer controller (port 8000) and, only if you
// want it, the terminal controller (port 8002). They take HTTPS calls with a token; the token stays in its file on
// this computer and is never sent to ARO. ARO sees only what these tools return: window names, screenshots of the
// window it asked for, and the outcome of each action.
//
// ARO decides on its server what each action needs (most ask you first, every terminal command asks you first). This
// program adds two checks of its own: it acts only on a screen view it fetched itself, and it never looks at or
// touches password managers.

export const DESKTOP_DEFAULTS = { computer: 'https://localhost:8000', terminal: 'https://localhost:8002' };
const DESKTOP_TIMEOUT_MS = 60_000;
const MAX_VIEWS = 50;
/** Apps whose windows hold passwords: never shown to ARO, never touched. */
export const SECRET_APPS = /\b(1password|bitwarden|keepass(xc)?|lastpass|dashlane|keeper|enpass|nordpass|roboform|proton ?pass|keychain access|passwords?|seahorse|kwallet(manager)?|credential manager)\b/i;

/** Parses `add desktop` arguments, or returns an error message. */
export function desktopFromArgs(argv) {
  const opt = (flag) => {
    const at = argv.indexOf(flag);
    return at >= 0 ? argv[at + 1] : undefined;
  };
  const computer = opt('--computer') ?? DESKTOP_DEFAULTS.computer;
  const withTerminal = argv.includes('--terminal');
  const terminalAt = argv.indexOf('--terminal');
  const terminal = withTerminal ? (argv[terminalAt + 1] && !argv[terminalAt + 1].startsWith('--') ? argv[terminalAt + 1] : DESKTOP_DEFAULTS.terminal) : undefined;
  const ca = opt('--ca');
  const tokenFile = opt('--token-file');
  for (const [label, u] of [['--computer', computer], ['--terminal', terminal]]) {
    if (u === undefined) continue;
    try {
      if (new URL(u).protocol !== 'https:') return `${label} must be an https:// address (the NOCA controllers only speak HTTPS).`;
    } catch {
      return `${label} is not an address: ${u}`;
    }
  }
  if (!tokenFile) return 'Give the NOCA token file: add desktop --token-file <file> --ca <server-cert.pem>. See docs/DESKTOP.md.';
  if (!existsSync(tokenFile)) return `There is no token file at ${tokenFile}.`;
  if (ca && !existsSync(ca)) return `There is no certificate file at ${ca}.`;
  const server = { builtin: 'desktop', computer, tokenFile: resolve(tokenFile), ...(ca ? { ca: resolve(ca) } : {}), ...(terminal ? { terminal } : {}) };
  return {
    name: 'desktop', server,
    help: `Start NOCA's computer controller${terminal ? ' and terminal controller' : ''} on this computer first (docs/DESKTOP.md). ` +
      'ARO asks you before it clicks or types in an app you haven\'t allowed, and before every terminal command.',
  };
}

const VIEW = { type: 'string', description: 'The view id from the latest desktop_screenshot (or from the last action\'s result).' };
const DESKTOP_TOOLS = [
  { name: 'desktop_windows', readOnly: true, description: 'List the open windows on the user\'s computer: app, title, whether it has focus, and its window id.',
    inputSchema: { type: 'object', properties: { app: { type: 'string', description: 'Only windows of this app (optional).' } } } },
  { name: 'desktop_screenshot', readOnly: true, description: 'A picture of one window. Returns a view id: clicks and typing use it, with x and y in that picture\'s pixels.',
    inputSchema: { type: 'object', properties: { window: { type: 'string', description: 'The window id from desktop_windows.' } }, required: ['window'] } },
  { name: 'desktop_click', description: 'Click at a point of the latest picture of a window. Returns a new picture.',
    inputSchema: { type: 'object', properties: { view: VIEW, x: { type: 'number' }, y: { type: 'number' },
      button: { type: 'string', enum: ['left', 'right', 'middle'] }, count: { type: 'integer', minimum: 1, maximum: 3 } }, required: ['view', 'x', 'y'] } },
  { name: 'desktop_type', description: 'Type text into the focused field of the window in the view (click the field first). Returns a new picture.',
    inputSchema: { type: 'object', properties: { view: VIEW, text: { type: 'string', maxLength: 2000 } }, required: ['view', 'text'] } },
  { name: 'desktop_key', description: 'Press a key or a combination in the window in the view, e.g. "enter", "tab", "ctrl+s". Returns a new picture.',
    inputSchema: { type: 'object', properties: { view: VIEW, keys: { type: 'string', maxLength: 60 } }, required: ['view', 'keys'] } },
  { name: 'desktop_scroll', description: 'Scroll at a point of the latest picture. Returns a new picture.',
    inputSchema: { type: 'object', properties: { view: VIEW, x: { type: 'number' }, y: { type: 'number' },
      direction: { type: 'string', enum: ['up', 'down', 'left', 'right'] }, amount: { type: 'integer', minimum: 1, maximum: 20 } }, required: ['view', 'x', 'y', 'direction'] } },
];
const TERMINAL_TOOL = { name: 'terminal_run', description: 'Run one command in the terminal on the user\'s computer (a shell that keeps its folder between commands). The user approves every command.',
  inputSchema: { type: 'object', properties: { command: { type: 'string', maxLength: 4000 }, working_directory: { type: 'string', maxLength: 500 },
    timeout_s: { type: 'integer', minimum: 1, maximum: 100 } }, required: ['command'] } };

/** Reads the token from the NOCA token file (the first line; a scoped line is "token<TAB>scopes"). */
function nocaToken(spec) {
  const line = readFileSync(spec.tokenFile, 'utf8').split(/\r?\n/).map((l) => l.trim()).find((l) => l && !l.startsWith('#'));
  if (!line) throw new Error(`The token file ${spec.tokenFile} is empty.`);
  return line.split('\t')[0].trim();
}

/** One HTTPS call to a NOCA controller: { status, json } or, with [binary], { status, body: Buffer }. */
export async function nocaRequest(spec, base, method, path, body, { binary = false } = {}) {
  const https = await import('node:https');
  const url = new URL(path, base);
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  return await new Promise((resolveP, reject) => {
    const req = https.request(url, {
      method,
      headers: { authorization: `Bearer ${nocaToken(spec)}`, accept: binary ? '*/*' : 'application/json',
        ...(payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {}) },
      ...(spec.ca ? { ca: readFileSync(spec.ca) } : {}),
      timeout: DESKTOP_TIMEOUT_MS,
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        if (binary && res.statusCode === 200) return resolveP({ status: 200, body: buf });
        let json;
        try { json = JSON.parse(buf.toString('utf8')); } catch { json = undefined; }
        resolveP({ status: res.statusCode, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('The NOCA controller took too long to answer.')));
    req.on('error', (err) => reject(err.code === 'ECONNREFUSED'
      ? new Error(`Nothing answers at ${url.origin}. Start NOCA's controller on this computer (docs/DESKTOP.md).`) : err));
    if (payload) req.write(payload);
    req.end();
  });
}

const oneLine = (v, n = 200) => String(v ?? '').replace(/[\r\n\t]+/g, ' ').slice(0, n);

/** The desktop tools, served in this program (no separate process). Same shape as StdioServer. */
export class DesktopServer {
  constructor(name, spec, { requestImpl } = {}) {
    this.name = name;
    this.spec = spec;
    this.request = requestImpl ?? ((base, method, path, body, opts) => nocaRequest(spec, base, method, path, body, opts));
    this.proc = true; // always "running": nothing to restart
    this.tools = [];
    this.windows = new Map(); // root_id → { app, title }
    this.views = new Map(); // state_id → root_id (only views this program fetched)
  }

  async start() {
    const ready = await this.request(this.spec.computer, 'GET', '/health/live');
    if (ready.status === 401 || ready.status === 403) throw new Error('The NOCA controller refused the token. Check --token-file.');
    if (ready.status !== 200) throw new Error(`The NOCA computer controller isn't ready (HTTP ${ready.status}).`);
    this.tools = [...DESKTOP_TOOLS, ...(this.spec.terminal ? [TERMINAL_TOOL] : [])].map((t) => ({
      server: this.name, name: t.name, description: t.description, inputSchema: t.inputSchema, readOnly: t.readOnly === true,
    }));
    return this.tools;
  }

  stop() {}

  async data(base, method, path, body) {
    const res = await this.request(base, method, path, body);
    const env = res.json;
    if (env && env.ok === false) {
      const e = env.error ?? {};
      throw new Error(nocaMessage(e.code, e.message));
    }
    if (res.status === 401 || res.status === 403) throw new Error('The NOCA controller refused the token.');
    if (res.status !== 200 || !env) throw new Error(`The NOCA controller answered HTTP ${res.status}.`);
    return env.data ?? env;
  }

  async imageOf(image) {
    if (!image) return null;
    if (image.disposition === 'inline' && typeof image.base64 === 'string') return { data: image.base64, mimeType: image.media_type ?? 'image/png' };
    if (image.disposition === 'artifact' && image.artifact_id) {
      const res = await this.request(this.spec.computer, 'GET', `/artifacts/${encodeURIComponent(image.artifact_id)}`, undefined, { binary: true });
      if (res.status === 200 && res.body) return { data: res.body.toString('base64'), mimeType: image.media_type ?? 'image/png' };
    }
    return null;
  }

  remember(stateId, rootId) {
    this.views.set(stateId, rootId);
    while (this.views.size > MAX_VIEWS) this.views.delete(this.views.keys().next().value);
  }

  windowLine(rootId) {
    const w = this.windows.get(rootId) ?? {};
    return `Window: ${oneLine(w.app, 60) || 'unknown app'} — "${oneLine(w.title, 120)}" (window ${rootId})`;
  }

  viewLines(stateId, rootId, geometry, ttlNote = true) {
    const size = geometry ? `${geometry.image_width_px}×${geometry.image_height_px}` : '?';
    return [this.windowLine(rootId), `View: ${stateId}`,
      `The picture is ${size} pixels; give x and y in these pixels.${ttlNote ? ' Use this view soon: take a new screenshot if it has expired.' : ''}`];
  }

  async call(tool, args = {}, { callId } = {}) {
    const computer = this.spec.computer;
    if (tool === 'desktop_windows') {
      const q = args.app ? `?app=${encodeURIComponent(String(args.app).slice(0, 80))}` : '';
      const roots = (await this.data(computer, 'GET', `/accessibility/windows${q}`)).roots ?? [];
      const lines = [];
      for (const r of roots) {
        if (!(r.capabilities ?? []).includes('visual_observe')) continue;
        const secret = SECRET_APPS.test(`${r.app_name ?? ''} ${r.title ?? ''}`);
        this.windows.set(r.root_id, { app: r.app_name ?? '', title: r.title ?? '', secret });
        lines.push(secret
          ? `- (a password manager: hidden from ARO)`
          : `- ${oneLine(r.app_name, 60)} — "${oneLine(r.title, 120)}"${r.focused ? ' (focused)' : ''} window ${r.root_id}`);
      }
      return { content: [{ type: 'text', text: lines.length ? `Open windows:\n${lines.join('\n')}` : 'No windows ARO can see. Ask the user to open the app.' }] };
    }
    if (tool === 'desktop_screenshot') {
      const rootId = String(args.window ?? '');
      const w = this.windows.get(rootId);
      if (!w) throw new Error('Unknown window id: call desktop_windows first and use one of its window ids.');
      if (w.secret) throw new Error('ARO never looks at password managers.');
      const st = (await this.data(computer, 'GET', `/screenshot/?root_id=${encodeURIComponent(rootId)}`)).state;
      const stateId = st?.header?.state_id;
      if (!stateId) throw new Error('The controller returned no view.');
      this.remember(stateId, rootId);
      const img = await this.imageOf(st.image);
      return { content: [{ type: 'text', text: this.viewLines(stateId, rootId, st.geometry).join('\n') }, ...(img ? [{ type: 'image', ...img }] : [])] };
    }
    if (tool === 'terminal_run') {
      if (!this.spec.terminal) throw new Error('The terminal isn\'t added on this computer (add desktop --terminal).');
      const command = String(args.command ?? '');
      if (!command.trim()) throw new Error('Give a command.');
      const timeout = Math.min(100, Math.max(1, Number(args.timeout_s) || 60));
      const out = await this.data(this.spec.terminal, 'POST', '/command/execute', {
        command, timeout, ...(args.working_directory ? { working_directory: String(args.working_directory) } : {}),
      });
      const text = [`Exit code: ${out.return_code ?? 'unknown'}${out.success ? '' : ' (failed)'}`, `Folder: ${oneLine(out.working_directory, 300)}`,
        String(out.output ?? '').slice(-50_000), ...(out.error ? [`Error: ${String(out.error).slice(0, 2_000)}`] : [])].join('\n');
      return { content: [{ type: 'text', text }], isError: out.success === false };
    }
    const action = desktopAction(tool, args);
    if (!action) throw new Error(`desktop has no tool ${tool}.`);
    const stateId = String(args.view ?? '');
    const rootId = this.views.get(stateId);
    if (!rootId) throw new Error('Unknown view: take a desktop_screenshot of the window first and use its view id.');
    if (this.windows.get(rootId)?.secret) throw new Error('ARO never touches password managers.');
    const tx = await this.data(computer, 'POST', '/actions', {
      state_id: stateId,
      idempotency_key: `aro-${callId ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`.slice(0, 120),
      deadline_ms: 30_000,
      actions: [action],
    });
    const r = tx.results?.[0] ?? {};
    const outcome = outcomeOf(r);
    const lines = [`Outcome: ${outcome.word}`, outcome.text];
    const next = tx.final_successor;
    let img = null;
    if (next?.state_id && next.visual) {
      this.remember(next.state_id, rootId);
      img = await this.imageOf(next.visual.image);
      lines.push(...this.viewLines(next.state_id, rootId, next.visual.geometry));
    } else {
      lines.push(this.windowLine(rootId), 'No new picture came back: take a new screenshot before the next action.');
    }
    return { content: [{ type: 'text', text: lines.join('\n') }, ...(img ? [{ type: 'image', ...img }] : [])], isError: outcome.word === 'refused' || outcome.word === 'failed' };
  }
}

/** The NOCA action for a desktop tool call, or null. Coordinates are pixels of the view's picture. */
export function desktopAction(tool, args) {
  const point = () => {
    const x = Number(args.x), y = Number(args.y);
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) throw new Error('Give x and y in the picture\'s pixels.');
    return { point: { space: 'capture_px', x, y } };
  };
  switch (tool) {
    case 'desktop_click':
      return { action: 'click', target: point(), button: ['left', 'right', 'middle'].includes(args.button) ? args.button : 'left',
        count: Math.min(3, Math.max(1, Number(args.count) || 1)) };
    case 'desktop_type': {
      const text = String(args.text ?? '');
      if (!text || text.length > 2000) throw new Error('Give text (up to 2000 characters).');
      return { action: 'type_text', target: { focused: true }, text };
    }
    case 'desktop_key': {
      const keys = String(args.keys ?? '').toLowerCase().split('+').map((k) => k.trim()).filter(Boolean);
      if (!keys.length || keys.length > 5 || keys.some((k) => !/^[a-z0-9_]{1,20}$/.test(k))) throw new Error('Give keys like "enter", "tab" or "ctrl+s".');
      return keys.length === 1 ? { action: 'key_press', target: { focused: true }, key: keys[0] } : { action: 'hotkey', target: { focused: true }, keys };
    }
    case 'desktop_scroll':
      return { action: 'scroll', target: point(), direction: ['up', 'down', 'left', 'right'].includes(args.direction) ? args.direction : 'down',
        amount: Math.min(20, Math.max(1, Number(args.amount) || 3)) };
    default:
      return null;
  }
}

/** What happened to one action, in words ARO's server reads (the "Outcome:" line) and the model follows. */
export function outcomeOf(r) {
  const status = r?.execution?.status;
  const why = r?.error?.message ? ` (${oneLine(r.error.message, 200)})` : '';
  if (status === 'dispatched') {
    return { word: 'sent', text: 'The input was sent to the window. That alone doesn\'t prove it worked: check the new picture.' };
  }
  if (status === 'unknown' || (r?.dispatched !== true && r?.execution?.native_call_started === true)) {
    return { word: 'unknown', text: 'It is not known whether the input reached the window. Do not repeat it: look at the new picture first.' };
  }
  if (status === 'refused') {
    return { word: 'refused', text: `The computer refused it before sending anything${why}. Take a new screenshot (the window may have moved, lost focus or been covered).` };
  }
  return { word: 'failed', text: `Nothing was sent${why}. Take a new screenshot before trying again.` };
}

/** A NOCA error in words for the model. */
function nocaMessage(code, message) {
  const c = String(code ?? '');
  if (/expired|stale|unknown_state|state_not_found|generation|instance/.test(c)) return 'This view has expired or the window changed. Take a new screenshot.';
  if (/focus|occlu|geometry|bounds|hit_test/.test(c)) return `The window isn't ready for that (${c}). Take a new screenshot; the user may need to bring the window to the front.`;
  if (/idempotency_conflict/.test(c)) return 'This action was already sent with different details. Take a new screenshot.';
  return `The computer controller refused it: ${oneLine(message || c, 200)}`;
}

/** A file name that is safe to save: no folders, no hidden or reserved names, at most 120 characters. */
export function safeFileName(raw) {
  const name = String(raw ?? '').normalize('NFC').trim();
  if (!name || name.length > 120 || name.startsWith('.') || /[\\/:*?"<>|\u0000-\u001f]/.test(name)) return null;
  if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)) return null;
  return name;
}

/**
 * Downloads one Library file (a short-lived link from ARO) into <folder>/.aro-library/<name>, only from [origin] and
 * at most FETCH_MAX_BYTES. Returns the saved path.
 */
export async function fetchIntoFolder(folder, args, origin, fetchImpl = fetch) {
  const name = safeFileName(args?.name);
  if (!name) throw new Error('That file name can\'t be saved here.');
  let url;
  try {
    url = new URL(String(args?.url ?? ''));
  } catch {
    throw new Error('That is not a download link from ARO.');
  }
  if (url.origin !== origin || url.username || url.password) throw new Error('Files can only come from ARO.');
  const res = await fetchImpl(url.href, { redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok || !res.body) throw new Error(`ARO answered ${res.status} for the file.`);
  if (Number(res.headers.get('content-length') ?? 0) > FETCH_MAX_BYTES) throw new Error('The file is larger than 25 MB.');
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > FETCH_MAX_BYTES) throw new Error('The file is larger than 25 MB.');
    chunks.push(chunk);
  }
  const dir = join(folder, '.aro-library');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, name);
  writeFileSync(path, Buffer.concat(chunks), { mode: 0o600 });
  return path;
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

// ------------------------------------------------------------------ ARO's cloud computer

/**
 * The settings of a cloud session (ARO's cloud computer, infra/cloud_browser): one headless browser, a token that works
 * for this session only, and when to switch off. Nothing is read from or saved to disk. Returns an error message when
 * something is missing.
 */
export function cloudConfig(env = process.env) {
  const url = String(env.ARO_BRIDGE_URL ?? '').trim();
  const token = String(env.ARO_CLOUD_TOKEN ?? '').trim();
  if (!/^https:\/\/[^\s]+$/.test(url)) return 'ARO_BRIDGE_URL must be the https address of the aro-bridge function.';
  if (!/^arob_[a-z2-7]{40}$/.test(token)) return 'ARO_CLOUD_TOKEN is missing or not a bridge token.';
  const idle = Number(env.ARO_CLOUD_IDLE_SECONDS ?? 180);
  const max = Number(env.ARO_CLOUD_MAX_MINUTES ?? 30);
  const folder = join(tmpdir(), 'aro-cloud');
  // ARO_CLOUD_MCP: the Playwright MCP program installed in the image; elsewhere npx fetches the same version.
  const [command, ...pre] = env.ARO_CLOUD_MCP ? ['node', env.ARO_CLOUD_MCP] : ['npx', '-y', '@playwright/mcp@0.0.86'];
  const preset = PRESETS.browser;
  return {
    url, token, id: '', http: {},
    servers: {
      browser: {
        command, cwd: folder,
        args: [...pre, '--isolated', '--headless', '--browser', 'chromium', '--no-sandbox', '--output-dir', join(folder, '.aro-output'),
          // ARO_CLOUD_CHROME: a Chromium already on the machine (for tests outside the image).
          ...(env.ARO_CLOUD_CHROME ? ['--executable-path', env.ARO_CLOUD_CHROME] : [])],
        readOnly: preset.readOnly, hidden: preset.hidden, takeover: true,
      },
    },
    idleMs: Math.max(30, Math.min(Number.isFinite(idle) ? idle : 180, 1800)) * 1000,
    maxMs: Math.max(1, Math.min(Number.isFinite(max) ? max : 30, 120)) * 60_000,
  };
}

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return '';
  }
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
export async function run(config, { confirm = false, verbose = false, fetchImpl = fetch, log = console.log, once = false, spawnImpl, desktopRequestImpl,
  idleMs = 0, maxMs = 0, now = Date.now } = {}) {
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
    const spec = config.servers[name];
    const s = spec.builtin === 'desktop'
      ? new DesktopServer(name, spec, { requestImpl: desktopRequestImpl })
      : new StdioServer(name, spec, { verbose, spawnImpl, fileOrigin: originOf(config.url), fetchImpl });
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
  // A cloud session switches off after idleMs without work, and after maxMs in all.
  const started = now();
  let lastWork = started;
  let stopped = '';
  while (true) {
    if (idleMs && now() - lastWork >= idleMs) { stopped = `No work for ${Math.round(idleMs / 1000)} s: switching off.`; break; }
    if (maxMs && now() - started >= maxMs) { stopped = 'The session reached its time limit: switching off.'; break; }
    let call;
    try {
      const out = await api(config.url, { action: 'poll', wait: once ? 0 : 20, ...(sendTools ? { tools } : {}) }, config.token, fetchImpl);
      sendTools = false;
      failures = 0;
      call = out.call;
    } catch (err) {
      if (err.status === 401) {
        // A cloud session ends when ARO stops it (its token stops working).
        if (idleMs || maxMs) { stopped = 'ARO ended this session.'; break; }
        throw new Error(err.message);
      }
      failures++;
      const wait = Math.min(5_000 * failures, 60_000);
      log(`Can't reach ARO (${err.message}). Trying again in ${wait / 1000} s.`);
      await new Promise((r) => setTimeout(r, wait));
      continue;
    }
    if (call) lastWork = now();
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
        result = trimResult(await server.call(call.tool, call.args, { callId: call.id }));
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
    if (call) lastWork = now();
    if (once) break;
  }
  for (const s of servers.values()) s.stop();
  if (stopped) log(stopped);
  return stopped;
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
      const parsed = args[0]?.toLowerCase() === 'desktop'
        ? desktopFromArgs(argv.slice(argv.indexOf(args[0]) + 1))
        : serverFromArgs(args, { keepSignIns: flags.has('--keep-sign-ins') });
      if (typeof parsed === 'string') throw new Error(parsed);
      if (parsed.server.keepSignIns) mkdirSync(browserProfileFolder(), { recursive: true, mode: 0o700 });
      saveConfig({ ...config, url: url || config.url, servers: { ...config.servers, [parsed.name]: parsed.server } });
      log(`✓ Added ${parsed.name}: ${describeServer(parsed.server)}`);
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
      if (!names.length) log('No tools added. Ready-made: ' + [...Object.keys(PRESETS), 'desktop'].join(', '));
      for (const n of names) log(`  ${n}: ${describeServer(config.servers[n])}`);
      for (const [n, h] of Object.entries(config.http)) log(`  ${n}: ${h.url}${h.keyHeader ? ` (key in ${h.keyHeader})` : ''}  [service for a custom connector]`);
      return;
    }
    case 'forget-sign-ins':
      return log(forgetSignIns());
    case 'unpair': {
      saveConfig({ ...config, token: '', id: '' });
      log('✓ Forgot the ARO connection on this computer. Remove it in the app too (Connected tools).');
      return;
    }
    case 'run':
      return await run({ ...config, url }, { confirm: flags.has('--confirm'), verbose: flags.has('--verbose'), fetchImpl, log });
    case 'cloud': {
      const cloud = cloudConfig();
      if (typeof cloud === 'string') throw new Error(cloud);
      mkdirSync(cloud.servers.browser.cwd, { recursive: true });
      const { idleMs, maxMs, ...cfg } = cloud;
      return await run(cfg, { verbose: flags.has('--verbose'), fetchImpl, log, idleMs, maxMs });
    }
    case 'version':
      return log(VERSION);
    default:
      throw new Error(`Unknown command "${command}". Commands: pair, add, add-http, remove, list, unpair, forget-sign-ins, run, cloud`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(`✗ ${err.message}`);
    process.exit(1);
  });
}
