// Writes PowerPoint decks (.pptx, Office Open XML) from a small description, with ARO's own code. 16:9 slides in a
// light or dark look. Before a deck is saved, every text box is measured: the font size is chosen so the text fits,
// and text that would not fit even at the smallest size is reported, so the writer can split the slide.
//
// Layouts: title, section, bullets, two_column, table, chart. Right-to-left scripts (Arabic, Hebrew, ...) are set right
// to left. Speaker notes go on each slide's notes page. A chart slide carries its numbers in a small workbook inside the
// deck, so "Edit data" works in PowerPoint.

import { strToU8, zipSync } from 'npm:fflate@0.8.2';
import { esc, XML_HEAD } from './xml.ts';
import { CHART_CONTENT_TYPE, CHART_REL, type ChartData, chartProblem, chartXml } from './chart.ts';
import { buildWorkbook } from './xlsx.ts';
import { colLetters } from './formula.ts';

export type SlideLayout = 'title' | 'section' | 'bullets' | 'two_column' | 'table' | 'chart';
export const SLIDE_LAYOUTS: SlideLayout[] = ['title', 'section', 'bullets', 'two_column', 'table', 'chart'];

export interface Bullet {
  text: string;
  /** Points under this one (one level). */
  sub?: string[];
}

export interface Column {
  heading?: string;
  bullets: (string | Bullet)[];
}

export interface SlideSpec {
  layout: SlideLayout;
  title: string;
  /** Title and section slides. */
  subtitle?: string;
  /** Bullets slides. */
  bullets?: (string | Bullet)[];
  /** Two-column slides. */
  left?: Column;
  right?: Column;
  /** Table slides: a header row and body rows. */
  table?: { columns: string[]; rows: string[][] };
  /** Chart slides: the chart (its title is the slide title), and an optional one-line caption in `subtitle`. */
  chart?: Omit<ChartData, 'title'>;
  /** Speaker notes. */
  notes?: string;
}

export interface DeckSpec {
  title: string;
  look?: 'light' | 'dark';
  slides: SlideSpec[];
}

export const DECK_LIMITS = { slides: 40, bullets: 10, sub: 5, tableColumns: 8, tableRows: 15, textChars: 600, notesChars: 3_000 };

export interface SlideProblem {
  slide: number;
  problem: string;
}

export interface BuiltDeck {
  bytes: Uint8Array;
  slides: { slide: number; layout: SlideLayout; title: string; bodySize?: number }[];
  /** Text that does not fit even at the smallest size. Empty when every slide fits. */
  problems: SlideProblem[];
}

// --------------------------------------------------------------- geometry

const EMU = 12_700; // per point
const W = 960;
const H = 540;
const M = 56; // side margin
const e = (pt: number) => Math.round(pt * EMU);

const LOOKS = {
  light: { bg: 'FFFFFF', title: '111827', text: '374151', muted: '6B7280', accent: '4F46E5', onAccent: 'FFFFFF', head: 'EEF2FF', band: 'F8FAFC', line: 'E5E7EB' },
  dark: { bg: '0B1220', title: 'F9FAFB', text: 'D1D5DB', muted: '9CA3AF', accent: '818CF8', onAccent: '0B1220', head: '1E293B', band: '111A2E', line: '334155' },
};
type Look = typeof LOOKS.light;

const RTL = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/;
const WIDE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/;

