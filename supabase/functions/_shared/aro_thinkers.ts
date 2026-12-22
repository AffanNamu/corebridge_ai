// Which of ARO's own models think in a conversation (ARO Vision, ARO Live, Live Conversations).

import { aroEndpoints, resolveAro } from './aro.ts';
import type { Db } from './db.ts';
import { type Authorization, authorize } from './entitlements.ts';
import { withoutUnfundedRunpod } from './gpu_status.ts';
import type { Endpoint } from './llm/types.ts';
import { DEFAULT_DAILY } from './vision/gateway.ts';

const dailyLooks = (env: (name: string) => string | undefined): number => Number(env('ARO_VISION_DAILY') ?? '') || DEFAULT_DAILY;

/** How many looks through ARO Vision's model the user has today, and how many are left. */
export async function looksToday(db: Db, uid: string, env: (name: string) => string | undefined): Promise<{ limit: number; left: number }> {
  const a = await authorize(db, uid, 'aro-vision', false);
  const limit = a.limit ?? dailyLooks(env);
  return { limit, left: Math.max(0, limit - (a.used ?? 0)) };
}

/** Reads ahead whether ARO's models can run now, so that the next answer doesn't wait for it. */
export async function aroIsFunded(env: (name: string) => string | undefined, fetchImpl?: typeof fetch): Promise<boolean> {
  try {
    return (await withoutUnfundedRunpod(aroEndpoints('vision', 'aro-vision', env), env, fetchImpl)).endpoints.length > 0;
  } catch {
    return false;
  }
}

/**
 * ARO's own models for this turn. The stronger one (ARO Vision's model, which also reasons in text) only when the work
 * needs it, inside the user's ARO Vision allowance; a message whose photo it has just read isn't counted twice.
 */
export async function aroThinkers(
  db: Db, uid: string, admin: boolean, env: (name: string) => string | undefined, fetchImpl: typeof fetch | undefined, strong: boolean, counted: boolean, message: string,
  paid: { model: string; via?: string }[],
): Promise<Endpoint[]> {
  // Side by side: in a conversation every tenth of a second counts.
  const quick = async (): Promise<Endpoint[]> => {
    if (!strong) return [];
    try {
      let ok = counted || admin;
      let served = 'aro-vision';
      if (!ok) {
        const cap = dailyLooks(env);
        const look = await authorize(db, uid, 'aro-vision', false);
        served = look.model?.served_name ?? served;
        if (look.allowed && look.via !== 'credits' && !(look.limit == null && (look.used ?? 0) >= cap)) {
          const auth: Authorization = await authorize(db, uid, 'aro-vision');
          ok = auth.allowed;
          if (ok) paid.push({ model: 'aro-vision', via: auth.via });
        }
      }
      return ok ? (await withoutUnfundedRunpod(aroEndpoints('vision', served, env), env, fetchImpl)).endpoints : [];
    } catch {
      return []; // ARO 1.5 answers
    }
  };
  // Also behind the stronger one, so a server that is down doesn't stop the work.
  const own = async (): Promise<Endpoint[] | { error: unknown }> => {
    try {
      const aro = await resolveAro(db, uid, 'aro-1.5', [{ role: 'user', content: message || 'Look at the photo.' }], env, admin);
      paid.push({ model: aro.aroModel, via: aro.authorization.via });
      return aro.endpoints;
    } catch (error) {
      return { error };
    }
  };
  const [first, second] = await Promise.all([quick(), own()]);
  if (Array.isArray(second)) return [...first, ...second];
  if (!first.length) throw second.error;
  return first;
}
