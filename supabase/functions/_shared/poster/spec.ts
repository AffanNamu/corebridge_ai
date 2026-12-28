// What a poster, flyer or cover is made of (docs/POSTERS.md): its words, its shape, its picture and its colours. The model fills
// this in; the code checks it and draws it (art.ts, page.ts). Nothing on a poster may be made up: a date, a price, a number, a
// link or an address that the user did not give is taken off, and the job says so.

import { ART, type Colours, contrast, dark, MARKS, mix } from './art.ts';
import type { PosterLogo, PosterPhoto } from './photo.ts';

/** Sizes of the page in points, and on paper in millimetres. The picture is made at twice the points: A4 at 300 dots an inch. */
export const FORMATS = {
  a4: { width: 1240, height: 1754, label: 'A4 page', mm: [210, 297] },
  square: { width: 1240, height: 1240, label: 'Square', mm: [210, 210] },
  story: { width: 1080, height: 1920, label: 'Phone story (9:16)', mm: [180, 320] },
  wide: { width: 1920, height: 1080, label: 'Wide (16:9)', mm: [320, 180] },
  book: { width: 1200, height: 1800, label: 'Book cover (6 × 9 in)', mm: [152.4, 228.6] },
  album: { width: 1400, height: 1400, label: 'Album cover', mm: [304.8, 304.8] },
} as const;
export type Format = keyof typeof FORMATS;

/** Colours that were chosen and measured together. */
export const COLOURS: Record<string, Colours> = {
  night: { ground: '#07090f', ink: '#f4f1ea', accent: '#ff5a36', second: '#3d5bff', third: '#ffd166' },
  violet: { ground: '#120a24', ink: '#f3eefc', accent: '#ff4fa3', second: '#7b5cff', third: '#37e2d5' },
  ocean: { ground: '#04202c', ink: '#e9f6f5', accent: '#30e0c6', second: '#1c7ed6', third: '#ff8a5b' },
  forest: { ground: '#0b1c15', ink: '#f1efe2', accent: '#c7f464', second: '#2f8f5b', third: '#f2c14e' },
  gold: { ground: '#0f0c09', ink: '#f7ecd4', accent: '#dda43f', second: '#7d4a1f', third: '#f9e2a6' },
  mono: { ground: '#0c0c0d', ink: '#f3f3f1', accent: '#f3f3f1', second: '#4a4a4e', third: '#b9b9bd' },
  dawn: { ground: '#f8eadc', ink: '#2a1326', accent: '#e4572e', second: '#8f3b76', third: '#f3a712' },
  clay: { ground: '#efe6d8', ink: '#231815', accent: '#c8452b', second: '#1f5f5b', third: '#e3a53a' },
  paper: { ground: '#f5f3ee', ink: '#121212', accent: '#e5322d', second: '#1c3f94', third: '#f2b705' },
  mint: { ground: '#e3f4ea', ink: '#0c2a22', accent: '#0a8f63', second: '#125b8a', third: '#ffb547' },
  sky: { ground: '#e1eefb', ink: '#0b1f3a', accent: '#1f5eff', second: '#0b3a8f', third: '#ff7a59' },
  rose: { ground: '#fbe6e6', ink: '#3a0d1d', accent: '#d7263d', second: '#7a1f3d', third: '#f49d6e' },
};

/** Letters: the fonts every ARO machine has (SIL Open Font Licence), in pairs. Noto carries every other script. */
export const TYPES: Record<string, { title: string; text: string; weight: number; tight: number; line: number; upper?: boolean; about: string }> = {
  bold: { title: 'Inter Tight', text: 'Inter Tight', weight: 800, tight: -0.045, line: 0.92, about: 'modern and strong' },
  tall: { title: 'Barlow Condensed', text: 'Barlow', weight: 800, tight: -0.012, line: 0.86, upper: true, about: 'tall capitals, for sport, music and sales' },
  classic: { title: 'Fraunces', text: 'Inter Tight', weight: 600, tight: -0.03, line: 0.96, about: 'warm letters with character, for food, culture and stories' },
  book: { title: 'EB Garamond', text: 'EB Garamond', weight: 500, tight: -0.022, line: 0.96, about: 'quiet and literary, for books, faith and weddings' },
  tech: { title: 'Space Grotesk', text: 'IBM Plex Mono', weight: 700, tight: -0.045, line: 0.94, about: 'technical, for computers and science' },
};

export const LAYOUTS = {
  full: 'the picture fills the page, the words stand below it',
  split: 'the picture above (or beside), the words on a calm area; best when there is much to read',
  frame: 'the words in a panel in the middle of the picture, as on many books and invitations',
  giant: 'the title in huge letters that are filled with the picture; only for one to three short words',
} as const;
export type Layout = keyof typeof LAYOUTS;

