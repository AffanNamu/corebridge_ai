// Technical reports from a visual project's records (docs/VISUAL_INTELLIGENCE.md). Written by code from the memory, not by
// a model: every line carries the reference of its record (M1, T2), and what isn't confirmed is called unconfirmed.
// PDF and Word to hand over, plain text (Markdown) to change in the Library.

import fontkit from 'npm:@pdf-lib/fontkit@1.1.1';
import { AlignmentType, Document, Footer, HeadingLevel, ImageRun, Packer, PageNumber, Paragraph, Table, TableCell, TableRow, TextRun, WidthType } from 'npm:docx@8.5.0';
import { PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from 'npm:pdf-lib@1.17.1';
import { bytesOf, inspectPicture, type PictureInfo } from '../vision/image_info.ts';
import { type Box, canDecode, decodePicture, encodePicture, type Pixels } from '../vision/pixels.ts';
import { whereIs } from './marks.ts';
import { BASIS_NAMES, CATEGORY_NAMES, type Category, current, type VisualAnnotation, type VisualImage, type VisualProjectFull, type VisualRecord } from './records.ts';
import { shown, shownRange } from './measure.ts';
import { cautions, usedOnPatients } from './safety.ts';
import { NOTO_BOLD, NOTO_REGULAR } from './report_font.ts';

export type ReportFormat = 'pdf' | 'docx' | 'md';

export type Block =
  | { kind: 'heading'; text: string }
  | { kind: 'text'; text: string; bold?: boolean }
  | { kind: 'list'; items: string[] }
  | { kind: 'table'; head: string[]; rows: string[][]; widths: number[] }
  | { kind: 'photo'; image: VisualImage; marks: VisualAnnotation[] }
  // For other reports (_shared/markdown_report.ts):
  | { kind: 'subheading'; text: string }
  | { kind: 'code'; lines: string[] }
  | { kind: 'picture'; bytes: Uint8Array; width: number; height: number; alt: string };

/** Markdown inside a line, only where the text is known to be Markdown: **bold** and `code`. */
export type Inline = (text: string) => { text: string; bold?: boolean; code?: boolean }[];
const PLAIN: Inline = (text) => [{ text }];
/** An empty picture that nobody asked for. */
const NO_PHOTO: Photo = () => Promise.resolve(null);

export interface Report {
  bytes: Uint8Array;
  mime: string;
  title: string;
  markdown: string;
  /** The records it is made from. */
  refs: string[];
  /** For the user: what the file couldn't show. */
  notes: string[];
}

const MIME: Record<ReportFormat, string> = {
  pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', md: 'text/markdown; charset=utf-8',
};
const MAX_PHOTOS = 12;
/** Decoding is CPU work a request has little of: beyond this, marks are named in words instead of drawn. */
const DRAW_PIXELS = 8_000_000;

const day = (iso: string) => iso.slice(0, 16).replace('T', ' ');
const byWhom: Record<VisualRecord['basis'], string> = { ...BASIS_NAMES, user: 'reported by the user' };

/** What goes into the report, in order. */
export function reportBlocks(v: VisualProjectFull): { blocks: Block[]; refs: string[]; notes: string[] } {
  const blocks: Block[] = [];
  const notes: string[] = [];
  const refs = new Set<string>();
  const use = (r: VisualRecord) => { refs.add(r.ref); return r.ref; };
  const section = (heading: string, ...b: Block[]) => { if (b.length) blocks.push({ kind: 'heading', text: heading }, ...b); };
  const items = (rs: VisualRecord[], f: (r: VisualRecord) => string): Block[] => (rs.length ? [{ kind: 'list', items: rs.map((r) => `${use(r)}. ${f(r)}`) }] : []);
  const specs = current(v.records, 'spec'), readings = v.records.filter((r) => r.kind === 'measurement');
  const tests = current(v.records, 'test'), found = current(v.records, 'finding'), causes = current(v.records, 'hypothesis');
  const confirmed = found.filter((r) => r.status === 'confirmed');
  const open = current(v.records, 'question').filter((r) => r.status === 'open');

  const about: string[][] = [
    ['Equipment', v.equipment || 'Not recorded'], ['Field', CATEGORY_NAMES[v.category as Category] ?? 'General'],
    ['Problem', v.problem || 'Not recorded'], ['Status', v.status === 'solved' ? 'Solved' : 'Open'], ['Started', day(v.created_at)], ['Last activity', day(v.last_activity)],
  ];
  blocks.push({ kind: 'table', head: [], rows: about, widths: [24, 76] });
  section('Result', ...(confirmed.length ? items(confirmed, (r) => `${r.text}${r.evidence.length ? ` (shown by ${r.evidence.join(', ')})` : ` (${byWhom[r.basis]})`}`) : [{ kind: 'text', text: 'Nothing has been confirmed yet.' } as Block]));
  const warn = cautions(v.hazard, usedOnPatients(`${v.equipment} ${v.problem}`) || v.category === 'medical_equipment');
  section('Safety', ...(warn.length ? [{ kind: 'list', items: warn } as Block] : []));
  section('Specifications', ...(specs.length ? [{
    kind: 'table', head: ['Ref', 'What', 'Value', 'Source'], widths: [9, 33, 28, 30],
    rows: specs.map((r) => {
      const b = r.body;
      const value = typeof b.value === 'number' && b.unit ? `${shown(b.value, b.unit)}${typeof b.tolerance === 'number' ? ` ± ${b.tolerance}%` : ''}`
        : typeof b.min === 'number' && typeof b.max === 'number' && b.unit ? shownRange(b.min, b.max, b.unit) : r.text.replace(`${b.name}: `, '');
      return [use(r), b.name ?? '', value, byWhom[r.basis]];
    }),
  } as Block] : []));
  section('Measurements', ...(readings.length ? [{
    kind: 'table', head: ['Ref', 'Where', 'Reading', 'Expected', 'Result', 'Source and time'], widths: [8, 24, 14, 20, 12, 22],
    rows: readings.map((r) => {
      const b = r.body;
      return [
        use(r), b.place ?? '', typeof b.value === 'number' && b.unit ? shown(b.value, b.unit) : r.text, b.result ?? 'Not known',
        r.status === 'superseded' ? 'Replaced later' : b.verdict === 'in_range' ? 'In range' : b.verdict === 'low' ? 'Too low' : b.verdict === 'high' ? 'Too high' : 'Not judged',
        `${byWhom[r.basis]}${b.instrument ? `, ${b.instrument}` : ''}, ${day(r.created_at)}`,
      ];
    }),
  } as Block] : []));
  const did = tests.filter((r) => ['passed', 'failed', 'unclear', 'skipped'].includes(r.status));
  section('Tests done', ...items(did, (r) => `${r.text.replace(/[.\s]+$/, '')}. Result: ${r.status}${r.body.result ? ` (${r.body.result})` : ''}.`));
  section('What was seen and reported', ...items(current(v.records, 'observation'), (r) => {
    const photo = v.images.find((i) => i.id === r.image_id);
    return `${r.text} (${byWhom[r.basis]}${photo ? `, photo ${photo.n}` : ''})`;
  }));
  section('Decisions', ...items(current(v.records, 'decision'), (r) => r.text));
  section('Possible causes, not confirmed', ...items(causes.filter((r) => r.status !== 'rejected'), (r) => `${r.text}: ${r.status}${r.evidence.length ? ` (from ${r.evidence.join(', ')})` : ''}`));
  section('Causes ruled out', ...items(causes.filter((r) => r.status === 'rejected'), (r) => `${r.text}${r.body.reason ? `: ${r.body.reason}` : ''}`));
  const doubts = [
    ...found.filter((r) => r.status !== 'confirmed').map((r) => `${use(r)}. ${r.text} (not confirmed)`),
    ...open.map((r) => `${use(r)}. Still open: ${r.text}`),
    ...readings.filter((r) => r.status !== 'superseded' && r.body.assumed).map((r) => `${r.ref} was judged with a tolerance of ±5%, because none is on record.`),
    ...specs.filter((r) => r.basis === 'model').map((r) => `${r.ref} is ARO's general knowledge, not from the maker's documents.`),
    ...readings.filter((r) => r.status !== 'superseded' && r.basis === 'instrument_photo').map((r) => `${r.ref} was read from a photo of an instrument. Check it against the original.`),
  ];
  section('What is uncertain', ...(doubts.length ? [{ kind: 'list', items: doubts } as Block] : []));
  const next = tests.filter((r) => r.status === 'next');
  section('Next steps', ...items(v.status === 'solved' ? [] : next, (r) => `${r.text}${r.body.safety?.length ? ` Safety: ${r.body.safety.join(' ')}` : ''}`));
  const photos = v.images.slice(-MAX_PHOTOS);
  if (v.images.length > photos.length) notes.push(`The report shows the newest ${photos.length} of ${v.images.length} photos.`);
  section('Photos', ...photos.map((image): Block => ({ kind: 'photo', image, marks: v.annotations.filter((a) => a.image_id === image.id && a.status !== 'rejected') })));
  blocks.push({ kind: 'heading', text: 'About this report' }, {
    kind: 'text',
    text: 'Made by ARO from the records of this project. References such as M1 or T2 point to those records. Readings come from the user or an instrument, never from the look of a photo. AI can be wrong: have a qualified person check anything that matters for safety.',
  });
  return { blocks, refs: [...refs], notes };
}

const SURE = { sure: '', likely: ' (likely)', guess: ' (a guess)' };
/** The words under a photo for its marks. */
const legend = (marks: VisualAnnotation[], drawn: boolean) => marks.map((a, i) =>
  `${i + 1}. ${a.label}${a.status === 'confirmed' ? ' (confirmed)' : SURE[a.confidence]}${drawn ? '' : `, ${whereIs(a.box)}`}${a.explanation ? `: ${a.explanation}` : ''}`);
const photoTitle = (i: VisualImage) => `Photo ${i.n}, ${day(i.created_at)}${i.caption ? `: ${i.caption}` : ''}`;

export async function makeReport(v: VisualProjectFull, format: ReportFormat, load: (i: VisualImage) => Promise<Uint8Array | null>, now = new Date()): Promise<Report> {
  const title = `Report: ${v.name}`;
  const date = now.toISOString().slice(0, 10);
  const { blocks, refs, notes } = reportBlocks(v);
  const markdown = toMarkdown(title, date, blocks);
  const done = (bytes: Uint8Array): Report => ({ bytes, mime: MIME[format], title, markdown, refs, notes: [...new Set(notes)] });
  if (format === 'md') return done(new TextEncoder().encode(markdown));

  let budget = DRAW_PIXELS;
  const photo = async (b: Extract<Block, { kind: 'photo' }>, vector: boolean): Promise<Ready | null> => {
    const bytes = await load(b.image).catch(() => null);
    const info = bytes ? inspectPicture(bytes) : 'gone';
    if (!bytes || typeof info === 'string') {
      notes.push(`Photo ${b.image.n} couldn't be loaded.`);
      return null;
    }
    if (info.type !== 'image/jpeg' && info.type !== 'image/png') {
      notes.push(`Photo ${b.image.n} is a ${info.type.slice(6).toUpperCase()} file, which can't be put in the report.`);
      return null;
    }
    const upright = info.orientation <= 1;
    if (upright && (vector || !b.marks.length)) return { bytes, info, width: info.width, height: info.height, drawn: false };
    const size = info.width * info.height;
    if (canDecode(info) && size <= budget) {
      budget -= size;
      try {
        const px = decodePicture(bytes, info);
        if (!vector) b.marks.forEach((a, i) => drawMark(px, a.box, i + 1));
        return { bytes: encodePicture(px), info: { ...info, type: 'image/jpeg' }, width: px.width, height: px.height, drawn: !vector };
      } catch { /* put in as it is */ }
    }
    if (!upright) {
      notes.push(`Photo ${b.image.n} is too large to be turned upright for the report.`);
      return null;
    }
    return { bytes, info, width: info.width, height: info.height, drawn: false };
  };
  return done(format === 'docx' ? await toDocx(title, date, blocks, (b) => photo(b, false)) : await toPdf(title, date, blocks, (b) => photo(b, true), notes));
}

interface Ready {
  bytes: Uint8Array;
  info: PictureInfo;
  width: number;
  height: number;
  /** The marks are already in the pixels. */
  drawn: boolean;
}
type Photo = (b: Extract<Block, { kind: 'photo' }>) => Promise<Ready | null>;

// --------------------------------------------------------------------------------------------------------------------- text

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ');

function toMarkdown(title: string, date: string, blocks: Block[]): string {
  const out = [`# ${title}`, date];
  for (const b of blocks) {
    if (b.kind === 'heading') out.push(`## ${b.text}`);
    else if (b.kind === 'text') out.push(b.text);
    else if (b.kind === 'list') out.push(b.items.map((i) => `- ${i}`).join('\n'));
    else if (b.kind === 'table') {
      const head = b.head.length ? b.head : ['', ''];
      out.push([head, head.map(() => '---'), ...b.rows].map((r) => `| ${r.map(cell).join(' | ')} |`).join('\n'));
    } else if (b.kind === 'photo') out.push([`**${photoTitle(b.image)}**`, ...legend(b.marks, false).map((l) => l)].join('\n\n'));
  }
  return `${out.join('\n\n')}\n`;
}

// ------------------------------------------------------------------------------------------------------- marks in the pixels

/** 3 by 5 dots, one digit of 0 to 7 per row. */
const DIGITS = ['75557', '26227', '71747', '71717', '55711', '74717', '74757', '71122', '75757', '75717'];

/** A box with its number, drawn on the photo in place. */
export function drawMark(p: Pixels, box: Box, n: number): void {
  const [l, t, r, b] = [box[0] / 1000 * p.width, box[1] / 1000 * p.height, box[2] / 1000 * p.width, box[3] / 1000 * p.height].map(Math.round);
  const line = Math.max(2, Math.round(Math.max(p.width, p.height) / 350));
  const fill = (x0: number, y0: number, x1: number, y1: number, c: [number, number, number]) => {
    for (let y = Math.max(0, y0); y < Math.min(p.height, y1); y++) {
      for (let x = Math.max(0, x0); x < Math.min(p.width, x1); x++) p.data.set(c, (y * p.width + x) * 4);
    }
  };
  const frame = (o: number, w: number, c: [number, number, number]) => {
    fill(l - o, t - o, r + o, t - o + w, c);
    fill(l - o, b + o - w, r + o, b + o, c);
    fill(l - o, t - o, l - o + w, b + o, c);
    fill(r + o - w, t - o, r + o, b + o, c);
  };
  frame(line, line * 3, [255, 255, 255]);
  frame(0, line, [204, 32, 32]);
  const s = Math.max(3, line * 2), text = String(n), w = text.length * 4 * s + s, h = 7 * s;
  const x = Math.max(0, Math.min(l, p.width - w)), y = t - h >= 0 ? t - h : Math.min(t, p.height - h);
  fill(x, y, x + w, y + h, [204, 32, 32]);
  [...text].forEach((d, k) => [...DIGITS[Number(d)]].forEach((row, j) => {
    for (let i = 0; i < 3; i++) if (Number(row) & (4 >> i)) fill(x + s + (k * 4 + i) * s, y + (j + 1) * s, x + s + (k * 4 + i + 1) * s, y + (j + 2) * s, [255, 255, 255]);
  }));
}

// --------------------------------------------------------------------------------------------------------------------- Word

export async function toDocx(title: string, date: string, blocks: Block[], photo: Photo = NO_PHOTO, inline: Inline = PLAIN): Promise<Uint8Array> {
  const runs = (text: string, o: { size?: number; bold?: boolean } = {}) =>
    inline(text).map((x) => new TextRun({ text: x.text, ...(o.size ? { size: o.size } : {}), ...(o.bold || x.bold ? { bold: true } : {}), ...(x.code ? { font: 'Consolas' } : {}) }));
  const children: (Paragraph | Table)[] = [
    new Paragraph({ heading: HeadingLevel.TITLE, children: [new TextRun(title)] }),
    new Paragraph({ children: [new TextRun({ text: date, color: '666666' })], spacing: { after: 200 } }),
  ];
  for (const b of blocks) {
    if (b.kind === 'heading') children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, keepNext: true, spacing: { before: 280, after: 100 }, children: runs(b.text) }));
    else if (b.kind === 'subheading') children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, keepNext: true, spacing: { before: 200, after: 80 }, children: runs(b.text) }));
    else if (b.kind === 'text') children.push(new Paragraph({ children: runs(b.text, { bold: b.bold }), spacing: { after: 100 } }));
    else if (b.kind === 'list') b.items.forEach((i) => children.push(new Paragraph({ bullet: { level: 0 }, children: runs(i), spacing: { after: 60 } })));
    else if (b.kind === 'code') {
      b.lines.forEach((l) => children.push(new Paragraph({ shading: { fill: 'F3F5F8' }, spacing: { after: 0, line: 240 }, children: [new TextRun({ text: l, font: 'Consolas', size: 16 })] })));
      children.push(new Paragraph({ children: [] }));
    } else if (b.kind === 'picture') {
      const k = Math.min(600 / b.width, 560 / b.height, 1);
      children.push(new Paragraph({ spacing: { after: 160 }, children: [new ImageRun({ data: b.bytes, transformation: { width: Math.round(b.width * k), height: Math.round(b.height * k) }, altText: { title: b.alt, description: b.alt, name: b.alt } })] }));
    }
    else if (b.kind === 'table') {
      const row = (r: string[], head: boolean) => new TableRow({
        tableHeader: head, cantSplit: true,
        children: r.map((c, k) => new TableCell({
          width: { size: b.widths[k], type: WidthType.PERCENTAGE }, margins: { top: 50, bottom: 50, left: 90, right: 90 }, ...(head ? { shading: { fill: 'EEF2F8' } } : {}),
          children: [new Paragraph({ children: runs(c, { size: 19, bold: head || (!b.head.length && k === 0) }) })],
        })),
      });
      children.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, columnWidths: b.widths.map((w) => Math.round(w / b.widths.reduce((x, y) => x + y, 0) * 9_026)), rows: [...(b.head.length ? [row(b.head, true)] : []), ...b.rows.map((r) => row(r, false))] }), new Paragraph({ children: [] }));
    } else {
      const p = await photo(b);
      children.push(new Paragraph({ keepNext: true, children: [new TextRun({ text: photoTitle(b.image), bold: true })], spacing: { before: 160, after: 80 } }));
      if (p) {
        const k = Math.min(600 / p.width, 480 / p.height, 1);
        children.push(new Paragraph({
          alignment: AlignmentType.LEFT, keepNext: b.marks.length > 0,
          children: [new ImageRun({ data: p.bytes, transformation: { width: Math.round(p.width * k), height: Math.round(p.height * k) }, altText: { title: `Photo ${b.image.n}`, description: b.image.caption || `Photo ${b.image.n}`, name: `Photo ${b.image.n}` } })],
        }));
      } else children.push(new Paragraph({ children: [new TextRun({ text: 'This photo is in the project, not in this file.', italics: true })] }));
      legend(b.marks, p?.drawn === true).forEach((l) => children.push(new Paragraph({ children: [new TextRun(l)], spacing: { after: 40 } })));
    }
  }
  const doc = new Document({
    title, creator: 'ARO', styles: { default: { document: { run: { font: 'Calibri', size: 22 } } } },
    sections: [{ children, footers: { default: new Footer({ children: [new Paragraph({ alignment: AlignmentType.RIGHT, children: [new TextRun({ children: [PageNumber.CURRENT, ' / ', PageNumber.TOTAL_PAGES], size: 18, color: '666666' })] })] }) } }],
  });
  return bytesOf(await Packer.toBase64String(doc))!;
}

