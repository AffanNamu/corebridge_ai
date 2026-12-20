// aro-bridge: connects the user's own computer to ARO (see _shared/bridge.ts and tools/aro-bridge).
//
// From the app (Firebase sign-in), POST JSON { action }:
//   pair_start            → { code, expires_at, commands: { mac_linux, windows }, script_url }
//   list                  → { bridges: [{ id, name, online, last_seen, tools }] }
//   revoke { id }         → { ok }
//   sites                 → { mine: [{ host, rule }], aro: [{ host, rule, reason }], max }   the browser's site rules
//   site_set { host, rule } → { ok, host }     rule: allow | ask | read | block
//   site_remove { host }  → { ok }
// From the aro-bridge program:
//   pair { code, name }                     (no sign-in; the code works once) → { token, id }
//   poll { tools? }       Bearer <token>    → { call: { id, server, tool, args } | null }   waits up to `wait` s
//   result { id, ok, result }  Bearer <token> → { ok }
// GET ?get=script → the aro-bridge program itself (Node 18+, no installs), set up for this ARO server.

import { BRIDGE_TOKEN, newBridgeToken, newPairingCode, normalizeCode, parseBridgeTools, sha256Hex } from '../_shared/bridge.ts';
import type { Db } from '../_shared/db.ts';
import { dbFromEnv } from '../_shared/db.ts';
import type { VerifiedUser } from '../_shared/firebase-auth.ts';
import { CORS_HEADERS, errorResponse, jsonResponse } from '../_shared/http.ts';
import { BRIDGE_SCRIPT, BRIDGE_VERSION } from './script.ts';
import { ARO_SITES, loadSiteRules, MAX_USER_SITES, normalizeHost, SITE_RULES } from '../_shared/browser/sites.ts';

export interface BridgeDeps {
  verify: (req: Request) => Promise<VerifiedUser | null>;
  env?: (name: string) => string | undefined;
  db?: Db | null;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

/** Longest a poll waits for work before answering "nothing yet" (the program asks again at once). */
export const MAX_POLL_SECONDS = 25;
/** A tool result (text + images, as JSON) the bridge may send back. */
export const MAX_RESULT_CHARS = 4_000_000;

export function functionUrl(env: (n: string) => string | undefined): string {
  const base = (env('ARO_PUBLIC_FUNCTIONS_URL') || `${(env('SUPABASE_URL') ?? '').replace(/\/+$/, '')}/functions/v1`).replace(/\/+$/, '');
  return `${base}/aro-bridge`;
}

/** What the user copies into a terminal on their computer. */
export function pairCommands(url: string, code: string) {
  const script = `${url}?get=script`;
  return {
    script_url: script,
    mac_linux: `curl -fsSL "${script}" -o aro-bridge.mjs && node aro-bridge.mjs pair ${code}`,
    windows: `iwr "${script}" -OutFile aro-bridge.mjs; node aro-bridge.mjs pair ${code}`,
  };
}

export function scriptFor(url: string): string {
  return BRIDGE_SCRIPT.replace('__ARO_BRIDGE_URL__', url);
}

const bearer = (req: Request) => (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim();

export async function handleRequest(req: Request, deps: BridgeDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS });
  const env = deps.env ?? ((name: string) => Deno.env.get(name));
  const url = functionUrl(env);

  if (req.method === 'GET') {
    const get = new URL(req.url).searchParams.get('get');
    if (get === 'script') {
      return new Response(scriptFor(url), {
        headers: { ...CORS_HEADERS, 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'x-aro-bridge-version': BRIDGE_VERSION },
      });
    }
    if (get === 'version') return jsonResponse({ version: BRIDGE_VERSION });
    return errorResponse('Not found', 404);
  }
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  let body: any;
  try {
    const text = await req.text();
    if (text.length > MAX_RESULT_CHARS + 10_000) return errorResponse('The result is too large.', 413);
    body = JSON.parse(text);
  } catch {
    return errorResponse('Invalid JSON body', 400);
  }
  const db = deps.db === undefined ? dbFromEnv(env) : deps.db;
  if (!db) return errorResponse("ARO Bridge isn't set up on the server yet.", 503);
  const action = String(body?.action ?? '');

