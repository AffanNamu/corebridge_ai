// Telling the user's voice from ARO's own (docs/VISUAL_INTELLIGENCE.md, "Talking over ARO"). The microphone stays on while
// ARO speaks, so the browser also writes down ARO's words from the loudspeaker. ARO knows what it is saying: words that
// follow its own text are its echo, the others are the user's. The same rules as the app
// (apps/mobile/lib/core/services/talk_over.dart); both pass apps/mobile/test/fixtures/talk_over.json.

/** What the user said over ARO. `sure`: certainly them, not a misheard word of ARO's. `stop`: they only asked ARO to be quiet.
 *  `from`: the place of their first word in what was heard. `last`: ARO said nothing after it. `own`: how many words were theirs. */
export interface Over { text: string; sure: boolean; stop: boolean; from: number; last: boolean; own: number }

const PACKED = /[\u0E00-\u0EFF\u1000-\u109F\u1780-\u17FF\u3040-\u30FF\u3400-\u9FFF]/; // scripts without spaces
const plain = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]/gu, '');
const list = (s: string) => new Set(s.split(' '));

/** Sounds somebody makes while listening. They don't mean "stop". */
const NODS = list('uh um umm uhh ah oh ooh hm hmm mm mmm mhm mmhm mmhmm uhhuh yeah yes yep ya ok okay right sure wow nice cool ehen eh oui si sí ja sim eyh toh to');
const STOPS = list('stop wait hold pause quiet enough aro abeg dakata jira bari arrête arrete attends espera basta alto pare halt warte subiri');
const SMALL = list('on it up a minute second moment please now there talking first hey one just be that s me small un peu momento dan');
const NUMBERS = list('zero one two three four five six seven eight nine ten point percent hundred thousand');

const split = (s: string): string[] => s.split(/\s+/).flatMap((w) => (PACKED.test(w) ? [...w].filter((c) => plain(c)) : plain(w) ? [w] : []));

/** How many letters differ, up to 3. */
function far(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return 3;
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1), row[j]! + 1, next[j - 1]! + 1));
    row = next;
  }
  return Math.min(row[b.length]!, 3);
}

function same(a: string, b: string): boolean {
  if (a === b) return true;
  const n = Math.min(a.length, b.length);
  return n >= 4 && (far(a, b) <= (n >= 7 ? 2 : 1) || a.startsWith(b) || b.startsWith(a));
}

/** Only sounds of listening ("mm-hmm", "okay"): nobody wants to say anything. */
export const onlyNods = (heard: string): boolean => split(heard).every((w) => NODS.has(plain(w)));

/** Only "stop", "wait a minute": ARO is quiet and listens, and has nothing to answer. */
export function onlyStop(heard: string): boolean {
  const words = split(heard).map(plain);
  return words.some((w) => STOPS.has(w)) && words.every((w) => STOPS.has(w) || SMALL.has(w) || NODS.has(w));
}

/** How many words there are, as wordsFrom counts them. */
export const countWords = (heard: string): number => split(heard).length;
/** Everything from word `from` on. */
export const wordsFrom = (heard: string, from: number): string => split(heard).slice(from).join(PACKED.test(heard) ? '' : ' ');

/** For every word: ARO's (true), somebody else's (false), or not worth anything (null). */
function whose(raw: string[], aloud: string): (boolean | null)[] {
  const said = split(aloud).map(plain), joined = said.join('');
  let at = 0;
  return raw.map((word) => {
    const w = plain(word);
    let found = -1;
    for (let j = 0; j < said.length; j++) {
      // Small words are everywhere: they only count near the place where ARO is.
      if (w.length < 4 && (j < at - 3 || j > at + 10)) continue;
      if (same(w, said[j]!) && (found < 0 || Math.abs(j - at) < Math.abs(found - at))) found = j;
    }
    if (found >= 0) { at = found + 1; return true; }
    if (w.length >= 5 && joined.includes(w)) return true; // two of ARO's words written as one
    return NODS.has(w) || NUMBERS.has(w) || /\d/.test(w) ? null : false;
  });
}

/** What came after ARO's last word, "yes" included: the answer to a question ARO has just asked. Empty when there is none. */
export function afterwards(heard: string, aloud: string): { text: string; from: number } {
  const from = whose(split(heard), aloud).lastIndexOf(true) + 1;
  return { text: wordsFrom(heard, from), from };
}

/** The user's own words in `heard`, while ARO was saying `aloud`; null while there are none. */
export function talkedOver(heard: string, aloud: string): Over | null {
  const raw = split(heard), of = whose(raw, aloud), packed = PACKED.test(heard);
  // The last group of foreign words; three of ARO's own words in a row end a group.
  let start = -1, end = -1, foreign = 0, echo = 0, stop = false;
  raw.forEach((word, i) => {
    if (of[i] === true) echo++;
    else if (of[i] === false) {
      if (start < 0 || echo >= 3) { start = i; foreign = 0; stop = false; }
      foreign++;
      stop ||= STOPS.has(plain(word));
      echo = 0;
      end = i;
    }
  });
  if (start < 0 || !(stop || foreign >= (packed ? 4 : 2))) return null;
  // A few common words after the last foreign one still belong to the user ("what is that").
  const text = raw.slice(start, (echo >= 3 ? end : raw.length - 1) + 1).join(packed ? '' : ' ');
  const own = of.filter((w) => w === true).length;
  return { text, sure: stop || own < 3 || foreign >= (packed ? 8 : 4), stop: onlyStop(text), from: start, last: of.at(-1) !== true, own: foreign };
}
