// The limits of a transistor or diode, read by code from the table of maximum ratings in the maker's data sheet
// (docs/PARTS_LIBRARY.md). A circuit design states what each part may bear; here that is compared with what the maker says. When
// the table can't be read without doubt the answer is "not found", never a guess.

import type { Db } from '../db.ts';
import type { CircuitDesign } from '../electronics/design.ts';
import { findParts, partKey, partNames } from './find.ts';
import { readSheet, type Sheet, type SheetDeps, SheetError } from './sheet.ts';

export type Limit = 'volts' | 'amps' | 'gate_volts';
export type Kind = 'Q' | 'M' | 'D';
export interface Rating { value: number; page: number }

/** The words of a row, its sign when that stands in a cell of its own, and what makes it another row. */
const ROWS: Record<Kind, Partial<Record<Limit, [words: RegExp, sign: RegExp, not: RegExp]>>> = {
  Q: {
    volts: [/collector.{0,12}emitter.{0,12}volt/i, /^V ?CEO$/i, /saturation|(?:^| )V ?CE[SRXV](?: |$)/i],
    amps: [/collector.{0,12}current/i, /^I ?C$/i, /peak|pulse|cut-?off|base current/i],
  },
  M: {
    volts: [/drain.{0,12}source (?:breakdown )?volt/i, /^V ?DSS?$/i, /gate|on-state|diode/i],
    amps: [/continuous.{0,9}drain|drain.{0,9}current/i, /^I ?D$/i, /puls|peak|leakage|avalanche/i],
    gate_volts: [/gate.{0,12}source.{0,9}volt/i, /^V ?GSS?M?$/i, /non.?repetitive|threshold|transient/i],
  },
  D: {
    volts: [/(?:repetitive|reverse|blocking).{0,24}volt/i, /^V ?RRM$/i, /rms|non.?repetitive|change|surge/i],
    amps: [/(?:average|continuous|forward|rectified).{0,40}current/i, /^I ?[FO] ?(?:\(? ?AV ?\)?)?$/i, /surge|peak|reverse current|leakage|voltage/i],
  },
};
const plain = (s: string) => s.replace(/[−–—]/g, '-').replace(/(\d) (?=\d{3}(?!\d))/g, '$1');
const cells = (line: string) => plain(line).split(' | ').map((c) => c.trim());
/** A cell that is a value and nothing else. */
const VALUE = /^(?:±|\+\/-|[+-])? ?(\d+(?:\.\d+)?)(?: ?(k?V|m?A|µA|uA)(?:dc)?)?(?: ?\d?\))?$/;
const UNIT = /^(k?V|m?A)(?:dc)?$/;
/** A part number in the head of a table or at the beginning of a row. */
const names = (line: string) => line.toUpperCase().split(/[\s|,/]+/).map(partKey).filter((w) => w.length >= 3 && /\d/.test(w) && /[A-Z]/.test(w) && !/^\d+[A-Z]{1,2}$/.test(w));
const same = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)) && !/^\d/.test((a.length > b.length ? a.slice(b.length) : b.slice(a.length))));

/** The tables of maximum ratings, from their heading on, the fullest first. */
function tables(sheet: Sheet): { page: number; lines: string[] }[] {
  return [...sheet.text].flatMap(([page, text]) => {
    const all = text.split('\n');
    return all.flatMap((l, at) => {
      if (!/\b(?:absolute )?maximum ratings\b/i.test(l) || l.length > 110 || /\.{4,}/.test(l)) return [];
      const lines = all.slice(at + 1, at + 40), end = lines.findIndex((x) => /^(?:[\d. |]*)(?:electrical characteristics|thermal characteristics|recommended operating)/i.test(x));
      return [{ page, lines: end > 3 ? lines.slice(0, end) : lines }];
    });
  }).map((t) => ({ ...t, n: t.lines.flatMap(cells).filter((c) => VALUE.test(c)).length })).filter((t) => t.n >= 2).sort((a, b) => b.n - a.n);
}