  // ── The aro-bridge program ──────────────────────────────────────────────
  if (action === 'pair') {
    const code = normalizeCode(body.code);
    if (!code) return errorResponse('That code is not valid. It looks like K7QM-29XD.', 400);
    const token = newBridgeToken();
    const name = typeof body.name === 'string' ? body.name.replace(/[^\p{L}\p{N} ._'\u2019-]/gu, '').trim().slice(0, 60) : '';
    const out = await db.rpc<{ id?: string; error?: string }>('aro_bridge_pair_finish', {
      p_code_hash: await sha256Hex(code), p_token_hash: await sha256Hex(token), p_name: name || 'My computer',
    });
    if (!out?.id) return errorResponse(out?.error ?? "Couldn't pair.", 400);
    return jsonResponse({ token, id: out.id, version: BRIDGE_VERSION });
  }
  if (action === 'poll' || action === 'result') {
    const token = bearer(req);
    if (!BRIDGE_TOKEN.test(token)) return errorResponse('Unauthorized', 401);
    const hash = await sha256Hex(token);
    if (action === 'result') {
      if (typeof body.id !== 'string' || !/^[0-9a-f-]{36}$/.test(body.id)) return errorResponse('Invalid id', 400);
      const result = body.result && typeof body.result === 'object' ? body.result : { error: String(body.error ?? 'failed').slice(0, 2_000) };
      const ok = await db.rpc<boolean>('aro_bridge_finish', { p_token_hash: hash, p_call: body.id, p_ok: body.ok === true, p_result: result });
      return jsonResponse({ ok: ok === true });
    }
    const tools = body.tools === undefined ? null : parseBridgeTools(body.tools);
    const me = await db.rpc<{ id: string } | null>('aro_bridge_seen', { p_token_hash: hash, p_tools: tools });
    if (!me) return errorResponse('This computer was removed from ARO. Pair it again: node aro-bridge.mjs pair <code>', 401);
    const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const now = deps.now ?? Date.now;
    const until = now() + Math.min(Math.max(Number(body.wait) || 0, 0), MAX_POLL_SECONDS) * 1000;
    while (true) {
      const call = await db.rpc<Record<string, unknown> | null>('aro_bridge_claim', { p_token_hash: hash });
      if (call || now() >= until) return jsonResponse({ call: call ?? null, version: BRIDGE_VERSION });
      await sleep(1_000);
    }
  }

  // ── The app ─────────────────────────────────────────────────────────────
  const user = await deps.verify(req);
  if (!user) return errorResponse('Unauthorized', 401);
  if (action === 'pair_start') {
    const code = newPairingCode();
    const out = await db.rpc<{ expires_at?: string; error?: string }>('aro_bridge_pair_start', { p_user: user.uid, p_code_hash: await sha256Hex(code), p_minutes: 10 });
    if (!out?.expires_at) return errorResponse(out?.error ?? "Couldn't make a code.", 429);
    return jsonResponse({ code, expires_at: out.expires_at, commands: pairCommands(url, code), version: BRIDGE_VERSION });
  }
  if (action === 'list') {
    // The user's own computers only: an ARO Cloud Browser session belongs to the task that started it.
    const rows = ((await db.rpc<any[] | null>('aro_bridge_list', { p_user: user.uid })) ?? []).filter((b) => b?.kind !== 'cloud');
    return jsonResponse({ bridges: rows.map((b) => ({ ...b, tools: parseBridgeTools(b.tools) })), version: BRIDGE_VERSION });
  }
  if (action === 'revoke') {
    if (typeof body.id !== 'string' || !/^[0-9a-f-]{36}$/.test(body.id)) return errorResponse('Invalid id', 400);
    return jsonResponse({ ok: (await db.rpc<boolean>('aro_bridge_revoke', { p_user: user.uid, p_id: body.id })) === true });
  }
  if (action === 'sites') {
    const all = await loadSiteRules(db, user.uid);
    return jsonResponse({
      mine: all.filter((e) => e.by === 'you').map(({ host, rule }) => ({ host, rule })),
      aro: all.filter((e) => e.by === 'aro').map(({ host, rule, reason }) => ({ host, rule, reason: reason ?? null })),
      max: MAX_USER_SITES,
    });
  }
  if (action === 'site_set') {
    const host = normalizeHost(body.host);
    if (!host) return errorResponse('Type a website address, like example.com.', 400);
    if (!SITE_RULES.includes(body.rule)) return errorResponse('Choose allow, ask, read or block.', 400);
    const aro = ARO_SITES.find((e) => host === e.host || host.endsWith(`.${e.host}`));
    if (aro && body.rule === 'allow') {
      return errorResponse(`${aro.host} is read-only on ARO's site list. You can make it stricter, not looser.`, 400);
    }
    const out = await db.rpc<{ ok?: boolean; error?: string }>('aro_browser_site_set', { p_user: user.uid, p_host: host, p_rule: body.rule });
    if (!out?.ok) return errorResponse(out?.error ?? "Couldn't save the rule.", 400);
    return jsonResponse({ ok: true, host });
  }
  if (action === 'site_remove') {
    const host = normalizeHost(body.host);
    if (!host) return errorResponse('Type a website address, like example.com.', 400);
    return jsonResponse({ ok: (await db.rpc<boolean>('aro_browser_site_remove', { p_user: user.uid, p_host: host })) === true });
  }
  return errorResponse('Unknown action', 400);
}
