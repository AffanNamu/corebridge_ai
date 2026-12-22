// Play mode (docs/VISUAL_INTELLIGENCE.md): which parts of the photo an answer talks about, and where in the spoken text, so
// that the apps can cut the photo into close-ups and move to each part while the answer is read aloud. Worked out from the
// words each time, without a model: a corrected or deleted mark changes it at once.

import { speechText } from '../voice.ts';

export interface SpokenPart {
  /** The mark's id. */
  mark: string;
  /** Where it is first named, in thousandths of the spoken text. */
  at: number;
}

interface Mark { id: string; image_id: string; label: string; status: string }
interface Turn { role: string; text: string; image_ids?: string[] | null }

const MAX_PARTS = 6;
/** Words that say how a part looks or where it is, not which part it is. */
const PLAIN = new Set(('burnt burned broken cracked damaged loose small large black white green brown yellow round metal possible likely missing corroded swollen ' +
  'upper lower right front above below under between their there these those which where point points place parts board photo picture').split(' '));

/** The words of a label that can name the part: codes such as C3 or TP1, and longer words. */
const names = (label: string) => [...new Set(label.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])]
  .filter((w) => (/\p{L}/u.test(w) && /\d/.test(w)) || (w.length >= 5 && !PLAIN.has(w)));

function named(text: string, marks: Mark[]): SpokenPart[] {
  const spoken = speechText(text).toLowerCase();
  if (!spoken) return [];
  const own = marks.map((m) => names(m.label));
  const words = [...spoken.matchAll(/[\p{L}\p{N}]+/gu)];
  return marks.flatMap((m, i) => {
    // A word two marks share ("resistor") names neither.
    const mine = own[i].filter((w) => own.every((o, k) => k === i || !o.includes(w)));
    const hit = words.find((w) => mine.includes(w[0]));
    return hit ? [{ mark: m.id, at: Math.round(hit.index / spoken.length * 1000) }] : [];
  }).sort((a, b) => a.at - b.at).slice(0, MAX_PARTS);
}

/** For every message: the parts ARO names in it. The newest photo sent before the answer counts first. */
export function spokenParts(turns: Turn[], annotations: Mark[]): SpokenPart[][] {
  const marks = annotations.filter((a) => a.status !== 'rejected');
  const seen: string[] = [];
  return turns.map((t) => {
    if (t.role === 'user') {
      for (const id of t.image_ids ?? []) {
        if (seen.includes(id)) seen.splice(seen.indexOf(id), 1);
        seen.unshift(id);
      }
      return [];
    }
    for (const id of seen) {
      const found = named(t.text, marks.filter((m) => m.image_id === id));
      if (found.length) return found;
    }
    return [];
  });
}
