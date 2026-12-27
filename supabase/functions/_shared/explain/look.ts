// How a film looks (docs/DESIGN_VISUALIZATION.md): any background, any colours, blocks or real-looking parts, slower or faster.
// `readLook` understands ordinary requests without a model, so a change of look is immediate and free; other words and other
// languages go to the model, which fills in the same fields. `paint` works out every colour the player needs from it and keeps
// words readable, whatever was asked for.
import { readTape, TAPES, type Tape } from '../video/tape.ts';
import type { PartKind, PartSpec } from './scene.ts';

export type Shape = 'block' | 'chip' | 'round' | 'gear' | 'passive' | 'diode' | 'connector' | 'coil' | 'battery' | 'panel' | 'screen' | 'module';
export const SHAPES: Shape[] = ['block', 'chip', 'round', 'gear', 'passive', 'diode', 'connector', 'coil', 'battery', 'panel', 'screen', 'module'];
export const PATTERNS = ['plain', 'glow', 'gradient', 'grid', 'dots', 'stars', 'circuit'] as const;
export type Pattern = typeof PATTERNS[number];
export const FINISHES = ['blocks', 'real', 'lines', 'glass', 'neon'] as const;
export type Finish = typeof FINISHES[number];
export const PACES = ['slow', 'normal', 'fast'] as const;

/** Colours are #RRGGBB. What is left out stays as ARO draws it. */
export interface FilmLook {
  theme?: 'dark' | 'light'; background?: string; background2?: string; pattern?: Pattern; board?: string; wires?: string; parts?: string;
  finish?: Finish; pace?: typeof PACES[number]; text?: 'normal' | 'large'; view?: 'flat' | 'depth';
  /** As it comes back from an old video tape ('none' in a change: no longer). */
  tape?: Tape | 'none';
  /** By part id. */
  colors?: Record<string, string>; shapes?: Record<string, Shape>;
  /** Nobody asked: one of ARO's own grounds, for day and night (`ownLook`). */
  tint?: number;
  /** In a change only: a whole new style, so the colours there were go. */
  fresh?: true;
}

// ------------------------------------------------------------------------------------------------------------------- colours

const NAMES: Record<string, string> = {
  black: '#0A0A0C', white: '#FFFFFF', grey: '#7A828A', gray: '#7A828A', silver: '#C3C9CF', charcoal: '#23272C', red: '#D3302F', crimson: '#B3152F', maroon: '#6E1423', burgundy: '#6B1530', pink: '#EC6FA6', magenta: '#C2268F',
  purple: '#7A3FC0', violet: '#7C4DDB', lilac: '#B79BE0', lavender: '#C9BCEB', indigo: '#3F3DA8', blue: '#1F66D0', navy: '#0E1F45', teal: '#0F766E', turquoise: '#23B5AC', cyan: '#19AFCF', green: '#1E8E4A', lime: '#8CCB2E', mint: '#A5E0C2',
  olive: '#6B7327', yellow: '#F2C51B', gold: '#D4A32E', golden: '#D4A32E', amber: '#E79A17', orange: '#EB7A1C', copper: '#B96A3A', bronze: '#99682F', brown: '#6E4526', tan: '#C6A47B', beige: '#EADFC8', cream: '#F8F1DE', ivory: '#FBF7EA',
};
const TWO: Record<string, string> = { 'sky blue': '#8CC8F0', 'royal blue': '#2548B8', 'midnight blue': '#101A3C', 'forest green': '#1B5B33', 'emerald green': '#128A5B', 'off white': '#F6F5F0', 'hot pink': '#F0418F', 'army green': '#4F5B2C', 'lemon green': '#A8D62F', 'wine red': '#6B1530' };
const TONE = '(?:(?:very |really |deep |a bit |little )?(?:dark|darker|light|lighter|bright|pale|soft|deep) )?';
const COLOUR = `(?:#[0-9a-f]{6}\\b|#[0-9a-f]{3}\\b|${TONE}(?:${Object.keys(TWO).join('|')}|${Object.keys(NAMES).join('|')})\\b)`.replaceAll('sky blue', 'sky[- ]?blue').replaceAll('off white', 'off[- ]?white');

