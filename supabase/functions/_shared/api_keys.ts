// ARO API keys ("aro_sk_…"): for tools that can't sign in with Firebase, like the @aro GitHub Action.
// Only the SHA-256 hash is stored. Accepted by aro-agent only.

import type { Db } from './db.ts';
import type { VerifiedUser } from './firebase-auth.ts';

export const KEY_PREFIX = 'aro_sk_';
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** A new random key: aro_sk_ + 40 characters (about 238 bits). */
export function generateKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(40));
  return KEY_PREFIX + [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join('');
}

export async function hashKey(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const looksLikeKey = (token: string) => /^aro_sk_[A-Za-z0-9]{40}$/.test(token);

/** The user for a request signed with an ARO API key, or null. */
export async function verifyApiKey(req: Request, db: Db | null): Promise<VerifiedUser | null> {
  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '').trim() ?? '';
  if (!db || !looksLikeKey(token)) return null;
  const uid = await db.rpc<string | null>('aro_api_key_verify', { p_hash: await hashKey(token) }).catch(() => null);
  return uid ? { uid } : null;
}

/** Firebase sign-in, or else an ARO API key. */
export function verifyFirebaseOrKey(verifyFirebase: (req: Request) => Promise<VerifiedUser | null>, db: () => Db | null) {
  return async (req: Request): Promise<VerifiedUser | null> => {
    const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '').trim() ?? '';
    return looksLikeKey(token) ? await verifyApiKey(req, db()) : await verifyFirebase(req);
  };
}
