// ARO Video 1.1: the storyboard. ARO 1.5 directs (story, beats, look); code checks taste and timing.
//
// The model never writes HTML: it fills a small, strict storyboard, and compose.ts turns that into a
// HyperFrames composition with ARO's own motion kit. The method (a story first, one idea per beat,
// a new beat every couple of seconds, ending on the payoff) follows ideas from cinetic (MIT), and the
// taste rules follow unslop (CC BY 4.0), Impeccable (Apache-2.0) and Hallmark (MIT); the wording and
// code are ARO's own. See THIRD_PARTY_NOTICES.md.

import { brandCta } from './scenes.ts';

export type Aspect = '16:9' | '9:16' | '1:1';
export type BeatKind = 'title' | 'statement' | 'number' | 'list' | 'quote' | 'word' | 'chart' | 'end' | SceneKind;
/** Product scenes (scenes.ts): moving pieces of a shop instead of words alone. */
export type SceneKind = 'product' | 'checkout' | 'success' | 'receipt';
export const SCENE_KINDS: SceneKind[] = ['product', 'checkout', 'success', 'receipt'];

/** One bar of a chart beat: `display` is the figure as written ("42%"), `value` its number. */
export interface Bar {
  label: string;
  value: number;
  display: string;
}

export interface Beat {
  kind: BeatKind;
  /** The words on screen (number: the figure, e.g. "42%"). */
  text: string;
  /** A short second line (subtitle, label, attribution). */
  sub?: string;
  /** list: up to 4 short items. */
  items?: string[];
  /** chart: 2-5 bars, every figure from the request. */
  bars?: Bar[];
  /** Product scenes: the product's name on its card and a short tag under it ("Video course"). */
  name?: string;
  tag?: string;
  /** checkout, receipt: the price exactly as the request writes it ("$49", "₦2,500"); never invented. */
  price?: string;
  /** checkout: the button ("Buy now", "Order now"). receipt: the stamp ("Paid"). In the request's language. */
  action?: string;
  seconds: number;
}

/** The business behind a product video: its name and website, only as the request gives them. */
export interface Brand {
  name: string;
  site?: string;
}

export interface Storyboard {
  title: string;
  aspect: Aspect;
  /** Palette id from compose.ts. */
  look: string;
  /** Type pairing id from compose.ts. */
  type: string;
  beats: Beat[];
  /** ARO Voice: what a narrator says over the video (only when the request asks for a voice-over). */
  voiceover?: string;
  /** ARO Sound: the music bed's mood (compose.ts MUSIC_BEDS), or 'none'. Unset: one that suits the look. */
  music?: string;
  /** Product videos: the end scene becomes the brand's name and website on its colour. */
  brand?: Brand;
}

/** Music moods the director may pick (the sandbox makes each bed; compose.ts MUSIC_BEDS). */
export const MUSIC = ['calm', 'warm', 'pulse', 'bright', 'drive', 'deep', 'none'] as const;

export const LOOKS = ['ink', 'paper', 'forest', 'clay', 'tide', 'sun', 'mono', 'night', 'dusk', 'linen', 'ember', 'slate', 'studio'] as const;
export const TYPES = ['editorial', 'grotesk', 'classic', 'condensed', 'technical'] as const;
const KINDS: BeatKind[] = ['title', 'statement', 'number', 'list', 'quote', 'word', 'chart', 'end', ...SCENE_KINDS];

export const MIN_SECONDS = 6;
export const MAX_SECONDS = 60;
const MAX_BEATS = 14;
/** How far over the requested length a film may run before it is tightened (seconds). */
const FIT_SLACK = 0.6;
/** The brand's end scene holds at least this long (its mark, name and website land one after another), longer with a
 * call-to-action button. */
const brandEndSeconds = (b: Beat, brand: Brand) => (brandCta(b, brand) ? 2.2 : 1.8);
const WORDS: Record<BeatKind, number> = { title: 7, statement: 10, number: 3, list: 5, quote: 18, word: 2, chart: 6, end: 6, product: 6, checkout: 6, success: 3, receipt: 4 };
/** The shortest time each product scene needs for its motion to play out (and the longest it may hold). */
const SCENE_SECONDS: Record<SceneKind, [number, number]> = { product: [2.6, 5], checkout: [3.2, 5], success: [1.1, 1.6], receipt: [3.4, 5.5] };

