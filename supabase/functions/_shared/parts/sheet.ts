// Reading a maker's data sheet (docs/PARTS_LIBRARY.md): the PDF is opened at the address the parts library has, its tables are put
// back into rows, and the passages that answer the question are given to the model with their page numbers. Nothing is stored: a
// sheet stays in memory for a while. A maker that refuses is named as such; ARO never fills in figures from memory instead.

import { getDocumentProxy } from 'npm:unpdf@0.12.1';
import { assertPublicUrl } from '../web.ts';

const MAX_BYTES = 25 * 1024 * 1024;
/** Edge Functions have about two seconds of computing for a request. */
const READ_MS = 1_100;
const FETCH_MS = 12_000;
const KEEP_MS = 60 * 60 * 1000;
const KEEP = 12;

export interface Sheet {
  url: string;
  pages: number;
  /** Page number -> its text, a table row in each line with " | " between the cells. Long sheets are not read whole. */
  text: Map<number, string>;
}
export interface Passage {
  page: number;
  text: string;
}
export interface SheetDeps {
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** The most time for opening it. */
  timeoutMs?: number;
}
/** With a reason that can be shown to the user. */
export class SheetError extends Error {}

const kept = new Map<string, { at: number; sheet: Sheet }>();
export const clearSheets = () => kept.clear();

interface Item { str?: string; transform: number[]; width: number }