export interface Fact { label?: string; value: string }
export interface PosterSpec {
  format: Format;
  title: string;
  /** A few words above the title: what kind of thing this is, or who invites. */
  over?: string;
  /** One sentence under the title. */
  line?: string;
  /** When, where, how much. */
  facts: Fact[];
  /** What to do: "Book at …". */
  action?: string;
  /** The author of a book, the artist of an album, or small print. */
  by?: string;
  art: string;
  /** A small sign above the words. */
  mark?: string;
  colours: string | Colours;
  type: string;
  layout: Layout;
  /** The user's own photo instead of a drawn picture, and their logo. Set by the code, never by the model. */
  photo?: PosterPhoto;
  logo?: PosterLogo;
}

export const LIMITS = { title: 90, over: 110, line: 220, facts: 6, label: 24, value: 120, action: 80, by: 160 };

const words = (v: unknown, n: number) => {
  if (typeof v !== 'string') return undefined;
  const t = v.replace(/[\u0000-\u001f\u007f<>]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return undefined;
  if (t.length <= n) return t;
  const cut = t.slice(0, n - 1), at = cut.lastIndexOf(' ');
  return `${cut.slice(0, at > n * 0.6 ? at : undefined).replace(/[\s,;:–-]+$/, '')}…`;
};
const one = <T extends string>(v: unknown, of: Record<string, unknown>, other: T): T => (typeof v === 'string' && Object.hasOwn(of, v) ? v as T : other);

/** The user's own colours, moved only as far as needed for the words to be readable. */
export function ownColours(v: unknown): Colours | null {
  const x = v as Partial<Colours> | null, ok = (c: unknown): c is string => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
  if (!x || typeof x !== 'object' || !ok(x.ground) || !ok(x.accent)) return null;
  const far = dark(x.ground) ? '#ffffff' : '#000000', away = (c: string, need: number) => { let t = 0; while (contrast(mix(c, far, t), x.ground!) < need && t < 1) t += 0.05; return mix(c, far, Math.min(1, t)); };
  const ink = away(ok(x.ink) ? x.ink : mix(far, x.ground, 0.06), 7);
  const second = away(ok(x.second) ? x.second : mix(x.accent, x.ground, 0.4), 1.6), third = away(ok(x.third) ? x.third : mix(x.accent, far, 0.45), 1.6);
  return { ground: x.ground.toLowerCase(), ink, accent: away(x.accent, 3), second, third };
}

/** What the model sent, made safe and complete. */
export function readPoster(raw: unknown, format?: Format): PosterSpec | null {
  const x = (raw ?? {}) as Record<string, any>, title = words(x.title, LIMITS.title);
  if (!title) return null;
  const facts: Fact[] = [];
  for (const q of Array.isArray(x.facts) ? x.facts : []) {
    const value = words(typeof q === 'string' ? q : q?.value, LIMITS.value), label = words(q?.label, LIMITS.label);
    if (value && facts.length < LIMITS.facts && !facts.some((o) => o.value === value)) facts.push({ value, ...(label ? { label } : {}) });
  }
  const spec: PosterSpec = {
    format: format ?? one<Format>(x.format, FORMATS, 'a4'), title, facts,
    art: one(x.art, ART, 'ribbon'), type: one(x.type, TYPES, 'bold'), layout: one<Layout>(x.layout, LAYOUTS, 'full'),
    colours: ownColours(x.own_colours ?? x.colours) ?? one(x.colours, COLOURS, 'night'),
  };
  for (const k of ['over', 'line', 'action', 'by'] as const) { const v = words(x[k], LIMITS[k]); if (v && v.toLowerCase() !== title.toLowerCase()) spec[k] = v; }
  if (typeof x.mark === 'string' && Object.hasOwn(MARKS, x.mark)) spec.mark = x.mark;
  return fitting(spec);
}

/** A layout that cannot carry the words is changed for one that can. */
export function fitting(s: PosterSpec): PosterSpec {
  const n = s.title.split(/\s+/).length, much = s.facts.length > 3 || (s.line?.length ?? 0) > 110;
  const longest = Math.max(...s.title.split(/\s+/).map((w) => [...w].length));
  if (s.layout === 'giant' && (n > 3 || longest > 9 || much)) s.layout = much ? 'split' : 'full';
  if (s.photo) {
    // Nobody's face behind a panel or inside a letter.
    if ((s.layout === 'giant' && s.photo.people) || (s.layout === 'frame' && !s.photo.calm)) s.layout = 'full';
    if ((s.layout === 'full' || s.layout === 'frame') && (s.facts.length > 4 || much)) s.layout = 'split';
    return s;
  }
  // The church carries its own cross, the mosque its crescent and the rings are rings.
  if ((s.art === 'church' && s.mark === 'cross') || (s.art === 'mosque' && s.mark === 'crescent') || (s.art === 'rings' && s.mark === 'rings')) delete s.mark;
  // A panel in the middle would hide the one thing the picture shows.
  if (s.layout === 'frame' && ART[s.art].middle) s.layout = 'full';
  // A pattern without a quiet place can't have words straight on it.
  if (s.layout === 'full' && ART[s.art].full) s.layout = s.format === 'book' || s.format === 'album' || (s.art === 'flowers' && s.facts.length <= 4) ? 'frame' : 'split';
  if ((s.layout === 'full' || s.layout === 'frame') && s.facts.length > 4) s.layout = 'split';
  return s;
}

export const coloursOf = (s: PosterSpec): Colours => (typeof s.colours === 'string' ? COLOURS[s.colours] ?? COLOURS.night : s.colours);

// ------------------------------------------------------------------ nothing made up

const plain = (t: string) => t.normalize('NFKC').toLowerCase().replace(/[’‘]/g, "'");
const MONTH = /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?|mon(?:day)?|tues?(?:day)?|wed(?:nesday)?|thur?s?(?:day)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b/g;
const LINK = /[\w.+-]+@[\w-]+\.[\w.]+|@[\w.]{3,}|\b(?:https?:\/\/)?(?:www\.)?[\w-]+\.(?:com|org|net|ng|io|co|app|africa|gov|edu|info|me|tv|shop|store|uk|gh|ke|za)\b[\w/.-]*/gi;
const digits = (t: string) => [...t.matchAll(/\d[\d.,:]*\d|\d/g)].map((m) => m[0].replace(/[^\d]/g, ''));

/** The numbers, days, links and handles in a text that are nowhere in what the user said. */
export function madeUp(text: string, said: string): string[] {
  const s = plain(said), all = digits(s), run = all.join(' '), out: string[] = [];
  const joined = s.replace(/[^\d]+/g, '');
  for (const m of plain(text).matchAll(/\d[\d.,:]*\d|\d/g)) {
    const d = m[0].replace(/[^\d]/g, ''), short = d.replace(/^0+|(?<=\d{1,2})00$/g, '');
    // "7:00" for "7pm", "15,000" for "15k".
    const same = all.includes(d) || (short && all.includes(short)) || (d.length >= 6 && joined.includes(d)) || (/000$/.test(d) && new RegExp(`\\b${d.slice(0, -3)}\\s?k\\b`).test(s));
    if (!same && !run.split(' ').some((x) => x === d)) out.push(m[0]);
  }
  const has = new Set([...s.matchAll(MONTH)].map((m) => m[1].slice(0, 3)));
  for (const m of plain(text).matchAll(MONTH)) if (!has.has(m[1].slice(0, 3)) && !/^(may|mar|sat|sun|wed|fri|mon)$/.test(m[1])) out.push(m[1]);
  for (const m of plain(text).matchAll(LINK)) if (!s.replace(/\s+/g, '').includes(m[0].replace(/^https?:\/\/(www\.)?/, ''))) out.push(m[0]);
  return [...new Set(out)];
}

/** Words that name a faith, or its places and days. Nobody gets a cross or a crescent because of their name, language or country. */
const CHRISTIAN = /\b(?:church(?:es)?|cross|crucifix|christ\w*|jesus|gospel|bible|biblical|pastor|priest|bishop|reverend|rev|parish|cathedral|chapel|choir|easter|christmas|xmas|pentecost\w*|catholic|anglican|baptist|methodist|deeper life|redeemed|holy (?:matrimony|communion|spirit)|crusade|saint|st\.? [a-z]+'?s|coci|ujami'?a|ṣọ́ọ̀ṣì|iglesia|église|kirche|igreja)\b/iu;
const MUSLIM = /\b(?:mosques?|masjid|masallaci|mosqu[eé]e|mezquita|moschee|muslims?|islam\w*|nik+ah?|nikkah|walima\w*|ramadh?an|eid|sallah|qur'?an\w*|koran|imam|sheikh|shaykh|malam|hajj|umrah|crescent|da'?wah|tafsir|maulid|mawlid|jumu?'?ah?t?)\b|[\u0600-\u06ff]*(?:مسجد|رمضان|نكاح|زفاف إسلامي|عيد الفطر|عيد الأضحى|إسلام|قرآن)/iu;

/** Takes off what the user did not say. Returns the poster and what was removed. */
export function honest(spec: PosterSpec, said: string): { spec: PosterSpec; removed: string[] } {
  const removed: string[] = [], out: PosterSpec = { ...spec, facts: [] };
  for (const q of spec.facts) { if (madeUp(`${q.label ?? ''} ${q.value}`, said).length) removed.push(q.value); else out.facts.push(q); }
  for (const k of ['over', 'line', 'action', 'by'] as const) if (out[k] && madeUp(out[k]!, said).length) { removed.push(out[k]!); delete out[k]; }
  const other = { church: !CHRISTIAN.test(said), mosque: !MUSLIM.test(said) } as Record<string, boolean>;
  if (other[out.art]) { out.art = /wedding|marr|bride|groom|engage|anniversary/i.test(said) ? 'flowers' : 'horizon'; }
  if ((out.mark === 'cross' && other.church) || (out.mark === 'crescent' && other.mosque)) delete out.mark;
  return { spec: fitting(out), removed };
}