/** What the maker allows for this part, or undefined when the table doesn't say it without doubt. */
export function ratingOf(sheet: Sheet, name: string, kind: Kind, limit: Limit): Rating | undefined {
  const rule = ROWS[kind][limit], me = partKey(name);
  if (!rule) return undefined;
  // Conditions such as "(IC = 0)" or "VGS = 10 V" name other quantities.
  const bare = (l: string) => plain(l).replace(/\([^)]*=[^)]*\)/g, ' ');
  const has = ([words, sign]: [RegExp, RegExp, RegExp], l: string) => words.test(bare(l)) || cells(l).some((c) => sign.test(c));
  const is = (l: string) => has(rule, l) && !rule[2].test(bare(l));
  const others = Object.entries(ROWS[kind]).filter(([k]) => k !== limit).map(([, r]) => r!);
  const other = (l: string) => !is(l) && (others.some((r) => has(r, l)) || rule[2].test(bare(l)) || /dissipation|temperature range|base current|emitter.{0,3}base/i.test(l));
  for (const { page, lines } of tables(sheet).slice(0, 4)) {
    const head = lines.slice(0, 7).map(names).find((h) => h.some((x) => same(x, me))) ?? [];
    for (let i = 0; i < lines.length; i++) {
      if (!is(lines[i])) continue;
      const pick = (line: string): number[] | null => {
        // What stands after the unit belongs to a drawing beside the table.
        const row = cells(line), unit = row.findIndex((c, k) => UNIT.test(c) && row.slice(0, k).some((x) => VALUE.test(x)));
        const found = (unit > 0 ? row.slice(0, unit) : row).map((c) => c.match(VALUE)).filter((m) => !!m);
        return found.length ? found.map((m) => Number(m![1]) * (m![2]?.startsWith('m') ? 1e-3 : m![2]?.startsWith('k') ? 1e3 : 1)) : null;
      };
      // The row itself; or the rows under it that name the parts; or the ones around it, when its words take more than one line.
      let at = i, values = pick(lines[i]);
      if (!values) {
        const under: number[] = [];
        for (let k = i + 1; k <= i + 7 && k < lines.length && !other(lines[k]); k++) under.push(k);
        // "BC817 | 45" under the row, or half above and half under it.
        const parts = [...under, i - 1].filter((k) => k >= 0 && names(cells(lines[k])[0]).length && pick(lines[k]));
        if (parts.length) {
          const mine = parts.find((k) => names(cells(lines[k])[0]).some((x) => same(x, me)));
          if (mine === undefined) continue;
          at = mine;
        } else {
          const near = [...(i > 0 && !is(lines[i - 1]) && !other(lines[i - 1]) ? [i - 1] : []), ...under.slice(0, 3)].filter((k) => pick(lines[k]));
          const k = near.find((n) => /T ?[ACJL] ?= ?\+?25/i.test(lines[n])) ?? near.find((n) => n > i);
          if (k === undefined) continue;
          at = k;
        }
        values = pick(lines[at]);
      }
      if (!values) continue;
      const where = head.findIndex((x) => x === me) >= 0 ? head.indexOf(me) : head.findIndex((x) => same(x, me));
      const value = values.length === 1 || new Set(values).size === 1 ? values[0] : head.length === values.length && where >= 0 ? values[where] : undefined;
      if (value === undefined || !value) continue;
      // One value under a head of several parts holds for all of them; one value in a sheet about others proves nothing.
      if (at === i && values.length === 1 && head.length === 0 && lines.slice(0, 5).some((l) => names(l).filter((x) => x.slice(0, 2) === me.slice(0, 2)).length >= 2)) continue;
      const around = [lines[at], lines[i], ...lines.slice(at + 1, at + 4), ...lines.slice(Math.max(0, at - 2), at)];
      const own = cells(lines[at]).some((c) => VALUE.test(c) && /[VA]/.test(c));
      const unit = own ? '' : around.flatMap((l) => cells(l)).map((c) => c.match(UNIT)?.[1]).find((u) => u && (limit === 'amps') === u.endsWith('A'));
      if (!own && limit === 'amps' && !unit) continue;
      return { value: value * (unit === 'mA' ? 1e-3 : unit === 'kV' ? 1e3 : 1), page };
    }
  }
  return undefined;
}

/** The same limits where the library's own description has them: "0.8A Ic, 45V Vce", "1000V 3A". */
function described(about: string, limit: Limit): number | undefined {
  const m = limit === 'volts' ? about.match(/(\d+(?:\.\d+)?) ?V(?: (?:Vds|Vce)|(?= [\d.]+A))/) ?? about.match(/V(?:RRM|R) (\d+(?:\.\d+)?)V/) : limit === 'amps' ? about.match(/(\d+(?:\.\d+)?) ?(m?)A(?: I[dc]\b)/) ?? about.match(/V (\d+(?:\.\d+)?)()A\b/) : null;
  return m ? Number(m[1]) * (m[2] === 'm' ? 1e-3 : 1) : undefined;
}

/** A second lock: when the library's description gives a clearly other value, the reading of the table isn't used. */
export function agrees(value: number, about: string, limit: Limit): boolean {
  const known = described(about, limit);
  return !known || (limit === 'volts' ? Math.abs(value / known - 1) < 0.02 : value / known < 1.5 && value / known > 0.5);
}

/** What was found out about one part of a design. */
export interface Checked {
  ref: string;
  name: string;
  url: string;
  /** What the maker allows; a limit that isn't here couldn't be read. */
  limits: Partial<Record<Limit, Rating>>;
  /** Why its data sheet couldn't be read. */
  closed?: string;
}
const LIMITS: Record<Kind, Limit[]> = { Q: ['volts', 'amps'], M: ['volts', 'amps', 'gate_volts'], D: ['volts', 'amps'] };
export const kindOfRef = (ref: string): Kind | undefined => (/^[QMD]/i.test(ref) ? ref[0].toUpperCase() as Kind : undefined);

