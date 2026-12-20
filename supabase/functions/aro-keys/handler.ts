// aro-keys: the user's ARO API keys (for @aro on GitHub). Firebase sign-in only: a key can't make keys.
//
// POST JSON { action, ... }:
//   create { name }  → { key: { id, name, prefix, created_at }, secret }  (the secret is shown only now)
//   list             → { keys }
//   revoke { id }    → { revoked }
//
// Your own AI provider keys, sealed on the server (_shared/provider_keys.ts): Claude, OpenAI, Gemini, Qwen, and the
// many-model providers in _shared/llm/catalog.ts (OpenRouter, Amazon Bedrock, Hugging Face, Groq, …):
//   provider_catalog                      → { providers: [{ id, name, keysUrl, group, blurb, needsRegion?, regions? }] }
//   provider_save { provider, key, region? } → { key: { provider, hint, profile, ... } }  (checked with the provider first;
//                                            region is for Amazon Bedrock)
//   provider_list                         → { keys }   (never the keys themselves)
//   provider_remove { provider }          → { removed }
//   provider_move { keys: { claude?, ... } } → { moved: [provider], failed: [provider] }
//       The one-time move from Firestore: saved without a check, so a key that worked keeps working.

import { generateKey, hashKey } from '../_shared/api_keys.ts';
import type { Db } from '../_shared/db.ts';
import { dbFromEnv } from '../_shared/db.ts';
import type { VerifiedUser } from '../_shared/firebase-auth.ts';
import { CORS_HEADERS, errorResponse, jsonResponse } from '../_shared/http.ts';
import { hubCatalogue } from '../_shared/llm/catalog.ts';
import { isKeyProvider, KEY_PROVIDERS, KeyProblem, listProviderKeys, removeProviderKey, saveProviderKey } from '../_shared/provider_keys.ts';

export interface KeysDeps {
  verify: (req: Request) => Promise<VerifiedUser | null>;
  env?: (name: string) => string | undefined;
  db?: Db | null;
  /** Used to check a provider key (listing its models). */
  fetchImpl?: typeof fetch;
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
      case 'provider_save': {
        if (!isKeyProvider(body.provider)) return errorResponse('Unknown provider.', 400);
        if (typeof body.key !== 'string') return errorResponse('Paste a key.', 400);
        if (body.region !== undefined && typeof body.region !== 'string') return errorResponse('Invalid region.', 400);
        const key = await saveProviderKey(db, user.uid, body.provider, body.key, { env, fetchImpl: deps.fetchImpl, region: body.region });
        return jsonResponse({ key });
      }
      case 'provider_catalog':
        return jsonResponse({ providers: hubCatalogue() });
      case 'provider_list':
        return jsonResponse({ keys: await listProviderKeys(db, user.uid) });
      case 'provider_remove': {
        if (!isKeyProvider(body.provider)) return errorResponse('Unknown provider.', 400);
        return jsonResponse({ removed: await removeProviderKey(db, user.uid, body.provider) });
      }
      case 'provider_move': {
        const given = body.keys && typeof body.keys === 'object' ? body.keys as Record<string, unknown> : {};
        const moved: string[] = [];
        const failed: string[] = [];
        for (const provider of KEY_PROVIDERS) {
          const value = given[provider];
          if (typeof value !== 'string' || !value.trim()) continue;
          try {
            await saveProviderKey(db, user.uid, provider, value, { env, check: false });
            moved.push(provider);
          } catch (err) {
            if (err instanceof KeyProblem && err.status === 503) throw err;
            failed.push(provider);
          }
        }
        return jsonResponse({ moved, failed });
      }
      default:
        return errorResponse('Unknown action.', 400);
    }
  } catch (err) {
    if (err instanceof KeyProblem) return errorResponse(err.message, err.status);
    // The database lists the providers it takes; a newer function can be live before that list grows.
    if (/aro_provider_keys_provider_check/.test(err instanceof Error ? err.message : String(err))) {
      return errorResponse("Keys for this provider can't be saved yet. Try again later.", 503);
    }
    console.error('aro-keys failed:', err instanceof Error ? err.message : err);
    return errorResponse('Something went wrong. Try again.', 500);
  }
}