/** Signs that many data sheets take from the old Symbol font, and stray control codes. */
const SYMBOL: Record<number, string> = { 0xb1: '±', 0xb0: '°', 0xa3: '≤', 0xb3: '≥', 0xb7: '•', 0x57: 'Ω', 0x6d: 'µ', 0x44: 'Δ', 0x71: 'θ', 0x2d: '-', 0xb4: '×', 0x61: 'α', 0x62: 'β', 0x70: 'π', 0x74: 'τ', 0x2b: '+', 0x3d: '=' };
// deno-lint-ignore no-control-regex
const signs = (s: string) => s.replace(/[\uf020-\uf0ff]/g, (c) => SYMBOL[c.charCodeAt(0) - 0xf000] ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ');

/** The lines of a page as they stand on the paper, with " | " where the columns of a table are apart. */
export function pageRows(items: Item[]): string {
  const all = items.filter((i) => i.str?.trim()).map((i) => ({ s: signs(i.str!), x: i.transform[4], y: i.transform[5], w: i.width, h: Math.abs(i.transform[3]) || Math.abs(i.transform[0]) || 8 }));
  all.sort((a, b) => b.y - a.y || a.x - b.x);
  const lines: (typeof all)[] = [];
  for (const i of all) {
    const l = lines.at(-1);
    if (l && Math.abs(l[0].y - i.y) <= Math.max(2, Math.min(l[0].h, i.h) * 0.45)) l.push(i);
    else lines.push([i]);
  }
  return lines.map((l) => {
    let line = '', end = NaN;
    for (const i of l.sort((a, b) => a.x - b.x)) {
      const gap = i.x - end;
      line += (gap > i.h * 1.1 ? ' | ' : gap > i.h * 0.18 ? ' ' : '') + i.s;
      end = i.x + i.w;
    }
    return line.replace(/\s+/g, ' ').trim();
  }).join('\n');
}

/** Sections that hold the figures people ask for. */
const FIGURES = /absolute|maximum ratings|recommended|operating conditions|electrical (?:characteristics|specifications?)|specifications?|dc characteristics|thermal|power consumption|pin (?:configuration|functions?|description|assignments?|out)|typical application/i;

/** The order to read a long sheet in: its first pages, then the ratings, the sections about the question, and the rest. */
// deno-lint-ignore no-explicit-any
async function readingOrder(pdf: any, wanted: RegExp | null): Promise<number[]> {
  const n = pdf.numPages as number, first = Array.from({ length: Math.min(8, n) }, (_, i) => i + 1);
  if (n <= 40) return Array.from({ length: n }, (_, i) => i + 1);
  // deno-lint-ignore no-explicit-any
  const marks: { title: string; dest: any }[] = [];
  // deno-lint-ignore no-explicit-any
  const walk = (nodes: any[], depth: number) => {
    for (const o of nodes ?? []) {
      if (marks.length < 5_000) marks.push({ title: String(o.title), dest: o.dest });
      if (depth < 5) walk(o.items, depth + 1);
    }
  };
  walk(await pdf.getOutline().catch(() => null), 0);
  const of = async (re: RegExp, most: number) => {
    const pages: number[] = [];
    for (const m of marks.filter((x) => re.test(x.title)).slice(0, most)) {
      try {
        const dest = typeof m.dest === 'string' ? await pdf.getDestination(m.dest) : m.dest;
        if (!dest?.[0]) continue;
        const at = typeof dest[0] === 'number' ? dest[0] + 1 : (await pdf.getPageIndex(dest[0])) + 1;
        pages.push(at, at + 1, at + 2);
      } catch { /* a bookmark that leads nowhere */ }
    }
    return pages;
  };
  return [...new Set([
    ...first, ...await of(/absolute|maximum ratings|recommended operating|electrical spec|electrical char/i, 12), ...(wanted ? await of(wanted, 25) : []), ...await of(FIGURES, 25), ...Array.from({ length: n }, (_, i) => i + 1),
  ])].filter((p) => p <= n);
}

/** ST moved its data sheets; the document number in the old address still leads to them. */
export function presentAddress(url: string): string {
  const st = url.match(/^https?:\/\/(?:www\.)?st\.com\/(?!resource\/).*?((?:CD|DM)\d{8}\.pdf)/i);
  return st ? `https://www.st.com/resource/en/datasheet/${st[1]}` : url;
}

const host = (url: string) => new URL(url).hostname.replace(/^www\./, '');

async function download(raw: string, deps: SheetDeps): Promise<{ url: string; bytes: Uint8Array }> {
  const doFetch = deps.fetchImpl ?? fetch, signal = AbortSignal.timeout(deps.timeoutMs ?? FETCH_MS);
  let url = assertPublicUrl(presentAddress(raw)), res: Response | undefined;
  try {
    for (let hop = 0; hop < 6; hop++) {
      res = await doFetch(url.toString(), { headers: { 'user-agent': 'Mozilla/5.0 (compatible; ARO-AI/1.0)', accept: 'application/pdf,*/*;q=0.5' }, redirect: 'manual', signal });
      const to = res.headers.get('location');
      if (res.status < 300 || res.status >= 400 || !to) break;
      await res.body?.cancel().catch(() => {});
      url = assertPublicUrl(new URL(to, url).toString());
    }
    if (!res?.ok || !res.body) throw new SheetError(`${host(raw)} didn't give the data sheet to ARO (answer ${res?.status ?? 'none'}).`);
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!size && value.length >= 4 && new TextDecoder().decode(value.subarray(0, 1024)).indexOf('%PDF') < 0) {
        await reader.cancel().catch(() => {});
        throw new SheetError(`${host(raw)} answered with a web page instead of the data sheet.`);
      }
      chunks.push(value);
      if ((size += value.length) > MAX_BYTES) {
        await reader.cancel().catch(() => {});
        throw new SheetError('This data sheet is too large to read.');
      }
    }
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) bytes.set(c, at), at += c.length;
    return { url: url.toString(), bytes };
  } catch (e) {
    if (e instanceof SheetError) throw e;
    throw new SheetError(signal.aborted ? `${host(raw)} was too slow.` : `${host(raw)} couldn't be reached.`);
  }
}

