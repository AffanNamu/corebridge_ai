// ARO's parts library (docs/PARTS_LIBRARY.md): some 20,900 real electronic parts with their pins, packages and the maker's data
// sheet. One place for the whole app: the chat, ARO Code, the Workspace, ARO Vision and Electronics Studio look parts up here.

import type { Db } from '../db.ts';

/** [number, name, kind, other uses] */
export type Pin = [string, string, string, string[]?];
export interface Part {
  id: number;
  name: string;
  lib: string;
  about: string;
  /** The address of the maker's data sheet, or ''. */
  sheet: string;
  package: string;
  pin_count: number;
  pins?: Pin[];
}
/** exact: this very part. order: the library's part, asked for with an ordering code. family: parts that begin like this. mention: parts that name it. */
export type Match = 'exact' | 'order' | 'family' | 'mention' | 'none';
export interface Found {
  /** As the user wrote it. */
  asked: string;
  match: Match;
  total: number;
  parts: Part[];
}

export const partKey = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Quantities and other things with letters and digits that are no part. */
const QUANTITY = /^[\d.,/+-]+(?:[kmunpfg]|meg)?(?:[vawhfjtnbsk]|ohms?|hz|va|wh|ah|db[a-z]*|bits?|bytes?|bps|baud|[kmgt]i?b|[mkc]?m|mil|in|sps|rpm|ppm|pins?|ch|x|s|ms|us|ns|st|nd|rd|th|d|p|awg|layers?|ways?)?\d{0,2}$/i;
const OTHER = /^(?:rs-?(?:232|422|485)|(?:usb|hdmi|ddr|lpddr|pcie?|cat|mp|h\.?26|ipv|ieee|iso|iec|en|din|ip|covid|web|utf|sha|md|base|gpt|claude|win|windows|ios|iphone|ipad|galaxy|core|cortex|arm|armv|rv|x|i|q|v|r|c|l|d|u|j|led|pin|gpio|adc|dac|pwm|uart|spi|i2c|can|int|io|vcc|vdd|out|in|a|b|p[a-k]|class|type|part|step|fig|figure|table|page|chapter|version|sot|sod|to|so|soic|ssop|tssop|msop|qfn|dfn|tqfp|lqfp|qfp|bga|dip|dpak|do|smd|0x)[-_ ]?\d[\da-z.-]*)$/i;
/** Makers write these before a standard number; the library doesn't. */
const MAKER = /^(?:SN|CD|MC|HEF|HCF|TC|MM|DM|HD|M|NTE)(?=(?:74|54|4\d{3}|14\d{3})[A-Z0-9]*$)/;

/** What may be part numbers in a message, in their order: only the library decides whether they are. */
export function partNames(text: string, max = 6): string[] {
  const out: string[] = [];
  for (const m of text.slice(0, 20_000).matchAll(/(?<![\w@/.-])[A-Za-z0-9][A-Za-z0-9_+./-]{2,38}/g)) {
    // "2N7000/2N7002" is two parts, "3.3V/500mA" two quantities, "MCP3008-I/P" one part.
    const pieces = m[0].split('/').map((x) => x.replace(/[_+.-]+$/, '')).filter(Boolean);
    for (const word of pieces.length > 1 && pieces.every((x) => QUANTITY.test(x) || (partKey(x).length >= 4 && /\d/.test(x))) ? pieces : [pieces.join('/')]) {
      const k = partKey(word);
      if (k.length < 4 || k.length > 30 || !/\d/.test(k) || !/[A-Z]/.test(k) || QUANTITY.test(word) || OTHER.test(word) || /^\d+(?:-\d+)+$/.test(word)) continue;
      if (!out.some((o) => partKey(o) === k)) out.push(word);
      if (out.length >= max) return out;
    }
  }
  return out;
}

/** Looks the names up. Those the library doesn't know come back with the match "none". */
export async function findParts(db: Db, names: string[], limit = 6): Promise<Found[]> {
  const asked = names.map((n) => ({ asked: n, keys: [...new Set([partKey(n), partKey(n).replace(MAKER, '').replace(/^14(?=\d{3})/, '4')])].filter((k) => k.length >= 4) }));
  const keys = [...new Set(asked.flatMap((a) => a.keys))].slice(0, 12);
  if (!keys.length) return names.map((n) => ({ asked: n, match: 'none', total: 0, parts: [] }));
  const rows = await db.rpc<{ key: string; match: Match; total: number; parts: Part[] }[]>('aro_parts_find', { p_keys: keys, p_limit: limit }) ?? [];
  const order: Match[] = ['exact', 'order', 'family', 'mention', 'none'];
  return asked.map((a) => {
    const best = a.keys.map((k) => rows.find((r) => r.key === k)).filter((r) => !!r).sort((x, y) => order.indexOf(x!.match) - order.indexOf(y!.match))[0];
    return { asked: a.asked, match: best?.match ?? 'none', total: best?.total ?? 0, parts: best?.parts ?? [] };
  });
}