/** Approximate width of a character as a share of the font size (Calibri-like proportions). */
function charWidth(ch: string): number {
  if (WIDE.test(ch)) return 1;
  if (ch === ' ') return 0.23;
  if (/[il.,;:'|!()\[\]jft]/.test(ch)) return 0.3;
  if (/[mwMW@%]/.test(ch)) return 0.82;
  if (/[A-Z0-9#&]/.test(ch)) return 0.6;
  return 0.5;
}

const textWidth = (s: string, size: number) => [...s].reduce((w, ch) => w + charWidth(ch), 0) * size;

/** Lines a paragraph wraps to in a box `width` points wide, or Infinity when one word is wider than the box. */
export function wrapLines(text: string, size: number, width: number): number {
  if (!text) return 1;
  // Scripts written without spaces (Chinese, Japanese) wrap between any two characters.
  const words = WIDE.test(text) ? [...text] : text.split(/\s+/).filter(Boolean);
  const space = WIDE.test(text) ? 0 : textWidth(' ', size);
  let lines = 1;
  let used = 0;
  for (const w of words) {
    const ww = textWidth(w, size);
    if (ww > width) return Infinity;
    if (used === 0) used = ww;
    else if (used + space + ww <= width) used += space + ww;
    else {
      lines++;
      used = ww;
    }
  }
  return lines;
}

interface Para {
  text: string;
  level?: 0 | 1;
  bullet?: boolean;
  bold?: boolean;
}

const LINE = 1.2; // line height as a share of the font size
const indentPt = (p: Para) => (p.bullet ? (p.level ? 45 : 22.5) : 0);

/** Height of paragraphs at a size, in a box `width` wide; paragraphs after the first get space before them. */
function paragraphsHeight(paras: Para[], size: number, width: number): number {
  let h = 0;
  paras.forEach((p, i) => {
    const s = p.level ? size * 0.85 : size;
    h += wrapLines(p.text, s, width - indentPt(p)) * s * LINE;
    if (i) h += s * (p.level ? 0.25 : 0.55);
  });
  return h;
}

/** The largest size from `sizes` at which the paragraphs fit the box, or null. */
export function fitSize(paras: Para[], width: number, height: number, sizes: number[]): number | null {
  for (const s of sizes) if (paragraphsHeight(paras, s, width) <= height) return s;
  return null;
}

// --------------------------------------------------------------- validation

const bulletText = (b: string | Bullet) => (typeof b === 'string' ? b : b?.text);

export function deckSpecProblem(spec: DeckSpec): string | null {
  if (!spec || typeof spec.title !== 'string' || !spec.title.trim()) return 'A deck needs a title.';
  if (spec.look !== undefined && spec.look !== 'light' && spec.look !== 'dark') return 'The look must be light or dark.';
  if (!Array.isArray(spec.slides) || !spec.slides.length) return 'A deck needs at least one slide.';
  if (spec.slides.length > DECK_LIMITS.slides) return `A deck can have at most ${DECK_LIMITS.slides} slides.`;
  for (const [i, s] of spec.slides.entries()) {
    const n = `Slide ${i + 1}`;
    if (!s || !SLIDE_LAYOUTS.includes(s.layout)) return `${n} has an unknown layout.`;
    if (typeof s.title !== 'string') return `${n} needs a title.`;
    const texts: string[] = [s.title, s.subtitle ?? ''];
    const checkBullets = (list: unknown, what: string): string | null => {
      if (!Array.isArray(list) || !list.length) return `${n} needs ${what}.`;
      if (list.length > DECK_LIMITS.bullets) return `${n} has more than ${DECK_LIMITS.bullets} points.`;
      for (const b of list as (string | Bullet)[]) {
        if (typeof bulletText(b) !== 'string') return `${n} has a point that is not text.`;
        texts.push(bulletText(b)!);
        const sub = typeof b === 'string' ? undefined : b.sub;
        if (sub !== undefined) {
          if (!Array.isArray(sub) || sub.length > DECK_LIMITS.sub || sub.some((x) => typeof x !== 'string')) return `${n} has a bad list of sub-points.`;
          texts.push(...sub);
        }
      }
      return null;
    };
    if (s.layout === 'bullets') {
      const p = checkBullets(s.bullets, 'points');
      if (p) return p;
    }
    if (s.layout === 'two_column') {
      for (const side of [s.left, s.right]) {
        if (!side) return `${n} needs a left and a right column.`;
        const p = checkBullets(side.bullets, 'points in each column');
        if (p) return p;
        texts.push(side.heading ?? '');
      }
    }
    if (s.layout === 'table') {
      const t = s.table;
      if (!t || !Array.isArray(t.columns) || !t.columns.length || !Array.isArray(t.rows)) return `${n} needs a table.`;
      if (t.columns.length > DECK_LIMITS.tableColumns) return `${n}'s table has more than ${DECK_LIMITS.tableColumns} columns.`;
      if (t.rows.length > DECK_LIMITS.tableRows) return `${n}'s table has more than ${DECK_LIMITS.tableRows} rows.`;
      for (const r of t.rows) {
        if (!Array.isArray(r) || r.length > t.columns.length) return `${n}'s table has a row longer than its columns.`;
      }
      texts.push(...t.columns.map(String), ...t.rows.flat().map(String));
    }
    if (s.layout === 'chart') {
      if (!s.chart) return `${n} needs a chart.`;
      const p = chartProblem({ ...s.chart, title: undefined });
      if (p) return `${n}: ${p}`;
      texts.push(...s.chart.categories.map(String), ...s.chart.series.map((x) => String(x.name)));
    }
    if (texts.some((x) => typeof x === 'string' && x.length > DECK_LIMITS.textChars)) return `${n} has a piece of text longer than ${DECK_LIMITS.textChars} characters.`;
    if (s.notes !== undefined && (typeof s.notes !== 'string' || s.notes.length > DECK_LIMITS.notesChars)) return `${n}'s notes are too long.`;
  }
  return null;
}

// --------------------------------------------------------------- XML pieces

const NS = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ' +
  'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const GROUP = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr>' +
  '<p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const xfrm = (x: number, y: number, w: number, h: number) =>
  `<a:xfrm><a:off x="${e(x)}" y="${e(y)}"/><a:ext cx="${e(w)}" cy="${e(h)}"/></a:xfrm>`;
const fill = (c: string) => `<a:solidFill><a:srgbClr val="${c}"/></a:solidFill>`;

function runs(text: string, size: number, color: string, bold: boolean, major: boolean): string {
  const font = major ? '+mj-lt' : '+mn-lt';
  const rPr = (s: number) => `<a:rPr lang="en-US" sz="${Math.round(s * 100)}"${bold ? ' b="1"' : ''} dirty="0">${fill(color)}<a:latin typeface="${font}"/></a:rPr>`;
  const lines = text.split('\n');
  return lines.map((l, i) => (i ? `<a:br>${rPr(size)}</a:br>` : '') + (l ? `<a:r>${rPr(size)}<a:t>${esc(l)}</a:t></a:r>` : '')).join('');
}

function paraXml(p: Para, size: number, color: string, accent: string, major: boolean, align?: 'l' | 'ctr'): string {
  const s = p.level ? size * 0.85 : size;
  const rtl = RTL.test(p.text);
  const algn = rtl ? 'r' : (align ?? 'l');
  const spc = `<a:spcBef><a:spcPts val="${Math.round((p.level ? 0.25 : 0.55) * size * 100)}"/></a:spcBef>`;
  const lnSpc = `<a:lnSpc><a:spcPct val="${LINE * 100_000 / 1.2}"/></a:lnSpc>`;
  const bullet = p.bullet
    ? `<a:buClr><a:srgbClr val="${accent}"/></a:buClr><a:buSzPct val="100000"/><a:buFont typeface="Arial"/><a:buChar char="${p.level ? '–' : '•'}"/>`
    : '<a:buNone/>';
  const indent = p.bullet ? ` marL="${e(indentPt(p))}" indent="${e(-(p.level ? 18 : 22.5))}"` : ' marL="0" indent="0"';
  return `<a:p><a:pPr${indent} algn="${algn}"${rtl ? ' rtl="1"' : ''}${p.level ? ' lvl="1"' : ''}>${lnSpc}${spc}${bullet}</a:pPr>` +
    `${runs(p.text, s, color, !!p.bold, major)}<a:endParaRPr lang="en-US" sz="${Math.round(s * 100)}" dirty="0"/></a:p>`;
}

interface ShapeIds {
  next(): number;
}

function textShape(ids: ShapeIds, name: string, box: [number, number, number, number], body: string, opts: { anchor?: 't' | 'ctr' | 'b'; title?: boolean } = {}): string {
  const id = ids.next();
  const nv = opts.title
    ? `<p:nvSpPr><p:cNvPr id="${id}" name="Title ${id}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>`
    : `<p:nvSpPr><p:cNvPr id="${id}" name="${esc(name)} ${id}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>`;
  const geom = opts.title ? '' : '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/>';
  return `<p:sp>${nv}<p:spPr>${xfrm(...box)}${geom}</p:spPr>` +
    `<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="${opts.anchor ?? 't'}"><a:normAutofit/></a:bodyPr><a:lstStyle/>${body}</p:txBody></p:sp>`;
}

function rect(ids: ShapeIds, box: [number, number, number, number], color: string): string {
  const id = ids.next();
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Accent ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr>${xfrm(...box)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>${fill(color)}<a:ln><a:noFill/></a:ln></p:spPr></p:sp>`;
}

const toParas = (list: (string | Bullet)[], heading?: string): Para[] => {
  const out: Para[] = [];
  if (heading?.trim()) out.push({ text: heading.trim(), bold: true });
  for (const b of list) {
    out.push({ text: bulletText(b)!.trim(), bullet: true });
    if (typeof b !== 'string') for (const s of b.sub ?? []) out.push({ text: s.trim(), bullet: true, level: 1 });
  }
  return out;
};

const TITLE_SIZES = [36, 32, 28, 26, 24];
const BODY_SIZES = [26, 24, 22, 20, 18, 16, 14];

function slideXml(s: SlideSpec, index: number, total: number, look: Look, problems: SlideProblem[]): { xml: string; bodySize?: number; chart?: boolean } {
  let hasChart = false;
  let id = 1;
  const ids = { next: () => ++id };
  const shapes: string[] = [];
  let bg = look.bg;
  let bodySize: number | undefined;
  const fail = (problem: string) => problems.push({ slide: index, problem });
  const title = s.title.trim();

  if (s.layout === 'title' || s.layout === 'section') {
    const section = s.layout === 'section';
    if (section) bg = look.accent;
    const titleColor = section ? look.onAccent : look.title;
    const textColor = section ? look.onAccent : look.muted;
    const tSize = fitSize([{ text: title }], W - 2 * M, 150, section ? [44, 40, 36, 32, 28] : [54, 48, 44, 40, 36, 32, 28]);
    if (tSize === null) fail('The title is too long for the slide.');
    const ts = tSize ?? 28;
    shapes.push(textShape(ids, 'Title', [M, 90, W - 2 * M, 160], paraXml({ text: title, bold: true }, ts, titleColor, look.accent, true), { anchor: 'b', title: true }));
    shapes.push(rect(ids, [M, 268, 72, 5], section ? look.onAccent : look.accent));
    if (s.subtitle?.trim()) {
      const sub = s.subtitle.trim();
      const ss = fitSize([{ text: sub }], W - 2 * M, 150, [26, 24, 22, 20, 18, 16]);
      if (ss === null) fail('The subtitle is too long for the slide.');
      shapes.push(textShape(ids, 'Subtitle', [M, 292, W - 2 * M, 160], paraXml({ text: sub }, ss ?? 16, textColor, look.accent, false)));
    }
  } else {
    // Title bar: an accent mark and the title.
    const tSize = fitSize([{ text: title }], W - 2 * M - 18, 72, TITLE_SIZES);
    if (tSize === null) fail('The title is too long; shorten it.');
    // The accent mark sits on the side the title starts from.
    const rtlTitle = RTL.test(title);
    shapes.push(rect(ids, [rtlTitle ? W - M - 6 : M, 42, 6, 56], look.accent));
    shapes.push(textShape(ids, 'Title', [rtlTitle ? M : M + 18, 34, W - 2 * M - 18, 72], paraXml({ text: title, bold: true }, tSize ?? 24, look.title, look.accent, true), { anchor: 'ctr', title: true }));
    const top = 128;
    const height = H - top - 52;
    if (s.layout === 'bullets') {
      const paras = toParas(s.bullets!);
      const size = fitSize(paras, W - 2 * M, height, BODY_SIZES);
      if (size === null) fail('The points do not fit on one slide; split them across two slides or shorten them.');
      bodySize = size ?? 14;
      shapes.push(textShape(ids, 'Content', [M, top, W - 2 * M, height], paras.map((p) => paraXml(p, bodySize!, look.text, look.accent, false)).join('')));
    } else if (s.layout === 'two_column') {
      const gap = 32;
      const colW = (W - 2 * M - gap) / 2;
      const sides = [toParas(s.left!.bullets, s.left!.heading), toParas(s.right!.bullets, s.right!.heading)];
      // Both columns use the same size, so the slide looks even.
      const size = BODY_SIZES.find((sz) => sides.every((p) => paragraphsHeight(p, sz, colW) <= height)) ?? null;
      if (size === null) fail('The columns do not fit on one slide; shorten them.');
      bodySize = size ?? 14;
      sides.forEach((paras, i) => {
        shapes.push(textShape(ids, i ? 'Right' : 'Left', [M + i * (colW + gap), top, colW, height],
          paras.map((p) => paraXml(p, bodySize!, p.bold ? look.title : look.text, look.accent, false)).join('')));
      });
    } else if (s.layout === 'table') {
      const t = s.table!;
      const cols = t.columns.length;
      const rows = [t.columns.map(String), ...t.rows.map((r) => Array.from({ length: cols }, (_, i) => String(r[i] ?? '')))];
      // Column widths follow the longest text in each column, within limits.
      const longest = Array.from({ length: cols }, (_, c) => Math.max(4, ...rows.map((r) => Math.min(40, r[c]!.length))));
      const sum = longest.reduce((a, b) => a + b, 0);
      const tableW = W - 2 * M;
      const widths = longest.map((l) => Math.max(60, (l / sum) * tableW));
      const scale = tableW / widths.reduce((a, b) => a + b, 0);
      for (let i = 0; i < widths.length; i++) widths[i] = widths[i]! * scale;
      const pad = 7;
      const rowHeights = (size: number) => rows.map((r) => Math.max(...r.map((cell, c) => wrapLines(cell, size, widths[c]! - 2 * pad) * size * LINE)) + 2 * pad);
      let size: number | null = null;
      for (const sz of [22, 20, 18, 16, 15, 14, 13, 12, 11, 10]) {
        const hs = rowHeights(sz);
        if (hs.every(Number.isFinite) && hs.reduce((a, b) => a + b, 0) <= height) {
          size = sz;
          break;
        }
      }
      if (size === null) fail('The table does not fit on one slide; split its rows across two slides or shorten the cells.');
      bodySize = size ?? 10;
      const hs = rowHeights(bodySize).map((h) => (Number.isFinite(h) ? h : bodySize! * 3));
      const cellXml = (text: string, header: boolean, band: boolean) =>
        `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${paraXml({ text, bold: header }, bodySize!, header ? look.title : look.text, look.accent, false)}</a:txBody>` +
        `<a:tcPr marL="${e(pad)}" marR="${e(pad)}" marT="${e(pad)}" marB="${e(pad)}" anchor="ctr">` +
        `<a:lnL w="0"><a:noFill/></a:lnL><a:lnR w="0"><a:noFill/></a:lnR><a:lnT w="0"><a:noFill/></a:lnT>` +
        `<a:lnB w="${e(header ? 1.5 : 0.75)}">${fill(header ? look.accent : look.line)}</a:lnB>` +
        `${header ? fill(look.head) : band ? fill(look.band) : '<a:noFill/>'}</a:tcPr></a:tc>`;
      const fid = ids.next();
      shapes.push(
        `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${fid}" name="Table ${fid}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>` +
          `<p:xfrm><a:off x="${e(M)}" y="${e(top)}"/><a:ext cx="${e(tableW)}" cy="${e(hs.reduce((a, b) => a + b, 0))}"/></p:xfrm>` +
          '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1" bandRow="1"/>' +
          `<a:tblGrid>${widths.map((w) => `<a:gridCol w="${e(w)}"/>`).join('')}</a:tblGrid>` +
          rows.map((r, ri) => `<a:tr h="${e(hs[ri]!)}">${r.map((c) => cellXml(c, ri === 0, ri > 0 && ri % 2 === 0)).join('')}</a:tr>`).join('') +
          '</a:tbl></a:graphicData></a:graphic></p:graphicFrame>',
      );
    } else if (s.layout === 'chart') {
      const caption = s.subtitle?.trim() ?? '';
      let chartH = height;
      if (caption) {
        const cs = fitSize([{ text: caption }], W - 2 * M, 40, [18, 16, 14]);
        if (cs === null) fail('The caption is too long; keep it to one short line.');
        shapes.push(textShape(ids, 'Caption', [M, H - 52 - 40, W - 2 * M, 40], paraXml({ text: caption }, cs ?? 14, look.muted, look.accent, false), { anchor: 'b' }));
        chartH -= 48;
      }
      const fid = ids.next();
      hasChart = true;
      shapes.push(
        `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${fid}" name="Chart ${fid}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>` +
          `<p:xfrm><a:off x="${e(M)}" y="${e(top)}"/><a:ext cx="${e(W - 2 * M)}" cy="${e(chartH)}"/></p:xfrm>` +
          '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">' +
          `<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${CHART_RID}"/></a:graphicData></a:graphic></p:graphicFrame>`,
      );
    }
  }
  // Slide number, bottom right.
  shapes.push(textShape(ids, 'Slide number', [W - M - 120, H - 36, 120, 18],
    `<a:p><a:pPr algn="r"/>${runs(`${index} / ${total}`, 11, s.layout === 'section' ? look.onAccent : look.muted, false, false)}</a:p>`));

  const xml = XML_HEAD + `<p:sld ${NS}><p:cSld><p:bg><p:bgPr>${fill(bg)}<a:effectLst/></p:bgPr></p:bg>` +
    `<p:spTree>${GROUP}${shapes.join('')}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
  return { xml, bodySize, chart: hasChart };
}

/** The slide's relationship id for its chart (rId1 is the layout, rId2 the notes). */
const CHART_RID = 'rId3';

/**
 * A chart slide's chart part and the workbook that holds its numbers (column A: labels, then one column per series),
 * so the chart's references point at real cells.
 */
function chartParts(c: NonNullable<SlideSpec['chart']>, look: Look, now: Date): { chart: string; workbook: Uint8Array } {
  const rows = c.categories.map((cat, i) => [String(cat), ...c.series.map((x) => x.values[i] ?? null)]);
  const workbook = buildWorkbook({
    title: 'Chart data',
    sheets: [{ name: 'Sheet1', columns: [{ title: 'Label', format: 'text' }, ...c.series.map((x) => ({ title: x.name, format: 'number' as const }))], rows }],
  }, now).bytes;
  const last = c.categories.length + 1;
  const data: ChartData = {
    ...c,
    title: undefined,
    series: c.series.map((x, i) => {
      const col = colLetters(i + 2);
      return { ...x, ref: { name: `Sheet1!$${col}$1`, categories: `Sheet1!$A$2:$A$${last}`, values: `Sheet1!$${col}$2:$${col}$${last}` } };
    }),
  };
  const colors = [look.accent, '0EA5E9', '10B981', 'F59E0B', 'EF4444', '8B5CF6', '14B8A6', 'EC4899'];
  return { chart: chartXml(data, { colors, text: look.text, grid: look.line }, 'rId1'), workbook };
}

function themeXml(look: Look): string {
  const c = (name: string, v: string) => `<a:${name}><a:srgbClr val="${v}"/></a:${name}>`;
  const ph = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const ln = `<a:ln w="6350" cap="flat" cmpd="sng" algn="ctr">${ph}<a:prstDash val="solid"/></a:ln>`;
  const font = (latin: string) => `<a:latin typeface="${latin}"/><a:ea typeface=""/><a:cs typeface=""/>`;
  return XML_HEAD + '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="ARO"><a:themeElements>' +
    '<a:clrScheme name="ARO">' + c('dk1', look === LOOKS.dark ? look.bg : look.title) + c('lt1', look === LOOKS.dark ? look.title : look.bg) +
    c('dk2', '1F2937') + c('lt2', 'F3F4F6') + c('accent1', look.accent) + c('accent2', '0EA5E9') + c('accent3', '10B981') +
    c('accent4', 'F59E0B') + c('accent5', 'EF4444') + c('accent6', '8B5CF6') + c('hlink', '2563EB') + c('folHlink', '7C3AED') + '</a:clrScheme>' +
    `<a:fontScheme name="ARO"><a:majorFont>${font('Calibri')}</a:majorFont><a:minorFont>${font('Calibri')}</a:minorFont></a:fontScheme>` +
    '<a:fmtScheme name="ARO">' +
    `<a:fillStyleLst>${ph}${ph}${ph}</a:fillStyleLst>` +
    `<a:lnStyleLst>${ln}${ln}${ln}</a:lnStyleLst>` +
    '<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>' +
    `<a:bgFillStyleLst>${ph}${ph}${ph}</a:bgFillStyleLst>` +
    '</a:fmtScheme></a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>';
}

const CLR_MAP = 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" ' +
  'accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';

const MASTER_XML = XML_HEAD + `<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GROUP}` +
  '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>' +
  `<p:spPr>${xfrm(M, 34, W - 2 * M, 72)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>` +
  '<p:txBody><a:bodyPr anchor="ctr"><a:normAutofit/></a:bodyPr><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>' +
  `</p:spTree></p:cSld><p:clrMap ${CLR_MAP}/>` +
  '<p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>' +
  '<p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:defRPr sz="3200" b="1"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle>' +
  '<p:bodyStyle><a:lvl1pPr><a:defRPr sz="2000"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr></p:bodyStyle>' +
  '<p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill></a:defRPr></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>';

const LAYOUT_XML = XML_HEAD + `<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Blank"><p:spTree>${GROUP}</p:spTree></p:cSld>` +
  '<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>';

const NOTES_MASTER_XML = XML_HEAD + `<p:notesMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${GROUP}` +
  '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>' +
  '<p:spPr><a:xfrm><a:off x="685800" y="4400550"/><a:ext cx="5486400" cy="3600450"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>' +
  '<p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="en-US"/></a:p></p:txBody></p:sp>' +
  `</p:spTree></p:cSld><p:clrMap ${CLR_MAP}/>` +
  '<p:notesStyle><a:lvl1pPr><a:defRPr sz="1200"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr></p:notesStyle></p:notesMaster>';

function notesXml(text: string): string {
  const paras = text.split(/\n+/).map((l) => l.trim()).filter(Boolean)
    .map((l) => `<a:p>${RTL.test(l) ? '<a:pPr algn="r" rtl="1"/>' : ''}<a:r><a:rPr lang="en-US" sz="1200" dirty="0"/><a:t>${esc(l)}</a:t></a:r></a:p>`).join('');
  return XML_HEAD + `<p:notes ${NS}><p:cSld><p:spTree>${GROUP}` +
    '<p:sp><p:nvSpPr><p:cNvPr id="2" name="Notes Placeholder 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr>' +
    `<p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${paras || '<a:p><a:endParaRPr lang="en-US"/></a:p>'}</p:txBody></p:sp>` +
    '</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>';
}

const REL = (id: string, type: string, target: string) =>
  `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
const RELS = (body: string) => XML_HEAD + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;

export function buildDeck(spec: DeckSpec, now = new Date()): BuiltDeck {
  const specProblem = deckSpecProblem(spec);
  if (specProblem) throw new Error(specProblem);
  const look = LOOKS[spec.look ?? 'light'];
  const problems: SlideProblem[] = [];
  const files: Record<string, Uint8Array> = {};
  const total = spec.slides.length;
  const slidesOut: BuiltDeck['slides'] = [];
  const hasNotes = spec.slides.some((s) => s.notes?.trim());
  const charts: number[] = [];

  spec.slides.forEach((s, i) => {
    const n = i + 1;
    const { xml, bodySize, chart } = slideXml(s, n, total, look, problems);
    files[`ppt/slides/slide${n}.xml`] = strToU8(xml);
    const rels = [REL('rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml')];
    if (chart && s.chart) {
      const k = charts.length + 1;
      charts.push(k);
      const parts = chartParts(s.chart, look, now);
      files[`ppt/charts/chart${k}.xml`] = strToU8(parts.chart);
      files[`ppt/embeddings/Microsoft_Excel_Worksheet${k}.xlsx`] = parts.workbook;
      files[`ppt/charts/_rels/chart${k}.xml.rels`] = strToU8(RELS(REL('rId1', 'package', `../embeddings/Microsoft_Excel_Worksheet${k}.xlsx`)));
      rels.push(`<Relationship Id="${CHART_RID}" Type="${CHART_REL}" Target="../charts/chart${k}.xml"/>`);
    }
    if (s.notes?.trim()) {
      files[`ppt/notesSlides/notesSlide${n}.xml`] = strToU8(notesXml(s.notes));
      files[`ppt/notesSlides/_rels/notesSlide${n}.xml.rels`] = strToU8(RELS(
        REL('rId1', 'notesMaster', '../notesMasters/notesMaster1.xml') + REL('rId2', 'slide', `../slides/slide${n}.xml`),
      ));
      rels.push(REL('rId2', 'notesSlide', `../notesSlides/notesSlide${n}.xml`));
    }
    files[`ppt/slides/_rels/slide${n}.xml.rels`] = strToU8(RELS(rels.join('')));
    slidesOut.push({ slide: n, layout: s.layout, title: s.title.trim(), bodySize });
  });

  const slideRels = spec.slides.map((_, i) => REL(`rId${i + 10}`, 'slide', `slides/slide${i + 1}.xml`)).join('');
  files['ppt/_rels/presentation.xml.rels'] = strToU8(RELS(
    REL('rId1', 'slideMaster', 'slideMasters/slideMaster1.xml') + REL('rId2', 'theme', 'theme/theme1.xml') +
      (hasNotes ? REL('rId3', 'notesMaster', 'notesMasters/notesMaster1.xml') : '') + slideRels,
  ));
  files['ppt/presentation.xml'] = strToU8(
    XML_HEAD + `<p:presentation ${NS} saveSubsetFonts="1">` +
      '<p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>' +
      (hasNotes ? '<p:notesMasterIdLst><p:notesMasterId r:id="rId3"/></p:notesMasterIdLst>' : '') +
      `<p:sldIdLst>${spec.slides.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 10}"/>`).join('')}</p:sldIdLst>` +
      `<p:sldSz cx="${e(W)}" cy="${e(H)}"/><p:notesSz cx="6858000" cy="9144000"/>` +
      '<p:defaultTextStyle><a:lvl1pPr><a:defRPr lang="en-US"/></a:lvl1pPr></p:defaultTextStyle></p:presentation>',
  );
  files['ppt/slideMasters/slideMaster1.xml'] = strToU8(MASTER_XML);
  files['ppt/slideMasters/_rels/slideMaster1.xml.rels'] = strToU8(RELS(
    REL('rId1', 'slideLayout', '../slideLayouts/slideLayout1.xml') + REL('rId2', 'theme', '../theme/theme1.xml'),
  ));
  files['ppt/slideLayouts/slideLayout1.xml'] = strToU8(LAYOUT_XML);
  files['ppt/slideLayouts/_rels/slideLayout1.xml.rels'] = strToU8(RELS(REL('rId1', 'slideMaster', '../slideMasters/slideMaster1.xml')));
  files['ppt/theme/theme1.xml'] = strToU8(themeXml(look));
  if (hasNotes) {
    files['ppt/notesMasters/notesMaster1.xml'] = strToU8(NOTES_MASTER_XML);
    files['ppt/notesMasters/_rels/notesMaster1.xml.rels'] = strToU8(RELS(REL('rId1', 'theme', '../theme/theme2.xml')));
    files['ppt/theme/theme2.xml'] = strToU8(themeXml(LOOKS.light));
  }

  const created = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  files['docProps/core.xml'] = strToU8(
    XML_HEAD +
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
      'xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      `<dc:title>${esc(spec.title.slice(0, 200))}</dc:title><dc:creator>ARO</dc:creator>` +
      `<dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${created}</dcterms:modified>` +
      '</cp:coreProperties>',
  );
  files['docProps/app.xml'] = strToU8(
    XML_HEAD + '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">' +
      `<Application>ARO</Application><Slides>${total}</Slides><PresentationFormat>Widescreen</PresentationFormat></Properties>`,
  );
  files['_rels/.rels'] = strToU8(RELS(
    REL('rId1', 'officeDocument', 'ppt/presentation.xml') +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
      REL('rId3', 'extended-properties', 'docProps/app.xml'),
  ));
  const ov = (part: string, type: string) => `<Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.${type}"/>`;
  files['[Content_Types].xml'] = strToU8(
    XML_HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
      (charts.length ? '<Default Extension="xlsx" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"/>' : '') +
      ov('ppt/presentation.xml', 'presentationml.presentation.main+xml') +
      ov('ppt/slideMasters/slideMaster1.xml', 'presentationml.slideMaster+xml') +
      ov('ppt/slideLayouts/slideLayout1.xml', 'presentationml.slideLayout+xml') +
      ov('ppt/theme/theme1.xml', 'theme+xml') +
      (hasNotes ? ov('ppt/notesMasters/notesMaster1.xml', 'presentationml.notesMaster+xml') + ov('ppt/theme/theme2.xml', 'theme+xml') : '') +
      spec.slides.map((s, i) =>
        ov(`ppt/slides/slide${i + 1}.xml`, 'presentationml.slide+xml') +
        (s.notes?.trim() ? ov(`ppt/notesSlides/notesSlide${i + 1}.xml`, 'presentationml.notesSlide+xml') : '')
      ).join('') +
      charts.map((k) => `<Override PartName="/ppt/charts/chart${k}.xml" ContentType="${CHART_CONTENT_TYPE}"/>`).join('') +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      ov('docProps/app.xml', 'extended-properties+xml') +
      '</Types>',
  );

  return { bytes: zipSync(files, { level: 6, mtime: now }), slides: slidesOut, problems };
}
