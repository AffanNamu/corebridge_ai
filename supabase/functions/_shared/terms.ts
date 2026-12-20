// Terms a user must accept before an engine runs for them (docs/legal/). ARO 3D's terms carry the use restrictions of the
// Tencent community licences inside TripoSG, which must be passed on to users (docs/ARO_3D.md, "Licence duties").
//
// The texts come from legal_texts.ts, generated from docs/legal/ by scripts/build_legal_texts.ts. A new version (a new date
// on the "Version:" line) has to be accepted again.

import type { Db } from './db.ts';
import { LEGAL_TEXTS } from './legal_texts.ts';

export type LegalDocId = keyof typeof LEGAL_TEXTS;

/** Engines that need terms accepted first, and which document. */
export const ENGINE_TERMS: Record<string, LegalDocId> = { '3d.from_image': 'aro-3d' };

/** Documents a user can accept. The licence is published with the ARO 3D terms and the privacy policy is only read, not accepted. */
export const ACCEPTABLE = new Set<LegalDocId>(['aro-3d', 'aro-ai-terms']);

export function legalDoc(id: unknown) {
  return typeof id === 'string' && Object.hasOwn(LEGAL_TEXTS, id) ? { id: id as LegalDocId, ...LEGAL_TEXTS[id as LegalDocId] } : null;
}

export interface TermsNeeded {
  error: string;
  code: 'terms_required';
  doc: LegalDocId;
  version: string;
  title: string;
}

/** Null when the user may run these engines, else what they must accept first (the first missing document). */
export async function termsNeeded(db: Db, uid: string, engines: string[]): Promise<TermsNeeded | null> {
  const docs = [...new Set(engines.map((e) => ENGINE_TERMS[e]).filter(Boolean))];
  for (const doc of docs) {
    const { version, title } = LEGAL_TEXTS[doc];
    if (!(await db.rpc<boolean>('aro_terms_accepted', { p_user: uid, p_doc: doc, p_version: version }))) {
      return { error: `Please read and accept the ${title} first.`, code: 'terms_required', doc, version, title };
    }
  }
  return null;
}

/** The ARO AI terms (18 and older only). Everyone must accept the current version before using the service. */
export const SERVICE_TERMS: LegalDocId = 'aro-ai-terms';

const acceptedCache = new Map<string, number>();
const CACHE_MS = 10 * 60_000;

/**
 * Null when the user has accepted the current ARO AI terms (which confirm they are 18 or older), else a 403 body.
 * Positive answers are kept for ten minutes per worker. A database error lets the request through, so an outage of the
 * terms table does not stop every chat; the app and web also ask before use.
 */
export async function serviceTermsNeeded(db: Db, uid: string): Promise<TermsNeeded | null> {
  const { version, title } = LEGAL_TEXTS[SERVICE_TERMS];
  const key = `${uid}|${version}`;
  const at = acceptedCache.get(key);
  if (at && Date.now() - at < CACHE_MS) return null;
  let ok: boolean;
  try {
    ok = (await db.rpc<boolean>('aro_terms_accepted', { p_user: uid, p_doc: SERVICE_TERMS, p_version: version })) === true;
  } catch (e) {
    console.error('terms check failed:', e instanceof Error ? e.message : e);
    return null;
  }
  if (!ok) {
    return { error: `ARO AI is for people 18 and older. Please read and accept the ${title} first.`, code: 'terms_required', doc: SERVICE_TERMS, version, title };
  }
  if (acceptedCache.size > 5000) acceptedCache.clear();
  acceptedCache.set(key, Date.now());
  return null;
}