const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hex = (c: number[]) => `#${c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')}`.toUpperCase();
export const mix = (a: string, b: string, k: number) => { const y = rgb(b); return hex(rgb(a).map((v, i) => v + (y[i] - v) * k)); };
const light = (h: string) => { const [r, g, b] = rgb(h).map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
/** 1 to 21, as WCAG counts it. */
export const contrast = (a: string, b: string) => { const x = light(a), y = light(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

export function readColour(s: unknown): string | null {
  const t = String(s ?? '').toLowerCase().replace(/[-\s]+/g, ' ').trim();
  if (/^#[0-9a-f]{6}$/.test(t)) return t.toUpperCase();
  if (/^#[0-9a-f]{3}$/.test(t)) return `#${[...t.slice(1)].map((c) => c + c).join('')}`.toUpperCase();
  const whole = TWO[t.replace('skyblue', 'sky blue').replace('offwhite', 'off white')];
  if (whole) return whole;
  const m = t.match(/^(?:(?:very|really|deep|a bit|little) )?(dark|darker|light|lighter|bright|pale|soft|deep) (.+)$/), base = m ? readColour(m[2]) : NAMES[t] ?? null;
  if (!m || !base) return base;
  return /dark|deep/.test(m[1]) ? mix(base, '#000000', 0.45) : /bright/.test(m[1]) ? mix(base, '#FFFFFF', 0.18) : mix(base, '#FFFFFF', 0.55);
}

// --------------------------------------------------------------------------------------------------------------- the request

const BACK = '(?:background|back ?ground|backdrop|back drop|wallpaper)(?: colou?r)?', BOARD = '(?:(?:circuit |pcb |mother ?|ground )?(?:boards?|plate)|pcbs?)(?: colou?r)?', WIRES = '(?:wires?|tracks?|traces?|cables?|connections?|connecting lines|arrows)(?: colou?r)?',
  PARTS = '(?:chips?|ics?|parts?|blocks?|boxes|components?)(?: colou?r)?';
const BE = '(?: ?(?:to be|should be|must be|to|in|into|as|is|be|:|=))?(?: (?:a|an|the))?(?: colou?r(?: of)?)?';
const LOOKS: [RegExp, FilmLook][] = [
  [/\b(?:blue ?print)(?: (?:style|look|drawing|background))*\b/, { background: '#0F3B7A', pattern: 'grid', finish: 'lines', board: '#0F3B7A', wires: '#BFD9FF', fresh: true }],
  [/\b(?:neon|cyber ?punk|glowing|futuristic)(?: (?:style|look|lights?|lines|colou?rs))*\b/, { background: '#07060F', pattern: 'grid', finish: 'neon', board: '#0D0B1C', fresh: true }],
  [/\b(?:white ?paper|on paper|paper|text ?book|magazine)(?: (?:style|look|background))*\b/, { background: '#FAF9F5', pattern: 'dots', finish: 'blocks', fresh: true }],
  [/\b(?:original|default|standard|first|aro'?s? (?:own )?)(?: (?:style|look|colou?rs|design))+\b|\b(?:reset|undo) (?:the |all )?(?:style|look|colou?rs|changes)\b/, { finish: 'blocks', fresh: true }],
  [/\b(?:outlines?|line drawing|line art|sketch(?:ed)?|only lines|wire ?frame)(?: (?:style|look|only))*\b/, { finish: 'lines' }],
  [/\b(?:glass|transparent|see[- ]through)(?: (?:style|look|parts|chips|blocks|boxes))*\b/, { finish: 'glass' }],
  [/\b(?:(?:look|looks|looking|be|more) (?:very |more |so |like )?(?:real(?:istic)?|a real (?:one|thing|board|chip|pcb))|realistic|real(?:[- ]looking)?|true)(?: (?:style|look|looking|chips?|parts?|components?|boards?|circuit boards?|pcbs?))+\b|\brealistic(?:ally)?\b|\b(?:look|looks|looking|be|more) (?:very |more |so |like )?(?:real(?:istic)?|a real (?:one|thing|board|chip|pcb))\b/, { finish: 'real' }],
  [/\bchips? with (?:their |its |the |metal |visible |real )*(?:pins|legs)\b|\b(?:show|with|see) (?:the |their |all |metal |visible )*(?:pins|legs)(?: of the chips?)?\b/, { finish: 'real' }],
  [/\b(?:simple|plain|normal) (?:blocks|boxes)\b/, { finish: 'blocks' }],
  [/\b(?:in |outer |deep )*space\b(?: (?:style|look|background))*|\b(?:stars?|starry|galaxy|night sky)(?: (?:style|look|background|sky))*\b/, { background: '#070A18', pattern: 'stars' }],
  [/\b(?:graph paper|grid|squared|squares)(?: (?:lines|background|pattern|paper))*\b/, { pattern: 'grid' }],
  [/\b(?:dotted|dots)(?: (?:background|pattern))*\b/, { pattern: 'dots' }],
  [/\b(?:circuit|electronic|tech(?:nology)?)(?: (?:lines|board))* (?:background|pattern|wallpaper)\b|\bbackground (?:of|with) (?:a )?(?:circuits?|circuit lines|circuit board|electronics?)\b/, { pattern: 'circuit' }],
  [/\bsunset(?: (?:background|colou?rs))*\b/, { background: '#2B1240', background2: '#D9582B', pattern: 'gradient' }],
  [/\b(?:ocean|sea|underwater)(?: (?:background|colou?rs|blue))*\b/, { background: '#04253F', background2: '#0C7F98', pattern: 'gradient' }],
  [/\b(?:light|white|day) (?:mode|theme|version)\b/, { theme: 'light' }], [/\b(?:dark|black|night) (?:mode|theme|version)\b/, { theme: 'dark' }],
  [/\b(?:plain|solid|clean|empty|simple) background\b|\bno (?:pattern|grid|dots|stars)\b/, { pattern: 'plain' }],
  [/\b(?:(?:much |more |a (?:bit|little) |bit |little )*slow(?:er|ly|ed down| down)?|too fast|longer|take (?:more|your) time|more time)\b/, { pace: 'slow' }], [/\b(?:(?:much |more |a (?:bit|little) |bit |little )*(?:faster|quicker|quickly)|speed (?:it )?up|too slow|shorter)\b/, { pace: 'fast' }], [/\bnormal speed\b/, { pace: 'normal' }],
  [/\b(?:(?:bigger|larger|big|large) (?:text|words|letters|writing|fonts?|captions?|subtitles?)|(?:text|words|letters|writing|fonts?|captions?|subtitles?) (?:is |are |to be |should be |much |a bit )*(?:bigger|larger|too small|big|large))\b/, { text: 'large' }],
  [/\b(?:flat|from above|top view|from the top|2 ?d)(?: (?:view|drawing|style))*\b/, { view: 'flat' }], [/\b(?:3 ?d|three[- ]dimensional|perspective)(?: (?:view|drawing|style|look))*\b/, { view: 'depth' }],
];
/** Words that ask, but say nothing of their own. */
const FILLER = /\b(?:please|pls|abeg|can|could|would|will|you|i|we|want|need|like|love|prefer|to|make|change|set|turn|use|put|give|let|have|it|its|the|a|an|this|that|these|those|my|me|and|also|with|but|now|just|in|on|of|for|be|is|are|should|must|instead|look|looks|looking|style|colou?rs?|video|film|animation|drawing|picture|whole|all|everything|every|some|very|more|bit|little|then|so|as|into|show|same|again|bro|sir|aro|arrow|okay|ok|hey|hi|how|different|new|too|at|by|from|view|chips?|boards?|pcbs?|parts?|blocks?|boxes|components?|background|wires?|tracks?)\b/g;

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The look somebody asks for, and what is left of the text without those words. With `parts`, a part may be named: "make the ALU
 * red", "the motor should be a gear".
 */
export function readLook(text: string, parts: Pick<PartSpec, 'id' | 'label'>[] = []): { look: FilmLook; rest: string; clear: boolean } {
  let t = ` ${text.toLowerCase().replace(/[’`]/g, "'").replace(/[ \t]+/g, ' ')} `;
  const look: FilmLook = {};
  const take = (re: RegExp, use: (m: RegExpMatchArray) => void) => { for (let n = 0; n < 8; n++) { const m = t.match(re); if (!m) return; use(m); t = t.slice(0, m.index!) + ' ' + t.slice(m.index! + m[0].length); } };
  const set = (part: FilmLook) => Object.assign(look, part);
  const old = readTape(t);
  if (old.tape) { look.tape = old.tape; t = ` ${old.rest} `; }
  // From one colour to another.
  take(new RegExp(`(?:\\b${BACK}${BE} )?(?:a )?(?:gradient|fade|fading)(?: background)?(?: (?:of|from|between|in))? (${COLOUR}) (?:to|and|into) (${COLOUR})(?: (?:gradient )?${BACK})?|\\b(${COLOUR}) (?:to|and|into) (${COLOUR}) gradient(?: ${BACK})?`), (m) => set({ background: readColour(m[1] ?? m[3])!, background2: readColour(m[2] ?? m[4])!, pattern: 'gradient' }));
  const both = (what: string, use: (c: string) => void) => {
    take(new RegExp(`(${COLOUR})(?: colou?r(?:ed)?)? (?:${what})(?=[\\s.,;:!?)])`), (m) => use(readColour(m[1])!));
    take(new RegExp(`\\b(?:${what})(?: (?:colou?r))?${BE} (${COLOUR})`), (m) => use(readColour(m[1])!));
  };
  both(BACK, (c) => { look.background = c; delete look.background2; });
  // Named parts come before "chips" and "parts", which mean all of them; the longest name first.
  for (const p of [...parts].sort((a, b) => b.label.length - a.label.length)) {
    const any = `${escape(p.label.toLowerCase())}(?: (?:chip|part|block|box))?`;
    both(any, (c) => { (look.colors ??= {})[p.id] = c; });
    take(new RegExp(`\\b${any}(?: (?:should|must))?(?: (?:to be|be|as|like|into|look like))? (?:a |an )?(?:real )?(chip|gear|battery|connector|coil|screen|solar panel|cylinder)(?=[\\s.,;:!?)])`), (m) => { (look.shapes ??= {})[p.id] = m[1] === 'solar panel' ? 'panel' : m[1] === 'cylinder' ? 'round' : m[1] as Shape; });
  }
  both(BOARD, (c) => { look.board = c; });
  both(WIRES, (c) => { look.wires = c; });
  both(PARTS, (c) => { look.parts = c; });
  for (const [re, part] of LOOKS) take(new RegExp(re.source, 'i'), () => { for (const [k, v] of Object.entries(part)) if ((look as Record<string, unknown>)[k] === undefined) (look as Record<string, unknown>)[k] = v; });
  // "Make it blue", "in red": the board, which is the largest thing in the picture.
  if (!Object.keys(look).length) take(new RegExp(`\\b(?:make|turn|change|paint|do) (?:it|this|that|everything|the (?:video|film|colou?r|look))${BE} (${COLOUR})`), (m) => { look.board = readColour(m[1])!; });
  const rest = t.replace(/\s+/g, ' ').trim(), left = rest.replace(FILLER, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return { look: JSON.parse(JSON.stringify(look)), rest, clear: !left };
}

/** What a request is about, without how it should look: "…works with a blue board, and make the ALU red". */
export const subjectOf = (text: string) => readLook(text).rest.replace(new RegExp(`(?:\\band )?\\b(?:make|turn|paint|colou?r) (?:the )?[^,.;!?]{2,40}? (?:in )?${COLOUR}`, 'g'), ' ').replace(/\s+/g, ' ').trim();

const asks = (l: FilmLook) => Object.keys(l).length > 0;
/** A look from the model or from storage: only what is known, only real colours. */
export function cleanLook(v: unknown, ids?: Set<string>): FilmLook | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const a = v as Record<string, unknown>, out: FilmLook = {}, one = <T extends string>(k: keyof FilmLook, all: readonly T[]) => { if (all.includes(a[k] as T)) (out as Record<string, unknown>)[k] = a[k]; };
  for (const k of ['background', 'background2', 'board', 'wires', 'parts'] as const) { const c = readColour(a[k]); if (c) out[k] = c; }
  one('theme', ['dark', 'light']); one('pattern', PATTERNS); one('finish', FINISHES); one('pace', PACES); one('text', ['normal', 'large']); one('view', ['flat', 'depth']); one('tape', [...TAPES, 'none']);
  const table = (x: unknown): [string, unknown][] => (Array.isArray(x) ? x.filter((y) => y && typeof y === 'object').map((y) => [String(y.part), y.color ?? y.shape]) : x && typeof x === 'object' ? Object.entries(x) : []).filter(([id]) => !ids || ids.has(id)) as [string, unknown][];
  const colors = table(a.colors).map(([id, c]) => [id, readColour(c)] as const).filter(([, c]) => c), shapes = table(a.shapes).filter(([, s]) => SHAPES.includes(s as Shape));
  if (Number.isInteger(a.tint) && Number(a.tint) > 0 && Number(a.tint) < GROUNDS.length) out.tint = Number(a.tint);
  if (colors.length) out.colors = Object.fromEntries(colors) as Record<string, string>;
  if (shapes.length) out.shapes = Object.fromEntries(shapes) as Record<string, Shape>;
  return asks(out) ? out : undefined;
}

/** A change on top of the look a film already has. A new background takes the old one's second colour and brightness away. */
export function withLook(old: FilmLook | undefined, change: FilmLook): FilmLook {
  const base: FilmLook = change.fresh ? { ...(old?.pace ? { pace: old.pace } : {}), ...(old?.text ? { text: old.text } : {}), ...(old?.shapes ? { shapes: old.shapes } : {}), ...(old?.tape ? { tape: old.tape } : {}) } : { ...old };
  const { fresh: _, ...now } = change;
  if (change.background || change.theme) { delete base.theme; delete base.background; delete base.background2; if (base.pattern === 'gradient') delete base.pattern; }
  if (change.board || change.background) delete base.tint;
  if (change.parts) delete base.colors;
  if (change.tape === 'none') { delete base.tape; delete now.tape; }
  return { ...base, ...now, ...(base.colors || change.colors ? { colors: { ...base.colors, ...change.colors } } : {}), ...(base.shapes || change.shapes ? { shapes: { ...base.shapes, ...change.shapes } } : {}) };
}

/** Films nobody asked a look for: not all the same. The ground gets another calm colour each time; everything else stays ARO's. */
const GROUNDS: [string, string][] = [['', ''], ['#15243A', '#D7E3F2'], ['#2A1B3A', '#E6DBF1'], ['#0F2E30', '#D2EAE8'], ['#33221A', '#F1E2D6'], ['#262B33', '#DEE3E8']];
export function ownLook(seed: string): FilmLook | undefined {
  let n = 7;
  for (const c of seed) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  return n % GROUNDS.length ? { tint: n % GROUNDS.length } : undefined;
}

// --------------------------------------------------------------------------------------------------------- shapes of parts

const GUESS: [RegExp, Shape][] = [
  [/\b(?:gears?|cog(?:s|wheels?)?|gear ?box|sprocket|transmission)\b/i, 'gear'], [/\b(?:solar|photovoltaic|pv) ?(?:panels?|cells?|modules?|array)?\b/i, 'panel'], [/\b(?:batter(?:y|ies)|accumulator|li-?ion|power ?bank)\b/i, 'battery'],
  [/\b(?:displays?|screens?|lcd|oled|monitor|tv)\b/i, 'screen'], [/\b(?:inductors?|coils?|chokes?|transformers?|solenoid|windings?)\b/i, 'coil'], [/\b(?:resistors?|resistance|shunt|fuse|thermistor)\b/i, 'passive'],
  [/\b(?:diodes?|rectifiers?|leds?|schottky|zener)\b/i, 'diode'], [/\b(?:connectors?|sockets?|plugs?|terminals?|headers?|usb|jack|port|grid|mains|outlet)\b/i, 'connector'],
  [/\b(?:capacitors?|motors?|pumps?|tanks?|boilers?|cylinders?|turbines?|compressors?|generators?|alternators?|pistons?|barrels?|wheels?|rotors?|speakers?|buzzer|valves?|reservoirs?|silos?)\b/i, 'round'],
  [/\b(?:wi-?fi|bluetooth|radio|antenna|gps|esp32|transceiver|modem|module)\b/i, 'module'],
];
/** What a part looks like when the film shows things as they are. */
export function shapeOf(p: Pick<PartSpec, 'label' | 'sub' | 'kind'>): Shape {
  for (const text of [p.label, p.sub ?? '']) for (const [re, s] of GUESS) if (re.test(text)) return s;
  return ['compute', 'memory', 'control', 'analog'].includes(p.kind ?? '') ? 'chip' : 'block';
}

// ------------------------------------------------------------------------------------------------------ the colours of a film

export type Paint = Record<string, string>;
const KIND_TONES: Record<PartKind, [string, string]> = { compute: ['#4FCB79', '#15803D'], memory: ['#5AA9EE', '#1F6FB5'], control: ['#E8B04A', '#A86400'], io: ['#45C6B8', '#0F7C74'], power: ['#F08457', '#C2410C'], analog: ['#C98BDD', '#8A3FA0'], plain: ['#93A89A', '#5F7365'] };
/** The colour, moved towards the ink until it stands out from what is behind it. */
const clear = (c: string, behind: string[], ink: string, least: number) => { for (let k = 0; k < 1; k += 0.08) { const x = mix(c, ink, k); if (behind.every((b) => contrast(x, b) >= least)) return x; } return ink; };
const DARK_INK = '#101512', LIGHT_INK = '#F5F8F6';
/** Dark or light words on these colours, whichever reads better; pure black or white where the softer ones are not enough (4.5). */
export function inkOn(...on: string[]): string {
  const worst = (ink: string) => Math.min(...on.map((c) => contrast(ink, c))), day = worst('#000000') > worst('#FFFFFF'), soft = day ? DARK_INK : LIGHT_INK;
  return worst(soft) >= 4.5 ? soft : day ? '#000000' : '#FFFFFF';
}

/** Every colour of the picture, or nothing when the film keeps ARO's own. */
export function paint(l: FilmLook | undefined, theme: 'dark' | 'light'): { theme: 'dark' | 'light'; paint?: Paint } {
  const day = l?.background ? light(inkOn(l.background)) < 0.5 : (l?.theme ?? theme) === 'light';
  const mode = day ? 'light' as const : 'dark' as const;
  if (!l || !(l.background || l.board || l.wires || l.tint || (l.finish && l.finish !== 'blocks'))) return { theme: mode };
  const bg = l.background ?? (day ? '#F5F8F5' : '#0B110D'), ink = inkOn(bg);
  // Words stand on both ends of a fade, so the second colour stays on the readable side.
  let bg2 = l.background2 ?? mix(bg, day ? '#FFFFFF' : '#5C7F9A', day ? 0.35 : 0.12);
  for (let n = 0; n < 24 && contrast(ink, bg2) < 4.5; n++) bg2 = mix(bg2, bg, 0.12);
  if (contrast(ink, bg2) < 4.5) bg2 = bg;
  const real = l.finish === 'real'; const plate = l.board ?? (l.tint && !l.background && !real ? GROUNDS[l.tint][day ? 1 : 0] : undefined) ?? (real ? '#12613A' : mix(bg, ink, 0.07)), behind = [bg, bg2];
  const out: Paint = {
    bg, bg2, ink, soft: clear(mix(ink, bg, 0.32), behind, ink, 4.5), faint: clear(mix(plate, inkOn(plate), 0.5), [plate], inkOn(plate), 3), edge: clear(mix(bg, ink, 0.2), [bg], ink, 1.25), card: mix(bg, ink, day ? 0.02 : 0.07),
    plate, plate2: mix(plate, '#000000', day ? 0.22 : 0.45), rim: mix(plate, inkOn(plate), 0.22), dot: mix(plate, inkOn(plate), 0.16), line: clear(l.wires ?? (real ? '#D9A441' : mix(plate, inkOn(plate), 0.45)), [plate], inkOn(plate), 2),
    body: real ? '#2B3036' : day ? '#FFFFFF' : mix(plate, '#FFFFFF', 0.1), side: real ? '#14171A' : day ? '#C9D6CC' : mix(plate, '#000000', 0.4), good: clear(day ? '#0B7A35' : '#5ED584', behind, ink, 3), bad: clear(day ? '#B3261E' : '#FF8A80', behind, ink, 3),
  };
  for (const [k, [d, w]] of Object.entries(KIND_TONES)) out[k] = clear(light(plate) > 0.18 ? w : d, [plate], inkOn(plate), 1.7);
  // What ARO's own green marks around the drawing: how far the film is.
  out.on = clear(day ? '#15803D' : '#4FCB79', behind, ink, 2.2);
  if (l.wires) out.wires = '1';
  return { theme: mode, paint: out };
}

export const PACE = { slow: 1.4, normal: 1, fast: 0.75 };
