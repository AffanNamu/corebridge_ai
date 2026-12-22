import type { Mouth } from './pack.ts';

// The mouth of spoken words, from the letters. The device's voice says which word it is at; between the words the speed is
// estimated and corrected. English is spelled so differently from how it sounds that it has rules of its own; other
// languages are read letter by letter. The app does the same (apps/mobile/lib/core/avatar/speech.dart), and both are tested
// with the same sentences (scripts/avatars/shapes.json).

/** A mouth, how strongly it is made, and how long it lasts (1 is about 80 ms). */
type Sound = [Mouth | 'rest', number, number];
const SOUNDS: Record<string, Sound[]> = {
  // Vowels: cat, day, bed, see, sit, my, hot, go, cup, you, now, boy, a(bout), bird
  a: [['aa', 0.85, 1.3]], A: [['eh', 0.85, 1], ['ee', 0.6, 0.8]], e: [['eh', 0.75, 1.2]], E: [['ee', 0.8, 1.6]], i: [['ih', 0.85, 1.1]], I: [['aa', 0.9, 1.1], ['ee', 0.55, 0.8]],
  o: [['oh', 0.8, 1.3]], O: [['oh', 0.9, 1], ['oo', 0.75, 0.8]], u: [['ih', 1, 1.1]], U: [['oo', 0.9, 1.6]], W: [['aa', 0.9, 1], ['oo', 0.75, 0.8]], Y: [['oh', 0.85, 1], ['ee', 0.55, 0.8]],
  '@': [['ih', 0.55, 0.7]], R: [['oo', 0.45, 1.3]],
  // Consonants: lips together, lip at the teeth, s, sh, tongue at the teeth, th, back of the mouth, w, r
  M: [['mm', 1, 0.95]], F: [['ff', 1, 0.95]], S: [['ss', 0.75, 0.95]], H: [['oo', 0.6, 1]], T: [['ih', 0.45, 0.7]], D: [['ih', 0.65, 0.8]], K: [['ih', 0.5, 0.7]], w: [['oo', 0.9, 0.75]], r: [['oo', 0.45, 0.75]],
  // Silences: after a comma, after a sentence
  ',': [['rest', 1, 2.4]], '.': [['rest', 1, 4]],
  // Any other writing (Chinese, Hindi, Amharic ...): the mouth opens and closes with the syllables.
  0: [['aa', 0.7, 2.4]], 1: [['ee', 0.6, 2.4]], 2: [['oh', 0.75, 2.4]], 3: [['ih', 0.8, 2.4]],
};

// English: the first pattern that fits at a letter gives the sounds.
const RULES: [RegExp, string][] = ([
  ['^kn', 'T'], ['^wr', 'r'], ['^wh', 'w'], ['^ps', 'S'], ['tion|sion|cian', 'H@T'], ['ture', 'HR'], ['igh', 'I'], ['ought', 'oT'], ['ough', 'O'], ['augh', 'o'], ['eigh', 'A'], ['gh', ''],
  ['tch|ch|sh|dge', 'H'], ['th', 'D'], ['ph', 'F'], ['ck|ng', 'K'], ['qu', 'Kw'], ['mb$', 'M'], ['mm|bb|pp', 'M'], ['ff', 'F'], ['ss|zz', 'S'], ['ll|tt|dd|nn', 'T'], ['rr', 'r'], ['ould', 'uT'],
  ['ear', 'ER'], ['ee|ea|ie|ei|ey$', 'E'], ['ai|ay|ey', 'A'], ['oo|ew|ue|ui|eu', 'U'], ['ow$', 'O'], ['ou|ow', 'W'], ['oa', 'O'], ['oi|oy', 'Y'], ['au|aw|a(?=ll)', 'o'], ['er|ir|ur', 'R'],
  ['a(?=[^aeiouywx]e[sd]?$)', 'A'], ['i(?=[^aeiouywx]e[sd]?$|nd$|ld$)', 'I'], ['o(?=[^aeiouywx]e[sd]?$|ld)', 'O'], ['u(?=[^aeiouywx]e[sd]?$)', 'U'], ['e(?=[sd]?$)', ''], ['^y', 'T'], ['y$', 'E'],
  ['a', 'a'], ['e', 'e'], ['i|y', 'i'], ['o', 'o'], ['u', 'u'], ['[mbp]', 'M'], ['[fv]', 'F'], ['c(?=[eiy])', 'S'], ['[szx]', 'S'], ['j|g(?=[ey])', 'H'], ['[tdnl]', 'T'], ['[kgcq]', 'K'], ['w', 'w'], ['r', 'r'],
] as [string, string][]).map(([p, s]) => [new RegExp(p, 'y'), s]);
/** Common words that follow no rule. */
const WORDS = new Map('enough iTuF|rough ruF|tough TuF|laugh TaF|cough KoF|the D@|a @|i I|i\'m IM|i\'ll IT|you TU|your Tor|you\'re Tor|are ar|one wuT|once wuTS|to TU|do TU|two TU|who U|of uF|what wuT|was wuS|have aF|some SuM|come KuM|me ME|we wE|he E|she HE|be ME|been MiT|my MI|by MI|why wI|try TrI|they DA|so SO|go KO|no TO|how W|now TW|said SeT|does TuS|love TuF|give KiF|live TiF|hello eTO|there Der|their Der|where wer|were wR|work wRK|world wRTT|word wRT|people MEMT|know TO|own OT|other uDR|because MiKoS|today TUTA|great KrAT|want woTT|talk ToK|walk woK|okay OKA|hi I|any eTE|many MeTE|good KuT|look TuK|book MuK|don\'t TOT|won\'t wOT|yes TeS'.split('|').map((w) => w.split(' ') as [string, string]));
/** Small words are said lightly. */
const LIGHT = new Set('the a an of to and in is it for on at as or be was are with that this from but if'.split(' '));

