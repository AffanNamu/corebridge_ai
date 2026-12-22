// Mouth shapes for spoken words, from the letters. The device's voice says which word it is at; between the words the
// speed is estimated and corrected. The app does the same (apps/mobile/lib/core/avatar/speech.dart), and both are tested
// with the same words (scripts/avatars/shapes.json). No imports, so the tests can load it anywhere.

export interface Shape { jaw: number; wide: number; round: number; press: number; bite: number }
const S = (jaw: number, wide = 0, round = 0, press = 0, bite = 0): Shape => ({ jaw, wide, round, press, bite });
export const REST: Shape = S(0);

const A = S(0.72, 0.12), E = S(0.42, 0.42), I = S(0.24, 0.62), O = S(0.5, 0, 0.6), U = S(0.22, 0, 0.9);
const LIPS = S(0, 0, 0, 1), TEETH = S(0.1, 0, 0, 0, 0.9), TONGUE = S(0.2, 0.1), HISS = S(0.1, 0.34), BACK = S(0.3), HUSH = S(0.16, 0, 0.45);

const PAIRS: Record<string, Shape> = { oo: U, ou: U, ow: O, oa: O, ee: I, ea: I, ie: I, ei: E, ai: E, ay: E, au: O, aw: O, sh: HUSH, ch: HUSH, zh: HUSH, th: TONGUE, ph: TEETH, wh: U, qu: U, ck: BACK, ng: BACK, gh: BACK };
const ONE: [string, Shape][] = [
  // Latin
  ['a', A], ['e', E], ['iy', I], ['o', O], ['uw', U], ['mbp', LIPS], ['fv', TEETH], ['tdnl', TONGUE], ['szcx', HISS], ['jr', HUSH], ['kgqh', BACK],
  // Cyrillic and Greek
  ['аяα', A], ['еэєεη', E], ['иіїыйιυ', I], ['оёоωό', O], ['уюў', U], ['мбпμβπ', LIPS], ['вфφ', TEETH], ['тднлτδνλθ', TONGUE], ['сзцσςζξ', HISS], ['шщжчрρ', HUSH], ['кгхґκγχ', BACK],
  // Arabic letters (also Hausa Ajami, Persian, Urdu)
  ['اآأعىة', A], ['إيیېئ', I], ['وؤۆۇ', U], ['مبپ', LIPS], ['فڤ', TEETH], ['تدنلطضظثذ', TONGUE], ['سزصژ', HISS], ['شجچر', HUSH], ['كکقگغخحهء', BACK],
  // Adlam (Fulfulde): small letters, as after toLowerCase
  ['𞤢', A], ['𞤫', E], ['𞤭𞤴', I], ['𞤮', O], ['𞤵𞤱', U], ['𞤥𞤦𞤨𞤩', LIPS], ['𞤬', TEETH], ['𞤣𞤤𞤲𞤼𞤯', TONGUE], ['𞤧', HISS], ['𞤪𞤶𞤷', HUSH], ['𞤳𞤺𞤸𞤹𞤻', BACK],
  // Letters of Hausa, Fulfulde, Yoruba and Igbo that are not a plain letter with a mark
  ['ɗ', TONGUE], ['ɓ', LIPS], ['ƙɣŋ', BACK], ['ƴ', I], ['ɔ', O], ['ɛə', E],
];
const LETTERS = new Map<string, Shape>(ONE.flatMap(([all, shape]) => [...all].map((c) => [c, shape] as const)));
/** Any other writing (Chinese, Hindi, Amharic ...): the mouth opens and closes with the syllables. */
const OTHER = [S(0.6, 0.15), S(0.2, 0.3), S(0.42, 0, 0.5), S(0.12, 0.1)];

export interface Beat { at: number; shape: Shape }

/** The mouth's shapes over a text; `at` counts characters (as string positions). */
export function beatsOf(text: string): Beat[] {
  const beats: Beat[] = [];
  const add = (at: number, shape: Shape) => { if (beats[beats.length - 1]?.shape !== shape) beats.push({ at, shape }); };
  const low = text.toLowerCase();
  // A letter whose small form has another length would shift everything behind it.
  const t = low.length === text.length ? low : text;
  for (let at = 0; at < t.length;) {
    const c = String.fromCodePoint(t.codePointAt(at)!);
    const pair = PAIRS[t.slice(at, at + 2)];
    if (pair) { add(at, pair); at += 2; continue; }
    const base = c.normalize('NFD')[0]!;
    const known = LETTERS.get(c) ?? LETTERS.get(base) ?? LETTERS.get(String.fromCodePoint(base.codePointAt(0)!));
    if (known) add(at, known);
    else if (/\p{L}|\p{N}/u.test(c)) add(at, OTHER[c.codePointAt(0)! % OTHER.length]!);
    // Between words the mouth stays nearly as it is; only a stop closes it.
    else if (/[.,;:!?…。，、？！؟،؛।]/u.test(c)) add(at, REST);
    at += c.length;
  }
  return beats;
}

/** Characters a second of a usual voice. One character of Chinese or Korean is a whole syllable. */
export function usualSpeed(text: string): number {
  const dense = text.match(/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/g)?.length ?? 0;
  return dense > text.length / 3 ? 4.6 : 14.5;
}

const mix = (a: Shape, b: Shape, k: number): Shape => {
  const m = (x: number, y: number) => x + (y - x) * k;
  return S(m(a.jaw, b.jaw), m(a.wide, b.wide), m(a.round, b.round), m(a.press, b.press), m(a.bite, b.bite));
};

/** Where the voice is in one sentence, and the mouth that belongs to it. Times are in milliseconds. */
export class Track {
  readonly beats: Beat[];
  private from: number;
  private at = 0;

  constructor(readonly text: string, now: number, public speed = usualSpeed(text)) {
    this.beats = beatsOf(text);
    this.from = now;
  }

  position(now: number): number { return Math.max(0, Math.min(this.text.length, this.at + ((now - this.from) / 1000) * this.speed)); }

  /** The voice begins the word at this character. */
  word(char: number, now: number): void {
    const passed = (now - this.from) / 1000;
    if (char > this.at && passed > 0.15) this.speed += (Math.min(40, Math.max(2, (char - this.at) / passed)) - this.speed) * 0.35;
    this.at = char;
    this.from = now;
  }

  done(now: number): boolean { return this.position(now) >= this.text.length; }

  shape(now: number): Shape {
    // The lips are a little ahead of the sound, as in people.
    const p = this.position(now + 40);
    if (p >= this.text.length) return REST;
    let k = 0;
    while (k + 1 < this.beats.length && this.beats[k + 1]!.at <= p) k++;
    const here = this.beats[k], next = this.beats[k + 1];
    if (!here || here.at > p) return REST;
    if (!next) return here.shape;
    const part = (p - here.at) / Math.max(1, next.at - here.at);
    return part < 0.5 ? here.shape : mix(here.shape, next.shape, (part - 0.5) * 2);
  }
}