// ---------------------------------------------------------------------------------------------------------------------- PDF

export async function toPdf(title: string, date: string, blocks: Block[], photo: Photo, notes: string[], inline: Inline = PLAIN): Promise<Uint8Array> {
  const flat = (text: string) => inline(text).map((x) => x.text).join('');
  const isBold = (text: string) => { const parts = inline(text).filter((x) => x.text.trim()); return parts.length > 0 && parts.every((x) => x.bold); };
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  doc.setTitle(title);
  doc.setCreator('ARO');
  const regular = await doc.embedFont(bytesOf(NOTO_REGULAR)!, { subset: false });
  const bold = await doc.embedFont(bytesOf(NOTO_BOLD)!, { subset: false });
  const has = new Set(regular.getCharacterSet());
  let missing = false;
  const clean = (s: string) => [...s.normalize('NFC').replace(/\s+/g, ' ')].map((c) => {
    if (has.has(c.codePointAt(0)!)) return c;
    if (/\p{L}|\p{N}/u.test(c)) missing = true;
    return /\p{L}|\p{N}/u.test(c) ? '\ufffd' : '';
  }).join('');

  const W = 595.28, H = 841.89, M = 50, INK = rgb(0.1, 0.11, 0.13), SOFT = rgb(0.4, 0.42, 0.46), RULE = rgb(0.82, 0.84, 0.88), RED = rgb(0.8, 0.12, 0.12), WHITE = rgb(1, 1, 1);
  let mono: PDFFont | undefined;
  let page: PDFPage = doc.addPage([W, H]);
  let y = H - M;
  const room = (h: number) => { if (y - h < M + 14) { page = doc.addPage([W, H]); y = H - M; } };
  const wrap = (raw: string, font: PDFFont, size: number, width: number): string[] => {
    const out: string[] = [];
    let line = '';
    for (let word of clean(raw).split(' ')) {
      while (font.widthOfTextAtSize(word, size) > width) {
        // A word longer than the column is cut where it fits.
        let n = word.length - 1;
        while (n > 1 && font.widthOfTextAtSize(word.slice(0, n), size) > width) n--;
        if (line) { out.push(line); line = ''; }
        out.push(word.slice(0, n));
        word = word.slice(n);
      }
      const next = line ? `${line} ${word}` : word;
      if (font.widthOfTextAtSize(next, size) > width) { out.push(line); line = word; } else line = next;
    }
    if (line) out.push(line);
    return out.length ? out : [''];
  };
  const write = (text: string, o: { size?: number; font?: PDFFont; color?: typeof INK; x?: number; width?: number; gap?: number; keep?: number } = {}) => {
    const { size = 10.5, font = regular, color = INK, x = M, width = W - 2 * M, gap = 5, keep = 0 } = o;
    const lines = wrap(text, font, size, width), h = size * 1.4;
    if (keep) room(lines.length * h + keep);
    for (const l of lines) {
      room(h);
      y -= h;
      page.drawText(l, { x, y: y + size * 0.3, size, font, color });
    }
    y -= gap;
  };

  write(title, { size: 20, font: bold, gap: 0 });
  write(date, { color: SOFT, gap: 10 });
  for (const b of blocks) {
    if (b.kind === 'heading') {
      y -= 8;
      write(flat(b.text), { size: 13.5, font: bold, gap: 5, keep: 50 });
    } else if (b.kind === 'subheading') {
      y -= 4;
      write(flat(b.text), { size: 11.5, font: bold, gap: 4, keep: 40 });
    } else if (b.kind === 'text') write(flat(b.text), { font: b.bold || isBold(b.text) ? bold : regular });
    else if (b.kind === 'code') {
      mono ??= await doc.embedFont(StandardFonts.Courier);
      const size = 7.6, h = size * 1.32, most = Math.floor((W - 2 * M - 12) / mono.widthOfTextAtSize('m', size));
      for (const raw of b.lines) {
        const line = raw.replace(/\t/g, '  ').replace(/[^\x20-\x7e\xa1-\xff]/g, '?');
        for (let at = 0; at === 0 || at < line.length; at += most) {
          room(h);
          page.drawRectangle({ x: M, y: y - h, width: W - 2 * M, height: h, color: rgb(0.955, 0.963, 0.975) });
          y -= h;
          page.drawText(line.slice(at, at + most), { x: M + 6, y: y + 2.6, size, font: mono, color: INK });
        }
      }
      y -= 9;
    } else if (b.kind === 'picture') {
      const img = b.bytes[0] === 0xff ? await doc.embedJpg(b.bytes) : await doc.embedPng(b.bytes), k = Math.min((W - 2 * M) / b.width, 420 / b.height);
      room(b.height * k);
      y -= b.height * k;
      page.drawImage(img, { x: M, y, width: b.width * k, height: b.height * k });
      y -= 12;
    }
    else if (b.kind === 'list') {
      for (const i of b.items) {
        room(15);
        page.drawCircle({ x: M + 4, y: y - 8.2, size: 1.6, color: INK });
        write(flat(i), { x: M + 14, width: W - 2 * M - 14, gap: 3 });
      }
      y -= 3;
    } else if (b.kind === 'table') {
      const total = b.widths.reduce((a, c) => a + c, 0), size = 9, h = size * 1.38, pad = 5;
      const cols = b.widths.map((w) => w / total * (W - 2 * M));
      const row = (cells: string[], head: boolean) => {
        const fonts = cells.map((_, k) => (head || (!b.head.length && k === 0) || isBold(cells[k]) ? bold : regular));
        const lines = cells.map((c, k) => wrap(flat(c), fonts[k], size, cols[k] - 2 * pad));
        const high = Math.max(...lines.map((l) => l.length)) * h + 2 * pad - 2;
        const before = page;
        room(Math.min(high, H - 2 * M - 20));
        if (page !== before && !head && b.head.length) row(b.head, true);
        if (head) page.drawRectangle({ x: M, y: y - high, width: W - 2 * M, height: high, color: rgb(0.93, 0.95, 0.98) });
        let x = M;
        lines.forEach((ls, k) => {
          ls.forEach((l, j) => page.drawText(l, { x: x + pad, y: y - pad - (j + 1) * h + 3.4, size, font: fonts[k], color: INK }));
          x += cols[k];
        });
        y -= high;
        page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.6, color: RULE });
      };
      if (b.head.length) row(b.head, true);
      b.rows.forEach((r) => row(r, false));
      y -= 10;
    } else {
      const p = await photo(b);
      const k = p ? Math.min((W - 2 * M) / p.width, 330 / p.height, 1.2) : 0;
      write(photoTitle(b.image), { font: bold, gap: 4, keep: p ? p.height * k + 20 : 20 });
      if (p) {
        const w = p.width * k, h = p.height * k;
        try {
          const img = p.info.type === 'image/png' ? await doc.embedPng(p.bytes) : await doc.embedJpg(p.bytes);
          room(h);
          y -= h;
          page.drawImage(img, { x: M, y, width: w, height: h });
          b.marks.forEach((a, i) => {
            const x0 = M + a.box[0] / 1000 * w, y1 = y + h - a.box[1] / 1000 * h, bw = (a.box[2] - a.box[0]) / 1000 * w, bh = (a.box[3] - a.box[1]) / 1000 * h;
            page.drawRectangle({ x: x0, y: y1 - bh, width: bw, height: bh, borderColor: WHITE, borderWidth: 3 });
            page.drawRectangle({ x: x0, y: y1 - bh, width: bw, height: bh, borderColor: RED, borderWidth: 1.4 });
            const n = String(i + 1), tw = bold.widthOfTextAtSize(n, 9) + 7, ty = Math.min(y1, y + h - 13);
            const tx = Math.min(x0, M + w - tw);
            page.drawRectangle({ x: tx, y: ty, width: tw, height: 13, color: RED });
            page.drawText(n, { x: tx + 3.5, y: ty + 3.4, size: 9, font: bold, color: WHITE });
          });
          y -= 6;
        } catch {
          notes.push(`Photo ${b.image.n} couldn't be put in the PDF.`);
        }
      } else write('This photo is in the project, not in this file.', { color: SOFT });
      legend(b.marks, p !== null).forEach((l) => write(l, { size: 9.5, gap: 2 }));
      y -= 8;
    }
  }
  const pages = doc.getPages();
  pages.forEach((p, i) => {
    const t = `${i + 1} / ${pages.length}`;
    p.drawText(t, { x: W - M - regular.widthOfTextAtSize(t, 8.5), y: 28, size: 8.5, font: regular, color: SOFT });
  });
  if (missing) notes.push('Some letters can\'t be shown in the PDF. Use the Word file for this language.');
  return await doc.save();
}
