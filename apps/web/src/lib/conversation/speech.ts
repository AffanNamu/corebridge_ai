import { CLOSED, MouthCurve, type MouthPlace } from './mouth.ts';

// The sounds of spoken words, from the letters. The device's voice says which word it is at; between the words the speed is
// estimated and corrected. English is spelled so differently from how it sounds that it has rules of its own; other
// languages are read letter by letter. The app does the same (apps/mobile/lib/core/avatar/speech.dart), and both are tested
// with the same sentences (scripts/avatars/shapes.json).

/** A sound (KINDS in mouth-data.ts), and how long it lasts (1 is about 80 ms). */
type Sound = [string, number];
const SOUNDS: Record<string, Sound[]> = {
  // Vowels: cat, day, bed, see, sit, my, hot, go, cup, you, now, boy, a(bout), bird
  a: [['æ', 1.3]], A: [['A', 1.8]], e: [['ɛ', 1.2]], E: [['i', 1.6]], i: [['ɪ', 1.1]], I: [['I', 1.9]], o: [['ɔ', 1.3]], O: [['O', 1.8]], u: [['ʌ', 1.1]], U: [['u', 1.6]], W: [['W', 1.8]], Y: [['Y', 1.8]], '@': [['ə', 0.7]], R: [['ɜ', 1.3]],
  // Consonants: lips together, lip at the teeth, s, sh, tongue at the teeth, th, back of the mouth, w, r
  M: [['m', 0.95]], F: [['f', 0.95]], S: [['s', 0.95]], H: [['ʃ', 1]], T: [['t', 0.7]], D: [['ð', 0.8]], K: [['k', 0.7]], w: [['w', 0.75]], r: [['ɹ', 0.75]],
  // Silences: after a comma, after a sentence
  ',': [[' ', 2.4]], '.': [[' ', 4]],
  // Any other writing (Chinese, Hindi, Amharic ...): the mouth opens and closes with the syllables.
  0: [['t', 0.7], ['ɑ', 1.7]], 1: [['s', 0.7], ['i', 1.7]], 2: [['k', 0.7], ['O', 1.7]], 3: [['t', 0.7], ['ɛ', 1.7]],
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

/** `at` counts characters (as string positions); `size` is the loudness of a vowel (1 is usual), and a space is a pause. */
export interface Beat { at: number; sound: string; size: number; long: number }

/** The sounds of a text. */
export function beatsOf(text: string, lang = ''): Beat[] {
  const beats: Beat[] = [];
  let before = '';
  const add = (at: number, sound: string, light = 1) => {
    if (sound === before) return;
    before = sound;
    for (const [kind, long] of SOUNDS[sound]!) beats.push({ at, sound: kind, size: light, long });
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

/** Sounds a second of a usual voice, and how long the mouth still moves after the last one. */
const USUAL = 12.5, AFTER = 3.5;

/** Where the voice is in one sentence, and the mouth that belongs to it. Times are in milliseconds. */
export class Track {
  readonly beats: Beat[];
  /** When each sound begins, in sounds; and the end. */
  private starts: number[] = [];
  readonly length: number;
  private from: number;
  private at = 0;
  private curve: MouthCurve | undefined;

  constructor(readonly text: string, now: number, public speed = USUAL, lang = '') {
    this.beats = beatsOf(text, lang);
    let sum = 0;
    for (const b of this.beats) { this.starts.push(sum); sum += b.long; }
    this.length = sum;
    this.from = now;
  }

  private place(now: number): number { return this.at + ((now - this.from) / 1000) * this.speed; }
  position(now: number): number { return Math.max(0, Math.min(this.length, this.place(now))); }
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

  /** The mouth of this moment. The sounds make it, not the letters: it is on its way to the next one, as in people. */
  mouth(now: number): MouthPlace {
    const p = this.place(now);
    return this.beats.length && p < this.length + AFTER ? (this.curve ??= new MouthCurve(this.beats)).at(Math.max(-2, p)) : CLOSED;
  }
  /** The mouth has nothing more to do. */
  still(now: number): boolean { return this.place(now) >= this.length + AFTER; }
}
