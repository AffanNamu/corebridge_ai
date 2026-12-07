// aro-account: a user's own account (docs/legal/ARO_AI_PRIVACY.md, "Your choices and rights").
//
// POST JSON { action, ... } with the user's Firebase token:
//   delete  { confirm: "DELETE" }                 → { deleted: { rows, files, images } }
//       Removes everything ARO keeps about the user on the server: every Postgres row (aro_account_delete), their files
//       in Storage and, when Cloudinary is set up, the images they attached. The app then deletes their Firestore data and
//       their Firebase sign-in, which need the user's own token. Safe to repeat: a second call finds nothing left.
//   contact { topic, message, email? }            → { id }   "Contact us": privacy requests, account, billing, bugs
//       The admin dashboard lists them (aro-admin contactList / contactAnswered).

import type { Db } from '../_shared/db.ts';
import { dbFromEnv } from '../_shared/db.ts';
import type { VerifiedUser } from '../_shared/firebase-auth.ts';
import { CORS_HEADERS, errorResponse, jsonResponse } from '../_shared/http.ts';
import { type StorageApi, storageFromEnv } from '../_shared/storage.ts';

export interface AccountDeps {
  verify: (req: Request) => Promise<VerifiedUser | null>;
  env?: (name: string) => string | undefined;
  db?: Db | null;
  storage?: StorageApi | null;
  fetchImpl?: typeof fetch;
}

export const CONTACT_TOPICS = ['privacy', 'account', 'billing', 'bug', 'other'] as const;
const EMAIL = /^[^\s@]{1,100}@[^\s@]{1,100}\.[^\s@]{2,}$/;

/** Deletes the user's attached images in Cloudinary (folder corebridge/<uid>, see file-process). */
async function deleteCloudinary(uid: string, env: (n: string) => string | undefined, fetchImpl: typeof fetch): Promise<'deleted' | 'not_set_up' | 'failed'> {
  const cloud = env('CLOUDINARY_CLOUD_NAME'), key = env('CLOUDINARY_API_KEY'), secret = env('CLOUDINARY_API_SECRET');
  if (!cloud || !key || !secret) return 'not_set_up';
  try {
    const url = `https://api.cloudinary.com/v1_1/${encodeURIComponent(cloud)}/resources/image/upload?prefix=${encodeURIComponent(`corebridge/${uid}/`)}`;
    const res = await fetchImpl(url, { method: 'DELETE', headers: { Authorization: `Basic ${btoa(`${key}:${secret}`)}` }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) {
      console.error('Cloudinary delete failed:', res.status, (await res.text()).slice(0, 200));
      return 'failed';
    }
    return 'deleted';
  } catch (e) {
    console.error('Cloudinary delete failed:', e instanceof Error ? e.message : e);
    return 'failed';
  }
}

export async function handleRequest(req: Request, deps: AccountDeps): Promise<Response> {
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
  const fetchImpl = deps.fetchImpl ?? fetch;
  const db = deps.db === undefined ? dbFromEnv(env) : deps.db;
  if (!db) return errorResponse("Accounts aren't set up on the server yet.", 503);

  try {
    switch (body?.action) {
      case 'delete': {
        if (body.confirm !== 'DELETE') return errorResponse('Type DELETE to confirm.', 400);
        const out = await db.rpc<{ rows: Record<string, number>; files: { bucket: string; name: string }[] }>(
          'aro_account_delete', { p_user: user.uid },
        );
        const files = out?.files ?? [];
        if (files.length) {
          const storage = deps.storage === undefined ? storageFromEnv(env, fetchImpl) : deps.storage;
          if (!storage) return errorResponse('File storage is not set up on the server, so your files could not be deleted. Try again later.', 503);
          const byBucket = new Map<string, string[]>();
          for (const f of files) byBucket.set(f.bucket, [...(byBucket.get(f.bucket) ?? []), f.name]);
          for (const [bucket, names] of byBucket) {
            for (let i = 0; i < names.length; i += 500) await storage.remove(bucket, names.slice(i, i + 500));
          }
        }
        const images = await deleteCloudinary(user.uid, env, fetchImpl);
        return jsonResponse({ deleted: { rows: out?.rows ?? {}, files: files.length, images } });
      }
      case 'contact': {
        const topic = String(body.topic ?? 'other');
        if (!(CONTACT_TOPICS as readonly string[]).includes(topic)) return errorResponse('Unknown topic.', 400);
        const message = String(body.message ?? '').trim();
        if (message.length < 5) return errorResponse('Please write a little more.', 400);
        if (message.length > 5000) return errorResponse('Please keep it under 5,000 characters.', 400);
        const email = String(body.email ?? user.email ?? '').trim();
        if (email && !EMAIL.test(email)) return errorResponse('That email address looks wrong.', 400);
        const out = await db.rpc<{ id?: string; error?: string }>('aro_contact_create', {
          p_user: user.uid, p_email: email || null, p_topic: topic, p_message: message,
        });
        if (out?.error) return errorResponse(out.error, 429);
        return jsonResponse({ id: out?.id });
      }
      default:
        return errorResponse('Unknown action.', 400);
    }
  } catch (err) {
    console.error('aro-account failed:', err instanceof Error ? err.message : err);
    return errorResponse('Something went wrong. Nothing was lost; try again.', 500);
  }
}
