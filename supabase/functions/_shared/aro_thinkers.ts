// Which of ARO's own models think in a conversation (ARO Vision, ARO Live, Live Conversations).

import { aroEndpoints, resolveAro } from './aro.ts';
import type { Db } from './db.ts';
import { type Authorization, authorize } from './entitlements.ts';
import { withoutUnfundedRunpod } from './gpu_status.ts';
import type { Endpoint } from './llm/types.ts';
import { DEFAULT_DAILY } from './vision/gateway.ts';

/**
 * ARO's own models for this turn. The stronger one (ARO Vision's model, which also reasons in text) only when the work
 * needs it, inside the user's ARO Vision allowance; a message whose photo it has just read isn't counted twice.
 */
export async function aroThinkers(
  db: Db, uid: string, admin: boolean, env: (name: string) => string | undefined, fetchImpl: typeof fetch | undefined, strong: boolean, counted: boolean, message: string,
  paid: { model: string; via?: string }[],
): Promise<Endpoint[]> {
  const out: Endpoint[] = [];
  if (strong) {
    try {
      let ok = counted || admin;
      let served = 'aro-vision';
      if (!ok) {
        const cap = Number(env('ARO_VISION_DAILY') ?? '') || DEFAULT_DAILY;
        const look = await authorize(db, uid, 'aro-vision', false);
        served = look.model?.served_name ?? served;
        if (look.allowed && look.via !== 'credits' && !(look.limit == null && (look.used ?? 0) >= cap)) {
          const auth: Authorization = await authorize(db, uid, 'aro-vision');
          ok = auth.allowed;
          if (ok) paid.push({ model: 'aro-vision', via: auth.via });
        }
      }
      if (ok) out.push(...(await withoutUnfundedRunpod(aroEndpoints('vision', served, env), env, fetchImpl)).endpoints);
    } catch { /* ARO 1.5 answers */ }
  }
  // Also behind the stronger one, so a server that is down doesn't stop the work.
  try {
    const aro = await resolveAro(db, uid, 'aro-1.5', [{ role: 'user', content: message || 'Look at the photo.' }], env, admin);
    paid.push({ model: aro.aroModel, via: aro.authorization.via });
    out.push(...aro.endpoints);
  } catch (err) {
    if (!out.length) throw err;
  }
  return out;
}
