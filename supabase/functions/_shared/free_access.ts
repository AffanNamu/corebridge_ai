// Free access (docs/FREE_ACCESS.md): the admin (ADMIN_UIDS) and the testers the admin lists by email use ARO
// without credits or plan limits. The database decides credits (aro_is_free in aro_job_plan_approve); this file
// keeps the database in step with who is asking and tells gate() to skip the plan limits.

import type { Db } from './db.ts';
import { isAdmin } from './entitlements.ts';

export interface Caller { uid: string; email?: string; emailVerified?: boolean }

const CACHE_MS = 60_000;
const known = new Map<string, { free: boolean; until: number }>();

/** Drops the cached answers (tests; an admin change shows within a minute otherwise). */
export function forgetFreeAccess(): void {
  known.clear();
}

/**
 * True for an admin, and for a tester on the free-access list signed in with that (verified) email. Links the
 * tester's account the first time. Database trouble: false (the normal limits apply), except for admins.
 */
export async function hasFreeAccess(
  db: Db | null, user: Caller, env: (name: string) => string | undefined = (n) => Deno.env.get(n),
): Promise<boolean> {
  const admin = isAdmin(user.uid, env);
  if (!db) return admin;
  const hit = known.get(user.uid);
  if (hit && hit.until > Date.now()) return admin || hit.free;
  let free = admin;
  try {
    if (admin) {
      await db.rpc('aro_free_access_admin', { p_user: user.uid, p_email: user.emailVerified ? user.email ?? null : null });
    } else {
      // An unverified email could belong to anyone: only a verified one links an account.
      free = (await db.rpc<boolean>('aro_free_access_claim', {
        p_user: user.uid, p_email: user.emailVerified && user.email ? user.email : null,
      })) === true;
    }
  } catch (err) {
    console.error('free access check failed:', err instanceof Error ? err.message : err);
    return admin;
  }
  known.set(user.uid, { free, until: Date.now() + CACHE_MS });
  if (known.size > 5000) known.delete(known.keys().next().value!);
  return free;
}