/** Opens a data sheet. Throws SheetError with the reason when it can't be read. */
export async function readSheet(raw: string, question: string, deps: SheetDeps = {}): Promise<Sheet> {
  const now = deps.now ?? Date.now, terms = questionTerms(question);
  const hit = kept.get(raw);
  if (hit && now() - hit.at < KEEP_MS && (hit.sheet.text.size === hit.sheet.pages || !terms.length)) return hit.sheet;
  const { url, bytes } = await download(raw, deps);
  // deno-lint-ignore no-explicit-any
  let pdf: any;
  try {
    pdf = await getDocumentProxy(bytes);
  } catch {
    throw new SheetError('This data sheet is protected or damaged.');
  }
  const sheet: Sheet = { url, pages: pdf.numPages, text: new Map() };
  const wanted = terms.length ? new RegExp(terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i') : null;
  const start = performance.now();
  for (const n of await readingOrder(pdf, wanted)) {
    if (performance.now() - start > READ_MS) break;
    const text = pageRows((await (await pdf.getPage(n)).getTextContent()).items);
    if (text) sheet.text.set(n, text);
  }
  await pdf.destroy?.().catch(() => {});
  if ([...sheet.text.values()].join('').length < 200) throw new SheetError('This data sheet is a scan without text.');
  if (kept.size >= KEEP) kept.delete(kept.keys().next().value!);
  kept.set(raw, { at: now(), sheet });
  return sheet;
}

const IDLE = new Set(('the and for with from what which how much many does can this that are was will should would could have has its use used using need want give tell show about when where why who between into than then them they there their here your you ' +
  'part chip data sheet datasheet please maximum minimum max min value values explain connect circuit design make').split(' '));
/** What data sheets call the things people ask about. */
const CALLED: [RegExp, string[]][] = [
  [/\b(?:max(?:imum)?|limit|handle|survive|burn|destroy|too much|rating|safe|withstand)\b/i, ['absolute maximum', 'maximum ratings', 'recommended operating']],
  [/\b(?:supply|power it|powered|run (?:on|from)|vcc|vdd|volts?|voltage|[\d.]+ ?v)\b/i, ['supply voltage', 'operating voltage', 'recommended operating', 'operating conditions', 'input voltage']],
  [/\b(?:current|amps?|ma|draw|consum\w*|battery|power|source|sink|drive)\b/i, ['supply current', 'output current', 'sourced', 'sunk', 'quiescent', 'current consumption', 'power dissipation', 'collector current', 'drain current']],
  [/\b(?:hot|heat\w*|temperature|cool\w*|thermal)\b/i, ['thermal resistance', 'junction temperature', 'operating temperature', 'power dissipation', 'RθJA']],
  [/\b(?:fast|speed|frequency|clock|hz|khz|mhz|bandwidth)\b/i, ['frequency', 'clock', 'bandwidth', 'switching']],
  [/\b(?:pins?|pin ?out|wir(?:e|ing)|connect\w*|hook)\b/i, ['pin functions', 'pin description', 'pin configuration', 'typical application']],
  [/\b(?:accura\w+|precis\w+|error|tolerance)\b/i, ['accuracy', 'tolerance']],
  [/\b(?:gain|hfe|beta)\b/i, ['current gain', 'hFE', 'gain']],
  [/\b(?:drop ?out|headroom)\b/i, ['dropout']],
  [/\b(?:address|i2c|spi|register)\b/i, ['slave address', 'I2C address', 'register map', 'device address']],
  [/\b(?:capacitors?|bypass|decoupl\w+)\b/i, ['bypass', 'decoupling', 'capacitor']],
  [/\b(?:formula|calculate|set|adjust|resistors?|divider)\b/i, ['equation', 'calculated', 'R1', 'R2', '1 + r2']],
  [/\b555\b|astable|oscillat\w+/i, ['astable', '1.44']],
  [/\baddress(?:es)?\b/i, ['slave address', '0x', '7-bit']],
  [/\bsleep\b/i, ['sleep current', 'sleep mode', 'standby']],
  [/\b(?:5 ?v|3\.3 ?v) tolerant|take 5 ?v/i, ['tolerant', 'FT']],
];

/** The words to look for, of the question and of the field. */
export function questionTerms(question: string): string[] {
  const own = (question.match(/[A-Za-z][A-Za-z0-9_-]{2,}/g) ?? []).filter((w) => !IDLE.has(w.toLowerCase()) && !/\d{3}/.test(w)).slice(0, 12);
  return [...new Set([...CALLED.flatMap(([re, names]) => (re.test(question) ? names : [])), ...own])];
}

const HEADING = /^(?:table \d+[.:]? ?)?[\d. |]*(?:absolute )?maximum ratings\b|^(?:table \d+[.:]? ?)?[\d. |]*(?:current|voltage) characteristics\b/im;
const PAPERWORK = /tape and reel|package option addendum|orderable|ordering information|revision history|important notice|dimension|soldering|marking diagram/i;
const NUMBERS = /\d(?:\.\d+)? ?\|? ?(?:[mkµμunp]?[VAWFsΩ]|[kMG]?Hz|°C|%|mW)(?![A-Za-z])/g;

/** The passages that answer the question, in the order of the sheet. About limits, the table of maximum ratings is always one of them. */
export function passagesFor(sheet: Sheet, question: string, maxChars = 5_500): Passage[] {
  const terms = questionTerms(question).map((t) => t.toLowerCase());
  const pieces: { page: number; at: number; text: string; low: string; score: number }[] = [];
  for (const [page, text] of sheet.text) {
    // Lists of contents name everything and say nothing.
    if ((text.match(/\.{6,}|(?:\. ){5,}/g) ?? []).length > 5) continue;
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i += 12) {
      const part = lines.slice(Math.max(0, i - 2), i + 18).join('\n').slice(0, 1_500);
      pieces.push({ page, at: i, text: part, low: part.toLowerCase(), score: 0 });
      if (i + 18 >= lines.length) break;
    }
  }
  // A word that stands on every page says little about where the answer is.
  for (const t of terms) {
    const having = pieces.filter((p) => p.low.includes(t));
    const weight = Math.log(1 + pieces.length / (1 + having.length)) * (t.includes(' ') ? 1.4 : 1);
    for (const p of having) p.score += weight * (1 + Math.min(2, p.low.split(t).length - 2) * 0.25);
  }
  for (const p of pieces) {
    if (p.score) p.score += Math.min(20, (p.text.match(NUMBERS) ?? []).length) * 0.1 + (HEADING.test(p.text) ? 1.5 : 0) - (PAPERWORK.test(p.text) && !HEADING.test(p.text) ? 5 : 0);
  }
  const ranked = pieces.filter((p) => p.score > 0).sort((a, b) => b.score - a.score || a.page - b.page);
  if (/\b(?:max\w*|limits?|handle|survive|withstand|safe\w*|rating|power(?:ed)?|supply|volts?|voltage|current|amps?|source|sink|drive|connect|[\d.]+ ?m?[va])\b/i.test(question)) {
    // From the heading of the table on, wherever on the page it stands.
    const ratings = [...sheet.text].flatMap(([page, text]) => {
      const lines = text.split('\n');
      return lines.flatMap((l, at) => {
        if (!/\b(?:absolute )?maximum ratings\b|\babsolute maximum\b/i.test(l) || l.length > 90 || /\.{4,}/.test(l)) return [];
        const part = lines.slice(at, at + 26).join('\n').slice(0, 1_700);
        return [{ p: { page, at, text: part, low: '', score: 0 }, n: (part.match(NUMBERS) ?? []).length + (part.match(/\| [-−–+±]?\d[\d.]*(?= \||$)/gm) ?? []).length }];
      });
    }).sort((a, b) => b.n - a.n)[0];
    if (ratings && ratings.n >= 3) ranked.unshift(ratings.p);
  }
  const out: typeof pieces = [];
  let size = 0;
  for (const p of ranked) {
    // Two pieces of the same place would say the same twice.
    if (size + p.text.length > maxChars || out.some((o) => o === p || (o.page === p.page && Math.abs(o.at - p.at) < 12))) continue;
    out.push(p);
    size += p.text.length;
    if (out.length >= 7) break;
  }
  return out.sort((a, b) => a.page - b.page || a.at - b.at).map(({ page, text }) => ({ page, text }));
}

