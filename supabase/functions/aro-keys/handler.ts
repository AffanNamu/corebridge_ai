// aro-keys: the user's ARO API keys (for @aro on GitHub). Firebase sign-in only: a key can't make keys.
//
// POST JSON { action, ... }:
//   create { name }  → { key: { id, name, prefix, created_at }, secret }  (the secret is shown only now)
//   list             → { keys }
//   revoke { id }    → { revoked }

import { generateKey, hashKey } from '../_shared/api_keys.ts';
import type { Db } from '../_shared/db.ts';
import { dbFromEnv } from '../_shared/db.ts';
import type { VerifiedUser } from '../_shared/firebase-auth.ts';
import { CORS_HEADERS, errorResponse, jsonResponse } from '../_shared/http.ts';

export interface KeysDeps {
  verify: (req: Request) => Promise<VerifiedUser | null>;
  env?: (name: string) => string | undefined;
  db?: Db | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function handleRequest(req: Request, deps: KeysDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS });
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);
  const user = await deps.verify(req);
  if (!user) return errorResponse('Unauthorized', 401);
  let body: any;
  try {
    body = await req.json();
  } catch {
    return errorResponse('Invalid JSON body', 400);
  }
  const env = deps.env ?? ((name: string) => Deno.env.get(name));
  const db = deps.db === undefined ? dbFromEnv(env) : deps.db;
  if (!db) return errorResponse("API keys aren't set up on the server yet.", 503);
  try {
    switch (body?.action) {
      case 'create': {
        const secret = generateKey();
        const out = await db.rpc<any>('aro_api_key_create', {
          p_user: user.uid, p_name: String(body.name ?? '').slice(0, 60), p_hash: await hashKey(secret), p_prefix: secret.slice(0, 12),
        });
        if (out?.error) return errorResponse(out.error, 400);
        return jsonResponse({ ...out, secret });
      }
      case 'list':
        return jsonResponse({ keys: await db.rpc('aro_api_key_list', { p_user: user.uid }) });
      case 'revoke': {
        if (typeof body.id !== 'string' || !UUID.test(body.id)) return errorResponse('Invalid id.', 400);
        return jsonResponse({ revoked: await db.rpc('aro_api_key_revoke', { p_user: user.uid, p_id: body.id }) });
      }
      default:
        return errorResponse('Unknown action.', 400);
    }
  } catch (err) {
    console.error('aro-keys failed:', err instanceof Error ? err.message : err);
    return errorResponse('Something went wrong. Try again.', 500);
  }
}