export const DIRECTOR_SYSTEM = [
  'You are the director of ARO Video. You turn a request into a short motion-design film: kinetic type, numbers and simple scenes.',
  'Method: find the story first (who it is for, what they want, the turn, the payoff). Then cut it into beats: one idea per beat,',
  'a new beat every 1.5 to 3.5 seconds, concrete words, no filler, no clichés ("unlock", "elevate", "revolutionize", "seamless").',
  'Open with a title beat that is a hook, readable in under 2 seconds: a question, a surprising concrete fact from the request,',
  'or the promise of what the viewer gets. Never a bare label. End with an end beat that pays off the hook or gives the call to action.',
  'Keep the viewer watching: every beat moves toward the payoff, no beat holds longer than 5 seconds, and never put three beats',
  'of the same kind in a row (vary statements with numbers, lists, words and charts).',
  'Beat kinds: title, statement (one line), number (one figure, with a short label in "sub"), list (2-4 short items),',
  'quote (only the user\'s own words), word (one or two words, huge, for emphasis; use at most once), chart (2-5 bars',
  'comparing figures; "text" is the heading), end.',
  'Product scenes, for selling a product, course, app, shop, menu item or service (use 2 to 4 of them, in this order, between',
  'title or statement beats): product (the thing on a card that tilts in 3D; "text" is a short headline beside it, "name" the',
  'product, "tag" what kind of thing it is, "items" up to 2 related products), checkout (a price card; a cursor clicks the',
  'button: "name", "tag", "price", "action" = the button words), success (a 1-second burst of colour with a tick; "text" 1-3',
  'words), receipt (the sale lands: a receipt prints with "name" and "price" and is stamped; "text" a short headline, "action"',
  'the stamp word). A price appears only if the request gives it, written exactly as given. A product video opens on the',
  'product scene itself, with the hook as its "text" (no title beat before it), and ends on an end beat whose "text" is a',
  '1-3 word call to action ("Shop now", "Order today"). For a product video, add',
  '"brand": {"name": "...", "site": "..."} when the request names the business (and its website), and use the studio look',
  'unless the request suggests another.',
  'Never invent facts, statistics, prices, dates, names or quotes: number and chart beats use only figures the user gave you.',
  'Pick a look and a type pairing that fit the subject, and music for the mood: calm (gentle, reflective), warm (friendly,',
  'human), pulse (steady, informative), bright (upbeat, playful), drive (energetic, bold), deep (serious, cinematic), or none.',
  'Write in the language of the request.',
  'Answer with JSON only, exactly this shape:',
  '{"title": "...", "aspect": "16:9|9:16|1:1", "look": "' + LOOKS.join('|') + '", "type": "' + TYPES.join('|') + '", "music": "' + MUSIC.join('|') + '",',
  ' "brand": {"name": "only when named", "site": "only when given"},',
  ' "beats": [{"kind": "title|statement|number|list|quote|word|chart|' + SCENE_KINDS.join('|') + '|end", "text": "...", "sub": "optional",',
  '   "items": ["only for list or product"], "bars": [{"label": "only for chart", "value": "42%"}],',
  '   "name": "product scenes", "tag": "product scenes", "price": "checkout/receipt", "action": "checkout/receipt", "seconds": 2.5}]}',
].join('\n');

export function directorPrompt(brief: string, opts: { seconds?: number; aspect?: Aspect; voiceover?: string; ad?: string } = {}): string {
  return [
    `Request: ${brief.trim().slice(0, 2_000)}`,
    // opts.ad holds the ad rules and the facts it must show exactly (video/ad.ts adDirection) for a business ad.
    ...(opts.ad ? [opts.ad] : []),
    `Length: about ${opts.seconds ?? 20} seconds in total.`,
    opts.aspect ? `Aspect: ${opts.aspect}.` : 'Aspect: choose (9:16 for phone/social, 16:9 otherwise).',
    // opts.voiceover holds the voice-over rules (_shared/voice.ts voiceoverRules) when the request asks for one.
    ...(opts.voiceover ? [opts.voiceover, 'Add it to the JSON as "voiceover": "..." (one string).'] : []),
    'Return the storyboard JSON now.',
  ].join('\n');
}