/** Looks up the transistors and diodes a design names, with their limits. `before`: what an earlier version of the design already found. */
export async function checkParts(db: Db, d: CircuitDesign, before: Checked[] = [], deps: SheetDeps = {}, most = 3): Promise<Checked[]> {
  const mine = d.parts.flatMap((p) => {
    const kind = kindOfRef(p.ref), name = kind && !p.outside ? partNames(p.what, 1)[0] : undefined;
    return kind && name ? [{ ref: p.ref, kind, name, key: `${kind} ${partKey(name)}` }] : [];
  });
  const known = new Map(before.map((c) => [`${kindOfRef(c.ref)} ${partKey(c.name)}`, c]));
  const fresh = [...new Map(mine.filter((x) => !known.has(x.key)).map((x) => [x.key, x])).values()].slice(0, 6);
  const found = fresh.length ? await findParts(db, fresh.map((x) => x.name), 4) : [];
  // Read at the same time, so that they share the little computing time there is.
  await Promise.all(fresh.flatMap((x) => {
    const f = found.find((y) => y.asked === x.name && y.match !== 'none' && y.match !== 'mention' && y.parts.some((p) => p.sheet));
    return f ? [{ ...x, f }] : [];
  }).slice(0, most).map(async ({ ref, kind, name, key, f }) => {
    const urls = [...new Set(f.parts.map((p) => p.sheet).filter(Boolean))].slice(0, 2);
    let closed = '';
    for (const url of urls) {
      try {
        const sheet = await readSheet(url, 'maximum ratings voltage current', deps), about = f.parts.find((p) => p.sheet === url)?.about ?? '';
        const limits: Checked['limits'] = {};
        for (const l of LIMITS[kind]) {
          const r = ratingOf(sheet, name, kind, l);
          if (r && agrees(r.value, about, l)) limits[l] = r;
        }
        known.set(key, { ref, name, url, limits });
        return;
      } catch (e) {
        if (!(e instanceof SheetError)) console.warn('parts: ratings failed', e instanceof Error ? e.message : e);
        closed ||= e instanceof SheetError ? e.message : 'It could not be opened.';
      }
    }
    known.set(key, { ref, name, url: urls[0], limits: {}, closed });
  }));
  return mine.flatMap((x) => (known.has(x.key) ? [{ ...known.get(x.key)!, ref: x.ref }] : []));
}

const UNITS: Record<Limit, string> = { volts: 'V', amps: 'A', gate_volts: 'V at the gate' };
const figure = (n: number, l: Limit) => `${Number(n.toPrecision(4))} ${UNITS[l]}`;

/** The design with the maker's limit wherever its own was higher, so that the load is measured against the real one. */
export function withRealLimits(d: CircuitDesign, checked: Checked[]): CircuitDesign {
  return { ...d, parts: d.parts.map((p) => {
    const out = { ...p };
    for (const [l, r] of Object.entries(checked.find((c) => c.ref === p.ref)?.limits ?? {}) as [Limit, Rating][]) if (typeof out[l] === 'number' && out[l]! > r.value) out[l] = r.value;
    return out;
  }) };
}

/** What the makers allow, for the model's next turn. */
export const limitNotes = (checked: Checked[]): string => checked.filter((c) => Object.keys(c.limits).length)
  .map((c) => `${c.ref}, ${c.name}: ${(Object.entries(c.limits) as [Limit, Rating][]).map(([l, r]) => `${figure(r.value, l)} (page ${r.page})`).join(', ')}`).join('\n');

/** For the parts table of the report: where the limit comes from. */
export function limitSource(p: { ref: string } & Partial<Record<Limit, number>>, checked: Checked[]): string {
  const kind = kindOfRef(p.ref);
  if (!kind) return 'chosen for the design';
  const c = checked.find((x) => x.ref === p.ref);
  if (!c) return 'typical, not compared with a data sheet';
  if (c.closed) return `not compared: ${c.closed}`;
  const seen = LIMITS[kind].filter((l) => p[l] !== undefined && c.limits[l]), open = LIMITS[kind].filter((l) => p[l] !== undefined && !c.limits[l]);
  const pages = [...new Set(seen.map((l) => c.limits[l]!.page))];
  return [
    seen.length ? `[data sheet](${c.url}), page ${pages.join(' and ')}: ${seen.map((l) => figure(c.limits[l]!.value, l)).join(', ')}` : '',
    open.length ? `${open.map((l) => ({ volts: 'voltage', amps: 'current', gate_volts: 'gate voltage' })[l]).join(' and ')} not found in the [data sheet](${c.url})` : '',
  ].filter(Boolean).join('; ');
}
