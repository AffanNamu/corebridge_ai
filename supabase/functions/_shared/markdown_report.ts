// A Markdown text (a research report, an electronics report, a document from the Library) as a PDF or Word file with real
// headings, tables, lists and code, by the writer of the visual reports (_shared/visual/report.ts).

import { type Block, type Inline, toDocx, toPdf } from './visual/report.ts';

const link = (s: string) => s.replace(/!?\[([^\]\n]*)\]\((https?:\/\/[^\s)]+)\)/g, (_, text, url) => (text && text !== url ? `${text} (${url})` : url));

/** **bold** and `code` inside a line; other marks are left out. */
export const inline: Inline = (raw) => {
  const out: ReturnType<Inline> = [];
  const add = (text: string, o: { bold?: boolean; code?: boolean } = {}) => { if (text) out.push({ text, ...o }); };
  let at = 0;
  for (const m of raw.matchAll(/(`+)([^`]+)\1|\*\*(\S(?:.*?\S)?)\*\*|__(\S(?:.*?\S)?)__/g)) {
    add(raw.slice(at, m.index));
    if (m[2] !== undefined) add(m[2], { code: true });
    else add((m[3] ?? m[4]).replace(/`([^`]+)`/g, '$1'), { bold: true });
    at = m.index! + m[0].length;
  }
  add(raw.slice(at));
  return out.length ? out : [{ text: '' }];
};

/** The cells of a table row; "\|" is a bar inside a cell, and so is a bar inside `code`. */
const cells = (row: string): string[] => {
  const out = [''];
  let code = false;
  const s = row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') { out[out.length - 1] += '|'; i++; }
    else if (s[i] === '|' && !code) out.push('');
    else { if (s[i] === '`') code = !code; out[out.length - 1] += s[i]; }
  }
  return out.map((c) => link(c.trim()).replace(/<br\s*\/?>/gi, ' '));
};
const RULE_ROW = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;

/** About how many letters fit across the page in a table. */
const LETTERS = 90;
/** Column widths: the longest word of every column fits, and what is left goes to the columns with long texts. */
function widths(rows: string[][]): number[] {
  const n = Math.max(...rows.map((r) => r.length));
  const of = (measure: (cell: string) => number) => Array.from({ length: n }, (_, k) => Math.max(...rows.map((r) => measure(r[k] ?? ''))));
  // Two for the margins, and bold letters are wider.
  const least = of((c) => Math.max(1, ...c.split(/\s+/).map((w) => Math.min(30, w.length)))).map((w) => w * 1.2 + 2.4);
  const more = of((c) => Math.min(70, c.length) * 1.05 + 2.4).map((l, k) => Math.max(0, l - least[k]));
  const left = Math.max(0, LETTERS - least.reduce((a, b) => a + b, 0)), asked = more.reduce((a, b) => a + b, 0);
  const got = least.map((l, k) => l + (asked ? more[k] / asked * left : left / n));
  const total = got.reduce((a, b) => a + b, 0);
  return got.map((w) => w / total * 100);
}

export function markdownBlocks(markdown: string): { title?: string; blocks: Block[] } {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n'), blocks: Block[] = [];
  let title: string | undefined, text: string[] = [], list: string[] = [];
  const flush = () => {
    if (text.length) blocks.push({ kind: 'text', text: link(text.join(' ')) });
    if (list.length) blocks.push({ kind: 'list', items: list.map(link) });
    text = []; list = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], fence = l.match(/^\s*(```+|~~~+)/);
    if (fence) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); i++) code.push(lines[i]);
      blocks.push({ kind: 'code', lines: code });
      continue;
    }
    const h = l.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (h) {
      flush();
      if (h[1].length === 1 && title === undefined && !blocks.length) title = inline(h[2]).map((x) => x.text).join('');
      else blocks.push({ kind: h[1].length <= 2 ? 'heading' : 'subheading', text: link(h[2]) });
      continue;
    }
    if (l.includes('|') && RULE_ROW.test(lines[i + 1] ?? '') && (lines[i + 1] ?? '').includes('-')) {
      flush();
      const head = cells(l), rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
      i--;
      const even = (r: string[]) => head.map((_, k) => r[k] ?? '');
      blocks.push({ kind: 'table', head, rows: rows.map(even), widths: widths([head, ...rows.map(even)]) });
      continue;
    }
    const item = l.match(/^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/);
    if (item && item[1] === undefined) { if (text.length) flush(); list.push(item[2]); continue; }
    if (item) { flush(); text.push(`${item[1]}. ${item[2]}`); flush(); continue; }
    if (!l.trim() || /^\s*(?:[-*_]\s*){3,}$/.test(l)) { flush(); continue; }
    if (list.length) list[list.length - 1] += ` ${l.trim()}`;
    else text.push(l.trim().replace(/^>\s?/, ''));
    // Two spaces at the end of a line, and lines of a song or a letter, keep their break.
    if (text.length && (/ {2}$/.test(l) || (l.length < 60 && (lines[i + 1] ?? '').trim() && !/[|#]/.test(lines[i + 1] ?? '')))) flush();
  }
  flush();
  return { ...(title !== undefined ? { title } : {}), blocks };
}

export interface Picture { bytes: Uint8Array; width: number; height: number; alt: string }

/** The file, or why it can't be made (letters that the PDF font doesn't have). */
export async function markdownFile(title: string, markdown: string, format: 'pdf' | 'docx', picture?: Picture, now = new Date()): Promise<{ bytes: Uint8Array } | { problem: string }> {
  const { blocks, title: own } = markdownBlocks(markdown);
  // The first heading is usually the title again.
  const same = own !== undefined && own.trim().toLowerCase() === title.trim().toLowerCase();
  if (own !== undefined && !same) blocks.unshift({ kind: 'heading', text: own });
  if (picture) blocks.unshift({ kind: 'picture', ...picture });
  const date = now.toISOString().slice(0, 10);
  if (format === 'docx') return { bytes: await toDocx(title, date, blocks, undefined, inline) };
  const notes: string[] = [];
  const bytes = await toPdf(title, date, blocks, () => Promise.resolve(null), notes, inline);
  return notes.length ? { problem: notes[0] } : { bytes };
}