const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu;
const clean = (s: unknown, max = 160) =>
  String(s ?? '').replace(EMOJI, '').replace(/\s+/g, ' ').replace(/^["'“]+|["'”]+$/g, '').trim().slice(0, max);
const words = (s: string) => s.split(/\s+/).filter(Boolean);

/** Reading time: about 3 words a second, plus time for the motion to land. */
export const readSeconds = (b: Beat) => {
  const n = words(b.text).length + words(b.sub ?? '').length * 0.6 + (b.items ?? []).reduce((s, i) => s + words(i).length, 0) +
    (b.bars ?? []).length * 2.4;
  // A scene's small card labels are not read like lines: only its headline needs reading time.
  if (isScene(b.kind)) return Math.max(SCENE_SECONDS[b.kind][0], Math.round((words(b.text).length / 3 + 0.9) * 10) / 10);
  return Math.max(b.kind === 'number' ? 1.8 : 1.5, Math.round((n / 3 + 0.9) * 10) / 10);
};

export const isScene = (k: BeatKind): k is SceneKind => (SCENE_KINDS as string[]).includes(k);

/** The storyboard from the model's answer (JSON, possibly wrapped in prose or a code fence), or null. */
export function parseStoryboard(text: string): Partial<Storyboard> | null {
  const raw = text.replace(/<think>[\s\S]*?<\/think>/g, '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const data = JSON.parse(raw.slice(start, end + 1));
    return data && typeof data === 'object' && Array.isArray(data.beats) ? data : null;
  } catch {
    return null;
  }
}

/** Splits text that is too long for one beat into beats of at most `max` words. */
function splitWords(text: string, max: number): string[] {
  const w = words(text);
  if (w.length <= max) return [text];
  const parts = Math.ceil(w.length / max);
  const size = Math.ceil(w.length / parts);
  return Array.from({ length: parts }, (_, i) => w.slice(i * size, (i + 1) * size).join(' '));
}

/**
 * Applies ARO's taste and timing rules and returns a storyboard that is safe to render, with notes on
 * what was changed. Never throws: anything unusable is dropped or replaced.
 */
const NUMBER_WORDS: Record<string, string> = { '1': 'one', '2': 'two', '3': 'three', '4': 'four', '5': 'five', '6': 'six', '7': 'seven', '8': 'eight', '9': 'nine', '10': 'ten', '12': 'twelve', '100': 'hundred' };
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();

/** Every figure in `text` is in the user's request (as digits, or as a word: "1" ↔ "one"). */
export function figuresFromBrief(text: string, brief: string): boolean {
  const b = ` ${norm(brief)} `;
  const figures = text.match(/\d+(?:[.,]\d+)?/g) ?? [];
  return figures.length > 0 && figures.every((f) => b.includes(f) || b.includes(f.replace(',', '')) || (NUMBER_WORDS[f] && b.includes(` ${NUMBER_WORDS[f]} `)));
}

/** The number in a figure as written: "1,200" → 1200, "3,5" → 3.5, "42%" → 42. NaN when there is none. */
export function figureValue(display: string): number {
  const m = display.match(/\d+(?:[.,]\d+)*/);
  if (!m) return NaN;
  const f = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(m[0]) ? m[0].replace(/,/g, '') : m[0].replace(',', '.');
  return Number(f);
}

/** Chart bars from the model's answer: labelled, numeric, and (when the request is known) every figure from it. */
function chartBars(raw: unknown, facts: string): { bars: Bar[]; dropped: boolean } {
  const all = (Array.isArray(raw) ? raw : []).slice(0, 8).map((x: any) => {
    const display = clean(x?.value ?? x?.display, 16);
    return { label: words(clean(x?.label, 40)).slice(0, 4).join(' '), display, value: figureValue(display) };
  }).filter((x) => x.label && x.display && Number.isFinite(x.value) && x.value >= 0);
  const bars = facts ? all.filter((x) => figuresFromBrief(x.display, facts)) : all;
  return { bars: bars.slice(0, 5), dropped: bars.length < all.length };
}

/** A quote is the user's own words: it appears in the request. */
export const quoteFromBrief = (text: string, brief: string) => norm(brief).includes(norm(text));

export function fixStoryboard(input: Partial<Storyboard>, opts: { seconds?: number; aspect?: Aspect; brief?: string } = {}): { storyboard: Storyboard; notes: string[] } {
  const notes: string[] = [];
  const beats: Beat[] = [];
  // Facts guard: with the request known, figures and quotes must come from it (the model is told so; code makes sure).
  const facts = (opts.brief ?? '').trim();
  for (const b of (Array.isArray(input.beats) ? input.beats : []).slice(0, MAX_BEATS * 2)) {
    const kind = KINDS.includes((b as Beat)?.kind) ? (b as Beat).kind : 'statement';
    let text = clean((b as Beat)?.text) || (isScene(kind) ? clean((b as Beat)?.name, 40) : '');
    if (!text) continue;
    const sub = clean((b as Beat)?.sub, 80) || undefined;
    if (isScene(kind)) {
      beats.push(sceneBeat(kind, b as Beat, text, facts, notes));
      continue;
    }
    if (kind === 'list') {
      const items = (Array.isArray((b as Beat).items) ? (b as Beat).items! : []).map((i) => clean(i, 60)).filter(Boolean)
        .map((i) => words(i).slice(0, WORDS.list).join(' ')).slice(0, 4);
      if (items.length < 2) {
        beats.push({ kind: 'statement', text, sub, seconds: 0 });
        continue;
      }
      beats.push({ kind, text: words(text).slice(0, 6).join(' '), items, seconds: 0 });
      continue;
    }
    if (kind === 'chart') {
      const { bars, dropped } = chartBars((b as Beat).bars, facts);
      if (dropped) notes.push('Left out chart figures that were not in your request.');
      if (bars.length < 2 || Math.max(...bars.map((x) => x.value)) <= 0) {
        beats.push({ kind: 'statement', text: words(text).slice(0, WORDS.statement).join(' '), seconds: 0 });
        continue;
      }
      beats.push({ kind, text: words(text).slice(0, WORDS.chart).join(' '), sub, bars, seconds: Number((b as Beat).seconds) || 0 });
      continue;
    }
    if (kind === 'number' && (!/\d/.test(text) || (facts && !figuresFromBrief(text, facts)))) {
      if (/\d/.test(text)) notes.push('Left out a figure that was not in your request.');
      if (!/\d/.test(text) || sub) beats.push({ kind: 'statement', text: sub && /\d/.test(text) ? sub : text, seconds: 0 });
      continue;
    }
    if (kind === 'quote' && facts && !quoteFromBrief(text, facts)) {
      // An invented quote (or attribution) is never shown as someone's words.
      notes.push('Turned a quote that was not in your request into a plain line.');
      for (const part of splitWords(text, WORDS.statement)) beats.push({ kind: 'statement', text: part, seconds: 0 });
      continue;
    }
    const limit = WORDS[kind];
    if (words(text).length > limit) {
      if (kind === 'statement') {
        for (const part of splitWords(text, limit)) beats.push({ kind, text: part, seconds: 0 });
        notes.push('Split a long line into shorter beats.');
        continue;
      }
      text = words(text).slice(0, limit).join(' ');
      notes.push(`Shortened a ${kind} beat.`);
    }
    beats.push({ kind, text, sub, seconds: Number((b as Beat).seconds) || 0 });
  }
  const brief = clean(opts.brief ?? input.title ?? '', 400);
  if (!beats.length) return fallbackStoryboard(brief || 'Your video', opts);

  // A product video opens on the product: a title just before the product scene becomes the scene's headline.
  if (beats[0].kind === 'title' && beats[1]?.kind === 'product') {
    const title = beats.shift()!;
    if (words(title.text).length <= WORDS.product) beats[0].text = title.text;
  }
  // Anything else opens on a title.
  if (beats[0].kind !== 'title' && !isScene(beats[0].kind)) beats.unshift({ kind: 'title', text: words(clean(input.title) || beats[0].text).slice(0, WORDS.title).join(' '), seconds: 0 });
  if (beats.at(-1)!.kind !== 'end') beats.push({ kind: 'end', text: words(clean(input.title) || beats[0].text).slice(0, WORDS.end).join(' '), seconds: 0 });
  while (beats.length > MAX_BEATS) beats.splice(beats.length - 2, 1);

  // Timing: about the requested length. Each beat gets its reading time; a film that comes out too long first plays its
  // words faster (never under 75% of their reading time), then leaves out middle word beats. Product scenes keep the time
  // their motion needs, and the brand's end scene holds long enough to read.
  const brand = brandFrom(input.brand, facts, notes);
  const target = Math.min(MAX_SECONDS, Math.max(MIN_SECONDS, opts.seconds ?? 20));
  const endHold = (b: Beat) => (b.kind === 'end' && brand ? brandEndSeconds(b, brand) : 0);
  const most = (b: Beat) => (isScene(b.kind) ? SCENE_SECONDS[b.kind][1] : 6);
  const least = (b: Beat) =>
    isScene(b.kind) ? SCENE_SECONDS[b.kind][0] : endHold(b) || Math.max(1.2, readSeconds(b) * 0.75);
  const sum = () => beats.reduce((n, b) => n + b.seconds, 0);
  for (const b of beats) b.seconds = Math.min(most(b), Math.max(readSeconds(b), endHold(b), b.seconds || 0));
  if (sum() > target + FIT_SLACK) {
    const give = beats.reduce((n, b) => n + Math.max(0, b.seconds - least(b)), 0);
    const k = give > 0 ? Math.min(1, (sum() - target) / give) : 0;
    for (const b of beats) b.seconds -= Math.max(0, b.seconds - least(b)) * k;
    let dropped = 0;
    while (sum() > target + FIT_SLACK) {
      const middle = beats.map((b, i) => ({ b, i })).filter(({ b, i }) => i > 0 && i < beats.length - 1 && !isScene(b.kind));
      if (!middle.length) break;
      beats.splice(middle.reduce((a, c) => (c.b.seconds > a.b.seconds ? c : a)).i, 1);
      dropped++;
    }
    if (dropped) notes.push(`Left out ${dropped === 1 ? 'a line' : `${dropped} lines`} to keep to about ${target} seconds.`);
    if (sum() > target + FIT_SLACK) notes.push(`Runs about ${Math.round(sum())} seconds: its scenes need that long to play.`);
  }
  if (sum() < target) {
    // Too short: share the spare time out, each beat up to its longest.
    for (let pass = 0; pass < 3 && sum() < target - 0.05; pass++) {
      const room = beats.filter((b) => b.seconds < most(b));
      if (!room.length) break;
      const extra = (target - sum()) / room.length;
      for (const b of room) b.seconds = Math.min(most(b), b.seconds + extra);
    }
  }
  for (const b of beats) b.seconds = Math.round(b.seconds * 10) / 10;

  const aspect: Aspect = opts.aspect ?? (['16:9', '9:16', '1:1'].includes(input.aspect as string) ? input.aspect as Aspect : '16:9');
  const look = (LOOKS as readonly string[]).includes(input.look as string) ? input.look as string : pickLook(brief);
  const type = (TYPES as readonly string[]).includes(input.type as string) ? input.type as string : 'editorial';
  const voiceover = clean(input.voiceover, 2_000);
  const music = (MUSIC as readonly string[]).includes(String(input.music ?? '').toLowerCase()) ? String(input.music).toLowerCase() : undefined;
  return {
    storyboard: {
      title: clean(input.title, 80) || beats[0].text, aspect, look, type, beats,
      ...(voiceover ? { voiceover } : {}), ...(music ? { music } : {}), ...(brand ? { brand } : {}),
    },
    notes: [...new Set(notes)],
  };
}

/** A product scene, checked: short labels, and a price only when the request gives that figure. */
function sceneBeat(kind: SceneKind, b: Beat, text: string, facts: string, notes: string[]): Beat {
  const short = (v: unknown, n: number, max = 40) => words(clean(v, max)).slice(0, n).join(' ') || undefined;
  let price = clean(b.price, 16) || undefined;
  if (price && (!/\d/.test(price) || (facts && !figuresFromBrief(price, facts)))) {
    notes.push('Left out a price that was not in your request.');
    price = undefined;
  }
  const out: Beat = { kind, text: words(text).slice(0, WORDS[kind]).join(' '), seconds: Number(b.seconds) || 0 };
  if (words(text).length > WORDS[kind]) notes.push(`Shortened a ${kind} beat.`);
  const name = short(b.name, 4);
  const tag = short(b.tag, 3, 30);
  if (kind !== 'success') {
    if (name) out.name = name;
    if (tag) out.tag = tag;
  }
  if ((kind === 'checkout' || kind === 'receipt') && price) out.price = price;
  if (kind === 'checkout' || kind === 'receipt') out.action = short(b.action, 3, 20) ?? (kind === 'checkout' ? 'Buy now' : 'Paid');
  if (kind === 'product') {
    const items = (Array.isArray(b.items) ? b.items : []).map((i) => short(i, 2, 24)).filter((i): i is string => !!i).slice(0, 2);
    if (items.length) out.items = items;
  }
  const sub = clean(b.sub, 80);
  if (sub && kind !== 'success') out.sub = sub;
  return out;
}

/** The brand, only as the request gives it: its name must be in the request, and so must its website. */
function brandFrom(raw: unknown, facts: string, notes: string[]): Brand | undefined {
  const r = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const name = words(clean(r.name, 30)).slice(0, 3).join(' ');
  if (!name) return undefined;
  if (facts && !norm(facts).includes(norm(name))) {
    notes.push('Left out a brand name that was not in your request.');
    return undefined;
  }
  let site = clean(r.site, 40).replace(/^https?:\/\//i, '').replace(/\/$/, '');
  if (site && (!/^[\w-]+(\.[\w-]+)+(\/\S*)?$/.test(site) || (facts && !facts.toLowerCase().includes(site.toLowerCase())))) {
    notes.push('Left out a website that was not in your request.');
    site = '';
  }
  return { name, ...(site ? { site } : {}) };
}

/** A plain but well-made storyboard when the model's answer can't be used: the request itself, beat by beat. */
export function fallbackStoryboard(brief: string, opts: { seconds?: number; aspect?: Aspect } = {}): { storyboard: Storyboard; notes: string[] } {
  const text = requestSubject(clean(brief, 600));
  const sentences = text.split(/(?<=[.!?])\s+|[,;:]\s+|\s+[–—-]\s+/).map((s) => s.replace(/[.!?]+$/, '').trim()).filter(Boolean)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1));
  const title = words(sentences[0] ?? text).slice(0, WORDS.title).join(' ') || 'Your video';
  const rest = sentences.slice(1).flatMap((s) => splitWords(s, WORDS.statement)).slice(0, 8);
  const draft: Partial<Storyboard> = {
    title,
    beats: [{ kind: 'title', text: title, seconds: 0 }, ...rest.map((s) => ({ kind: 'statement' as const, text: s, seconds: 0 })), { kind: 'end', text: title, seconds: 0 }],
  };
  const out = fixStoryboard(draft, { ...opts, brief: text });
  return { storyboard: out.storyboard, notes: ['Built from your words directly (the storyboard step did not return a usable plan).'] };
}

/**
 * What a request is about, without the asking: "Make a 15-second vertical video about why Kano oil is best" →
 * "Kano oil is best". Keeps the request unchanged when it doesn't start like a video request.
 */
export function requestSubject(text: string): string {
  const out = text
    .replace(/^(hey\s+aro[,\s]+)?(please\s+|can you\s+|could you\s+|i want you to\s+|i want\s+|i need\s+)*/i, '')
    .replace(/^(make|create|generate|produce|render|animate|build|do)\s+(me\s+|us\s+)?(a|an|the)?\s*/i, '')
    .replace(/^((\d+|one|a)[\s-]*(seconds?|secs?|s|minutes?|mins?)\b[\s-]*|short\s+|quick\s+|vertical\s+|square\s+|portrait\s+|landscape\s+|cinematic\s+|animated\s+|motion\s+|promo(tional)?\s+|explainer\s+|tik\s?tok\s+|instagram\s+|youtube\s+)*/i, '')
    .replace(/^(video|film|clip|animation|reel|short|promo|explainer|ad|commercial)s?\b\s*/i, '')
    .replace(/^(of|about|for|on|showing|explaining|that shows|to show)\s+/i, '')
    .replace(/^(why|how|that)\s+/i, '')
    .trim();
  return out.length >= 3 ? out : text;
}

/** A look that suits the subject (simple keyword hints; the director usually picks one itself). */
export function pickLook(brief: string): string {
  const t = brief.toLowerCase();
  if (/\b(nature|farm|garden|green|eco|plant|forest|health)\b/.test(t)) return 'forest';
  if (/\b(ocean|sea|water|travel|beach|blue)\b/.test(t)) return 'tide';
  if (/\b(food|coffee|craft|clay|pottery|home|warm)\b/.test(t)) return 'clay';
  if (/\b(kids?|fun|summer|party|sale|launch)\b/.test(t)) return 'sun';
  if (/\b(book|essay|history|news|story|poem)\b/.test(t)) return 'paper';
  if (/\b(code|developer|api|data|security|tech)\b/.test(t)) return 'night';
  if (/\b(sport|football|fitness|gym|race|energy|fire|bold)\b/.test(t)) return 'ember';
  if (/\b(evening|music|film|cinema|concert|night ?life)\b/.test(t)) return 'dusk';
  if (/\b(wedding|fashion|beauty|wellness|spa|interior)\b/.test(t)) return 'linen';
  if (/\b(shop|store|checkout|course|product|merch|e-?commerce|sell|selling|buy|order online|app|saas|startup)\b/.test(t)) return 'studio';
  if (/\b(finance|bank|business|school|education|report|budget)\b/.test(t)) return 'slate';
  return 'ink';
}

export const totalSeconds = (s: Storyboard) => Math.round(s.beats.reduce((n, b) => n + b.seconds, 0) * 10) / 10;