const plain = (s: string) => s.replace(/[−–—]/g, '-').replace(/(\d)[  ,](?=\d{3}\b)/g, '$1');

/**
 * Figures an answer takes from a page that doesn't have them. The answer marks what it quotes as [LM317 p. 6]; every figure
 * with a unit before the mark, in the same sentence or table row, has to stand on that page.
 */
export function wrongQuotes(answer: string, sheets: { name: string; sheet: Sheet }[]): { figure: string; name: string; page: number }[] {
  const out: { figure: string; name: string; page: number }[] = [];
  for (const line of answer.split('\n')) {
    let from = 0;
    for (const m of line.matchAll(/\[([\w./+-]+),? p(?:age|\.)? ?(\d{1,4})\]/g)) {
      const before = line.slice(from, m.index).split(/(?<=[.!?])\s+(?=[A-Z])/).at(-1)!;
      from = m.index! + m[0].length;
      const s = sheets.find((x) => x.name.toLowerCase() === m[1].toLowerCase()) ?? (sheets.length === 1 ? sheets[0] : undefined);
      const page = Number(m[2]), text = s?.sheet.text.get(page);
      if (!s) continue;
      const numbers = new Set((plain(text ?? '').match(/\d+(?:\.\d+)?/g) ?? []).map(Number));
      for (const f of plain(before).matchAll(/(\d+(?:\.\d+)?) ?([mkµunp]?[VAWFs]|[mk]?Ω|[kMG]?Hz|°C|%|mW)(?![A-Za-z])/g)) {
        const n = Number(f[1]);
        // The same figure in the next larger or smaller unit is the same figure.
        if (![n, n * 1000, n / 1000].some((x) => numbers.has(Number(x.toPrecision(12))))) out.push({ figure: f[0], name: s.name, page });
      }
    }
  }
  return out;
}
