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