/** What people say, and how makers write it. */
const SAME: [RegExp, string][] = [
  [/\b(?:ldo|low[- ]?drop-?out)\b/gi, 'ldo|low dropout|low drop out'], [/\b(?:step[- ]?down|buck)\b/gi, 'buck|step down'], [/\b(?:step[- ]?up|boost)\b/gi, 'boost|step up'],
  [/\b(?:op-?amps?|operational amplifiers?)\b/gi, 'operational amplifier|op amp|opamp'], [/\bmicro-?controllers?\b/gi, 'mcu|microcontroller'],
  [/\b(?:nmos|n[- ]channel mosfets?)\b/gi, 'n channel mosfet|nmos'], [/\b(?:pmos|p[- ]channel mosfets?)\b/gi, 'p channel mosfet|pmos'], [/\b(?:lithium|li-?ion|lipo)\b/gi, 'li ion|lithium|lipo'],
];
const EMPTY = new Set('a an the and or of for with without in on to from by at is are i we me my need want find show give which what some any part parts chip chips ic component components electronic good best cheap small please that can around about output input'.split(' '));

/** The words of a search as the library has them: "3.3 V LDO, 500 mA" -> "3.3V", "ldo|low dropout|low drop out", "500mA|500-mA|0.5A". */
export function searchTerms(text: string): string[] {
  const fixed: string[] = [];
  let t = text.slice(0, 300).replace(/[|]/g, ' ').replace(/µ/g, 'u').replace(/(\d)\s+(?=(?:[mkunp]?[vawhf]|[kmg]?hz|k?ohms?)\b)/gi, '$1');
  for (const [a, b] of SAME) t = t.replace(a, () => ` \u0001${fixed.push(b) - 1}\u0001 `);
  const out: string[] = [];
  for (const w of t.split(/[^A-Za-z0-9.+\-\u0001]+/)) {
    const kept = w.match(/^\u0001(\d+)\u0001$/);
    if (kept) {
      out.push(fixed[Number(kept[1])]);
      continue;
    }
    const word = w.replace(/^[.+-]+|[.+-]+$/g, '');
    if (!word || EMPTY.has(word.toLowerCase())) continue;
    const amps = word.match(/^(\d+(?:\.\d+)?)(m?)A$/i);
    if (amps) {
      const a = amps[2] ? Number(amps[1]) / 1000 : Number(amps[1]);
      out.push([`${Math.round(a * 1e6) / 1000}mA`, `${Math.round(a * 1e6) / 1000}-mA`, ...(a >= 0.1 ? [`${a}A`, `${a}-A`] : [])].join('|'));
    } else out.push(/^[a-z]{4,}s$/i.test(word) && !/(?:ss|us|is|as)$/i.test(word) ? word.slice(0, -1) : word);
  }
  return [...new Set(out)].slice(0, 12);
}

export async function searchParts(db: Db, text: string, opts: { lib?: string; limit?: number; offset?: number } = {}): Promise<{ whole: boolean; parts: Part[] }> {
  const r = await db.rpc<{ whole: boolean; parts: Part[] }>('aro_parts_search', { p_terms: searchTerms(text), p_lib: opts.lib ?? null, p_limit: opts.limit ?? 20, p_offset: opts.offset ?? 0 });
  return r ?? { whole: false, parts: [] };
}

const pinText = (p: Pin, uses: string[] = []) => `${p[0]} ${p[1] || '(no name)'}${p[2] && p[2] !== 'passive' ? ` (${p[2]})` : ''}${uses.length ? ` = ${uses.join(', ')}` : ''}`;

/** A part for the model: every pin of a small part; of a large one the supply pins and those the question is about. */
export function partText(p: Part, question = ''): string {
  const pins = p.pins ?? [];
  const words = [...new Set((question.toUpperCase().match(/[A-Z][A-Z0-9_]{1,}\d*/g) ?? []).filter((w) => w.length >= 3 && !['THE', 'PIN', 'PINS', 'WHICH', 'WHAT', 'AND', 'FOR', 'HOW', 'CAN', 'USE', 'WITH', 'ARE', 'CONNECT'].includes(w)))];
  const uses = (x: Pin) => (x[3] ?? []).filter((u) => words.some((w) => u.toUpperCase().split(/[^A-Z0-9]+/).some((part) => part === w || part.replace(/\d+$/, '') === w)));
  const small = pins.length <= 48;
  const listed = small ? pins : pins.filter((x) => x[2].startsWith('power') || uses(x).length || words.some((w) => x[1].toUpperCase().split(/[^A-Z0-9]+/).includes(w)));
  const text = listed.slice(0, 90).map((x) => pinText(x, uses(x).slice(0, 6))).join('; ');
  return [
    `${p.name}${p.package ? ` in ${p.package}` : ''}: ${p.about || p.lib.replace(/_/g, ' ')}.`,
    small ? `Pins (${pins.length}): ${text}.` : `${pins.length} pins. The supply pins and those this question is about: ${text}.`,
    p.sheet ? `Data sheet: ${p.sheet}` : 'No data sheet address in the library.',
  ].join('\n');
}