const PAIRS: Record<string, string> = { oo: 'U', ou: 'U', ow: 'o', oa: 'o', ee: 'E', ea: 'E', ie: 'E', ei: 'e', ai: 'e', ay: 'e', au: 'o', aw: 'o', sh: 'H', ch: 'H', zh: 'H', th: 'T', ph: 'F', wh: 'w', qu: 'w', ck: 'K', ng: 'K', gh: 'K' };
const ONE: [string, string][] = [
  // Latin
  ['a', 'a'], ['e', 'e'], ['iy', 'E'], ['o', 'o'], ['uw', 'U'], ['mbp', 'M'], ['fv', 'F'], ['tdnl', 'T'], ['szcx', 'S'], ['jr', 'H'], ['kgqh', 'K'],
  // Cyrillic and Greek
  ['аяα', 'a'], ['еэєεη', 'e'], ['иіїыйιυ', 'E'], ['оёоωό', 'o'], ['уюў', 'U'], ['мбпμβπ', 'M'], ['вфφ', 'F'], ['тднлτδνλθ', 'T'], ['сзцσςζξ', 'S'], ['шщжчрρ', 'H'], ['кгхґκγχ', 'K'],
  // Arabic letters (also Hausa Ajami, Persian, Urdu)
  ['اآأعىة', 'a'], ['إيیېئ', 'E'], ['وؤۆۇ', 'U'], ['مبپ', 'M'], ['فڤ', 'F'], ['تدنلطضظثذ', 'T'], ['سزصژ', 'S'], ['شجچر', 'H'], ['كکقگغخحهء', 'K'],
  // Adlam (Fulfulde): small letters, as after toLowerCase
  ['𞤢', 'a'], ['𞤫', 'e'], ['𞤭𞤴', 'E'], ['𞤮', 'o'], ['𞤵𞤱', 'U'], ['𞤥𞤦𞤨𞤩', 'M'], ['𞤬', 'F'], ['𞤣𞤤𞤲𞤼𞤯', 'T'], ['𞤧', 'S'], ['𞤪𞤶𞤷', 'H'], ['𞤳𞤺𞤸𞤹𞤻', 'K'],
  // Letters of Hausa, Fulfulde, Yoruba and Igbo that are not a plain letter with a mark
  ['ɗ', 'T'], ['ɓ', 'M'], ['ƙɣŋ', 'K'], ['ƴ', 'E'], ['ɔ', 'o'], ['ɛə', 'e'],
];
const LETTERS = new Map<string, string>(ONE.flatMap(([all, sound]) => [...all].map((c) => [c, sound] as const)));

/** `at` counts characters (as string positions). */
export interface Beat { at: number; mouth: Mouth | 'rest'; size: number; long: number }

