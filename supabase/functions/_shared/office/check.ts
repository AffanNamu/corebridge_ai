// The "does it open" check ARO runs on every Office file it writes, before saving it: the zip can be read, every XML
// part is well formed, every relationship points at a part that exists, every part has a content type, and the
// text can be read back out of the file with the same reader ARO uses for uploads (_shared/extract.ts).

import { strFromU8, unzipSync } from 'npm:fflate@0.8.2';
import { pptxText, xlsxText } from '../extract.ts';
import { xmlProblem } from './xml.ts';

export interface PackageCheck {
  ok: boolean;
  problems: string[];
  parts: number;
  /** The text read back out of the file. */
  text: string;
}

const MAIN: Record<'xlsx' | 'pptx', string> = { xlsx: 'xl/workbook.xml', pptx: 'ppt/presentation.xml' };

export function checkPackage(bytes: Uint8Array, kind: 'xlsx' | 'pptx'): PackageCheck {
  const problems: string[] = [];
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch (e) {
    return { ok: false, problems: [`The file is not a readable zip (${e instanceof Error ? e.message : e}).`], parts: 0, text: '' };
  }
  const names = Object.keys(files);
  for (const need of ['[Content_Types].xml', '_rels/.rels', MAIN[kind]]) {
    if (!files[need]) problems.push(`The part ${need} is missing.`);
  }
  const xml: Record<string, string> = {};
  for (const n of names) {
    if (!/\.(xml|rels)$/.test(n)) continue;
    xml[n] = strFromU8(files[n]!);
    const p = xmlProblem(xml[n]!);
    if (p) problems.push(`${n}: ${p}`);
  }

  // Content types: every XML part is covered by an Override or a Default for its extension.
  const types = xml['[Content_Types].xml'] ?? '';
  const defaults = new Set([...types.matchAll(/<Default Extension="([^"]+)"/g)].map((m) => m[1]!.toLowerCase()));
  const overrides = new Set([...types.matchAll(/<Override PartName="\/([^"]+)"/g)].map((m) => m[1]!));
  for (const n of names) {
    const ext = n.split('.').pop()!.toLowerCase();
    if (n !== '[Content_Types].xml' && !overrides.has(n) && !defaults.has(ext)) problems.push(`${n} has no content type.`);
  }
  for (const o of overrides) if (!files[o]) problems.push(`A content type is declared for ${o}, which is missing.`);

  // Relationships: every internal target exists.
  for (const [n, body] of Object.entries(xml)) {
    if (!n.endsWith('.rels')) continue;
    const dir = n.replace(/_rels\/[^/]*\.rels$/, '');
    for (const m of body.matchAll(/<Relationship ([^>]*)\/>/g)) {
      const attrs = m[1]!;
      if (/TargetMode="External"/.test(attrs)) continue;
      const target = /Target="([^"]+)"/.exec(attrs)?.[1];
      if (!target) {
        problems.push(`${n} has a relationship without a target.`);
        continue;
      }
      const path = resolve(dir, target);
      if (!files[path]) problems.push(`${n} points at ${path}, which is missing.`);
    }
  }

  // Workbooks inside a deck (chart data) get the same check.
  for (const n of names) {
    if (!/^ppt\/embeddings\/.+\.xlsx$/.test(n)) continue;
    const inner = checkPackage(files[n]!, 'xlsx');
    for (const p of inner.problems) problems.push(`${n}: ${p}`);
  }

  let text = '';
  try {
    text = kind === 'xlsx' ? xlsxText(bytes) : pptxText(bytes);
  } catch (e) {
    problems.push(`The text could not be read back (${e instanceof Error ? e.message : e}).`);
  }
  return { ok: problems.length === 0, problems, parts: names.length, text };
}

function resolve(dir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = (dir + target).split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p !== '.' && p !== '') out.push(p);
  }
  return out.join('/');
}