/** The mouths over a text. */
export function beatsOf(text: string, lang = ''): Beat[] {
  const beats: Beat[] = [];
  let before = '';
  const add = (at: number, sound: string, light = 1) => {
    if (sound === before) return;
    before = sound;
    for (const [mouth, size, long] of SOUNDS[sound]!) beats.push({ at, mouth, size: Math.round(size * light * 100) / 100, long });
  };
  const low = text.toLowerCase();
  // A letter whose small form has another length would shift everything behind it.
  const t = low.length === text.length ? low : text;
  const english = /^en\b/.test(lang);
  for (let at = 0; at < t.length;) {
    if (english && /[a-z]/.test(t[at]!)) {
      const word = /^[a-z]+(['’][a-z]+)?/.exec(t.slice(at))![0], plain = word.replace('’', "'");
      const light = LIGHT.has(plain) ? 0.8 : 1, known = WORDS.get(plain);
      if (known) [...known].forEach((sound, k) => add(at + Math.floor((k * word.length) / known.length), sound, light));
      else for (let k = 0; k < plain.length;) {
        let step = 1;
        for (const [rule, sounds] of RULES) {
          rule.lastIndex = k;
          const hit = rule.exec(plain);
          if (!hit) continue;
          for (const sound of sounds) add(at + k, sound, light);
          step = hit[0].length;
          break;
        }
        k += step;
      }
      at += word.length;
      continue;
    }
    const c = String.fromCodePoint(t.codePointAt(at)!);
    const pair = PAIRS[t.slice(at, at + 2)];
    if (pair) { add(at, pair); at += 2; continue; }
    const base = c.normalize('NFD')[0]!;
    const known = LETTERS.get(c) ?? LETTERS.get(base) ?? LETTERS.get(String.fromCodePoint(base.codePointAt(0)!));
    if (known) add(at, known);
    else if (/\p{L}|\p{N}/u.test(c)) add(at, String(c.codePointAt(0)! % 4));
    // Between words the mouth stays nearly as it is; only a stop closes it.
    else if (/[,;:，、،؛]/u.test(c)) add(at, ',');
    else if (/[.!?…。！？؟।]/u.test(c)) add(at, '.');
    at += c.length;
  }
  return beats;
}

/** How much of every mouth is seen. What is missing to 1 is the resting mouth. */
export type Mouths = Partial<Record<Mouth, number>>;
const soft = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
/** Sounds a second of a usual voice, and half the time the mouth takes from one to the next. */
const USUAL = 12.5, HALF = 0.38;

/** Where the voice is in one sentence, and the mouth that belongs to it. Times are in milliseconds. */
export class Track {
  readonly beats: Beat[];
  /** When each sound begins, in sounds; and the end. */
  private starts: number[] = [];
  readonly length: number;
  private from: number;
  private at = 0;

  constructor(readonly text: string, now: number, public speed = USUAL, lang = '') {
    this.beats = beatsOf(text, lang);
    let sum = 0;
    for (const b of this.beats) { this.starts.push(sum); sum += b.long; }
    this.length = sum;
    this.from = now;
  }

  position(now: number): number { return Math.max(0, Math.min(this.length, this.at + ((now - this.from) / 1000) * this.speed)); }
  /** 0 at the beginning, 1 at the end. */
  part(now: number): number { return this.length ? this.position(now) / this.length : 1; }

  /** The voice begins the word at this character. */
  word(char: number, now: number): void {
    const k = this.beats.findIndex((b) => b.at >= char), at = k < 0 ? this.length : this.starts[k]!;
    const passed = (now - this.from) / 1000;
    if (at > this.at && passed > 0.15) this.speed += (Math.min(26, Math.max(5, (at - this.at) / passed)) - this.speed) * 0.35;
    this.at = at;
    this.from = now;
  }

  done(now: number): boolean { return this.position(now) >= this.length; }

  mouths(now: number): Mouths {
    // The lips are a little ahead of the sound, as in people.
    const p = this.position(now + 45), out: Mouths = {};
    if (p >= this.length) return out;
    for (let k = 0; k < this.beats.length; k++) {
      const { mouth, size, long } = this.beats[k]!, from = this.starts[k]!;
      if (from - HALF > p) break;
      if (mouth === 'rest' || from + long + HALF <= p) continue;
      const w = soft((p - from + HALF) / (2 * HALF)) * (1 - soft((p - from - long + HALF) / (2 * HALF))) * size;
      if (w > 0) out[mouth] = (out[mouth] ?? 0) + w;
    }
    return out;
  }
}
