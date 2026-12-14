// Precise edits for ARO Code (docs/ARO_CODE_PATCHES.md): unified-diff patches applied the way `git apply` does,
// Git-style diffs of staged changes, undoing one hunk, three-way merges, and keeping a file's line endings and
// byte-order mark.
//
// Lines are kept WITH their terminator ("text\n"), so a file's last line without a newline is never confused with one
// that has it, and "\ No newline at end of file" round-trips exactly.

import { diffLines, type Op } from './diff.ts';

export class PatchError extends Error {}

// ------------------------------------------------------------------ text formats

export type Eol = 'lf' | 'crlf' | 'mixed' | 'none';
export interface TextFormat {
  bom: boolean;
  eol: Eol;
}

const BOM = '﻿';

/** How a file ends its lines, and whether it starts with a UTF-8 byte-order mark. */
export function textFormat(raw: string): TextFormat {
  const bom = raw.startsWith(BOM);
  const crlf = (raw.match(/\r\n/g) ?? []).length;
  const lf = (raw.match(/\n/g) ?? []).length - crlf;
  return { bom, eol: crlf && lf ? 'mixed' : crlf ? 'crlf' : lf ? 'lf' : 'none' };
}

/**
 * The text tools work on: no byte-order mark, and "\n" line endings when the file uses one kind consistently. A file
 * that mixes both is left as it is (converting it would change lines nobody touched).
 */
export function toLogical(raw: string): { text: string; format: TextFormat } {
  const format = textFormat(raw);
  let text = format.bom ? raw.slice(1) : raw;
  if (format.eol === 'crlf') text = text.replace(/\r\n/g, '\n');
  return { text, format };
}

/** Back from the tools' text to the file's own format: its line endings and byte-order mark are kept. */
export function fromLogical(text: string, format: TextFormat): string {
  let out = text.startsWith(BOM) ? text.slice(1) : text;
  if (format.eol === 'crlf') out = out.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
  else if (format.eol === 'lf') out = out.replace(/\r\n/g, '\n');
  return format.bom ? BOM + out : out;
}

/** Text ARO can edit safely: not binary, and read without invalid UTF-8 (which shows up as U+FFFD). */
export function editableText(raw: string): boolean {
  return !raw.includes('\u0000') && !raw.includes('�');
}

/** "a\nb" → ["a\n", "b"]: every line with its terminator; the last one may have none. */
export function splitLines(text: string): string[] {
  return text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
}

const strip = (line: string) => (line.endsWith('\n') ? line.slice(0, -1) : line);

// ------------------------------------------------------------------ parsing patches

export interface Hunk {
  /** 1-based first line in the old file (0 when the old side is empty). */
  oldStart: number;
  oldLines: string[];
  newLines: string[];
  /** Line of the patch where the hunk starts (for messages). */
  at: number;
  /** The @@ line's counts didn't match the lines that follow (the lines were used). */
  countsFixed?: boolean;
}

export interface FilePatch {
  /** null: the file is created. */
  oldPath: string | null;
  /** null: the file is deleted. */
  newPath: string | null;
  hunks: Hunk[];
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function patchPath(raw: string): string | null {
  const p = raw.split('\t')[0].trim().replace(/^"(.*)"$/, '$1');
  if (p === '/dev/null') return null;
  return p.replace(/^[ab]\//, '');
}

/**
 * Reads a unified diff (`git diff`, `diff -u`) into per-file hunks. Refuses binary patches, renames, copies and mode
 * changes, which ARO's edits don't support. Hunk line counts that don't match are corrected from the lines themselves
 * (models often miscount), never the other way round.
 */
export function parsePatch(patch: string): FilePatch[] {
  let lines = patch.split('\n');
  if (lines.length > 1 && lines.slice(0, -1).every((l) => l.endsWith('\r'))) lines = lines.map((l) => l.replace(/\r$/, ''));
  while (lines.length && lines[lines.length - 1] === '') lines.pop();

  const files: FilePatch[] = [];
  let current: FilePatch | null = null;
  let gitPaths: { old: string | null; new: string | null } | null = null;
  let created = false, deleted = false;
  const isHeaderPair = (i: number) => lines[i]?.startsWith('--- ') && lines[i + 1]?.startsWith('+++ ');

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git (?:"?a\/(.+?)"?) (?:"?b\/(.+?)"?)$/.exec(line);
      gitPaths = m ? { old: m[1], new: m[2] } : null;
      created = deleted = false;
      current = null;
      // A file with no hunks (an empty new or deleted file) still counts.
      const next = lines.slice(i + 1, i + 8);
      const hasHeaders = next.some((l) => l.startsWith('--- '));
      if (!hasHeaders && gitPaths) {
        const isNew = next.some((l) => l.startsWith('new file mode'));
        const isGone = next.some((l) => l.startsWith('deleted file mode'));
        if (isNew || isGone) files.push({ oldPath: isNew ? null : gitPaths.old, newPath: isGone ? null : gitPaths.new, hunks: [] });
      }
      continue;
    }
    if (/^(GIT binary patch|Binary files )/.test(line)) throw new PatchError('Binary patches are not supported. Change binary files another way.');
    if (/^(rename|copy) (from|to) /.test(line)) {
      throw new PatchError('Renames and copies are not supported in a patch: delete the old file and create the new one instead.');
    }
    if (/^(old|new) mode /.test(line)) throw new PatchError('File mode changes are not supported in a patch.');
    if (line.startsWith('new file mode')) created = true;
    if (line.startsWith('deleted file mode')) deleted = true;
    if (isHeaderPair(i)) {
      const oldPath = created ? null : patchPath(line.slice(4));
      const newPath = deleted ? null : patchPath(lines[i + 1].slice(4));
      if (oldPath === null && newPath === null) throw new PatchError(`Line ${i + 1}: a file can't go from nothing to nothing.`);
      current = { oldPath, newPath, hunks: [] };
      files.push(current);
      i++;
      continue;
    }
    const h = HUNK.exec(line);
    if (h) {
      if (!current) throw new PatchError(`Line ${i + 1}: a hunk (@@) without "--- a/path" and "+++ b/path" lines before it.`);
      const oldCount = h[2] === undefined ? 1 : Number(h[2]);
      const newCount = h[4] === undefined ? 1 : Number(h[4]);
      // The hunk's lines run until the next hunk, the next file, or a line that can't be part of a hunk.
      let end = i + 1;
      while (end < lines.length) {
        const l = lines[end];
        if (l.startsWith('@@ ') || l.startsWith('diff --git ') || isHeaderPair(end)) break;
        if (!(l === '' || l[0] === ' ' || l[0] === '+' || l[0] === '-' || l[0] === '\\')) break;
        end++;
      }
      let body = lines.slice(i + 1, end);
      const count = (b: string[]) => ({
        old: b.filter((l) => l === '' || l[0] === ' ' || l[0] === '-').length,
        new: b.filter((l) => l === '' || l[0] === ' ' || l[0] === '+').length,
      });
      // Blank lines after a hunk are separators unless the counts say they are empty context lines.
      while (body.length && body[body.length - 1] === '') {
        const c = count(body);
        if (c.old <= oldCount && c.new <= newCount) break;
        body = body.slice(0, -1);
      }
      const c = count(body);
      const hunk: Hunk = { oldStart: Number(h[1]), oldLines: [], newLines: [], at: i + 1 };
      if (c.old !== oldCount || c.new !== newCount) hunk.countsFixed = true;
      let last: 'old' | 'new' | 'both' | null = null;
      for (const l of body) {
        if (l[0] === '\\') {
          // "\ No newline at end of file": the line before has no terminator.
          const drop = (arr: string[]) => {
            if (arr.length) arr[arr.length - 1] = strip(arr[arr.length - 1]);
          };
          if (last === 'old' || last === 'both') drop(hunk.oldLines);
          if (last === 'new' || last === 'both') drop(hunk.newLines);
          continue;
        }
        const text = (l === '' ? '' : l.slice(1)) + '\n';
        if (l === '' || l[0] === ' ') {
          hunk.oldLines.push(text);
          hunk.newLines.push(text);
          last = 'both';
        } else if (l[0] === '-') {
          hunk.oldLines.push(text);
          last = 'old';
        } else {
          hunk.newLines.push(text);
          last = 'new';
        }
      }
      if (!hunk.oldLines.length && !hunk.newLines.length) throw new PatchError(`Line ${i + 1}: an empty hunk.`);
      current.hunks.push(hunk);
      i = end - 1;
      continue;
    }
  }
  if (!files.length) throw new PatchError('No file changes found. Send a unified diff with "--- a/path", "+++ b/path" and @@ hunks.');
  return files;
}

// ------------------------------------------------------------------ applying

const show = (lines: string[], from: number, to: number) =>
  lines.slice(Math.max(0, from), Math.max(0, to)).map((l, k) => `${String(Math.max(0, from) + k + 1).padStart(5)}  ${strip(l)}`).join('\n');

function matchesAt(lines: string[], want: string[], k: number): boolean {
  if (k < 0 || k + want.length > lines.length) return false;
  for (let j = 0; j < want.length; j++) if (lines[k + j] !== want[j]) return false;
  return true;
}

/**
 * Applies hunks to one file's text, all or none. Like `git apply` without fuzz: a hunk's context and removed lines must
 * match exactly; the @@ line number is a hint. Where the hint doesn't match and the lines appear in more than one other
 * place, the hunk is refused as ambiguous (git would pick the nearest; ARO asks for more context instead).
 */
export function applyHunks(text: string, hunks: Hunk[], path: string): string {
  const lines = splitLines(text);
  let from = 0;
  let shift = 0; // where hunks matched relative to their @@ line, plus the lines added so far
  hunks.forEach((hunk, n) => {
    const label = hunks.length > 1 ? `Hunk ${n + 1} of ${hunks.length} for ${path}` : `The hunk for ${path}`;
    const want = hunk.oldLines;
    if (!want.length) {
      // Only an empty (or new) file can take lines without context, like git apply without --unidiff-zero.
      if (lines.length) {
        throw new PatchError(`${label} adds lines with no unchanged lines around them. Include up to 3 unchanged lines before and after.`);
      }
      lines.push(...hunk.newLines);
      from = lines.length;
      shift += hunk.newLines.length;
      return;
    }
    const hint = Math.max(from, hunk.oldStart - 1 + shift);
    const found: number[] = [];
    for (let k = from; k + want.length <= lines.length; k++) if (matchesAt(lines, want, k)) found.push(k);
    if (!found.length) {
      // Show where it should be and the first line that differs, so the patch can be rebuilt.
      const near = Math.min(Math.max(hint, 0), Math.max(lines.length - 1, 0));
      let differs = '';
      for (let j = 0; j < want.length; j++) {
        if (lines[near + j] !== want[j]) {
          differs = near + j < lines.length
            ? `Line ${near + j + 1} is:\n  ${JSON.stringify(strip(lines[near + j] ?? ''))}\nbut the patch expects:\n  ${JSON.stringify(strip(want[j]))}`
            : `The file ends at line ${lines.length}, before the lines the patch expects.`;
          break;
        }
      }
      throw new PatchError(
        `${label} (@@ -${hunk.oldStart}) doesn't match the current text: its context and removed lines must match exactly.` +
          (differs ? `\n${differs}` : '') +
          (lines.length ? `\nThe file around line ${near + 1} now reads:\n${show(lines, near - 3, near + want.length + 3)}` : '\nThe file is empty.'),
      );
    }
    let at: number;
    if (found.includes(hint)) at = hint;
    else if (found.length === 1) at = found[0];
    else {
      throw new PatchError(
        `${label} (@@ -${hunk.oldStart}) matches ${found.length} places (lines ${found.slice(0, 6).map((k) => k + 1).join(', ')}) and none at the ` +
          'line it names. Add more unchanged lines around the change so it matches one place, or fix the @@ line number.',
      );
    }
    lines.splice(at, want.length, ...hunk.newLines);
    shift = at - (hunk.oldStart - 1) + hunk.newLines.length - want.length;
    from = at + hunk.newLines.length;
  });
  return lines.join('');
}

export interface PatchResult {
  /** path → new raw text (in the file's own format), or null when deleted. */
  changes: Record<string, string | null>;
  files: { path: string; status: 'modified' | 'created' | 'deleted'; added: number; removed: number }[];
  /** Notes for the agent, e.g. corrected hunk counts. */
  notes: string[];
}

/**
 * Applies a multi-file patch, all or nothing: if any file fails, nothing changes and every failure is reported.
 * `read` gives a file's current raw text (null: doesn't exist). Edits are made on the logical text, so CRLF files and
 * byte-order marks are kept.
 */
export async function applyPatch(
  patch: string,
  read: (path: string) => Promise<string | null>,
  checkPath: (path: string) => string = (p) => p,
): Promise<PatchResult> {
  const files = parsePatch(patch);
  const working = new Map<string, string | null>();
  const original = new Map<string, string | null>();
  const get = async (path: string) => {
    if (!working.has(path)) {
      const text = await read(path);
      working.set(path, text);
      original.set(path, text);
    }
    return working.get(path)!;
  };
  const errors: string[] = [];
  const notes: string[] = [];
  for (const fp of files) {
    try {
      const oldPath = fp.oldPath === null ? null : checkPath(fp.oldPath);
      const newPath = fp.newPath === null ? null : checkPath(fp.newPath);
      if (oldPath !== null && newPath !== null && oldPath !== newPath) {
        throw new PatchError(`${oldPath} → ${newPath}: renames are not supported in a patch; delete the old file and create the new one.`);
      }
      const path = (newPath ?? oldPath)!;
      if (fp.hunks.some((h) => h.countsFixed)) notes.push(`${path}: the @@ line counts didn't match the hunk lines; the lines were used.`);
      const current = await get(path);
      if (oldPath === null) {
        if (current !== null) throw new PatchError(`${path} already exists, so the patch can't create it. Patch the existing file instead.`);
        working.set(path, applyHunks('', fp.hunks, path));
        continue;
      }
      if (current === null) throw new PatchError(`${path} doesn't exist (or was deleted earlier in this patch).`);
      if (!editableText(current)) throw new PatchError(`${path} is binary or not valid UTF-8 text, so it can't be patched.`);
      const { text, format } = toLogical(current);
      const next = applyHunks(text, fp.hunks, path);
      if (newPath === null) {
        if (next !== '') throw new PatchError(`The patch deletes ${path} but doesn't remove all of its lines: it doesn't match the current file.`);
        working.set(path, null);
      } else {
        working.set(path, fromLogical(next, format));
      }
    } catch (err) {
      if (!(err instanceof PatchError) && !(err instanceof Error && /^Invalid path|\.git/.test(err.message))) throw err;
      errors.push((err as Error).message);
    }
  }
  if (errors.length) {
    throw new PatchError(
      `The patch was not applied (nothing changed): ${errors.length} problem(s).\n\n${errors.join('\n\n')}\n\n` +
        'Read the current text, then send a corrected patch.',
    );
  }
  const changes: Record<string, string | null> = {};
  const summary: PatchResult['files'] = [];
  for (const [path, text] of working) {
    const before = original.get(path) ?? null;
    if (text === before) continue;
    changes[path] = text;
    const { added, removed } = lineCounts(before, text);
    summary.push({ path, status: before === null ? 'created' : text === null ? 'deleted' : 'modified', added, removed });
  }
  if (!summary.length) throw new PatchError('The patch makes no changes.');
  return { changes, files: summary, notes };
}

// ------------------------------------------------------------------ diffs

const logicalLines = (raw: string | null) => (raw === null ? [] : splitLines(toLogical(raw).text));

/** Lines added and removed between two versions of a file. */
export function lineCounts(before: string | null, after: string | null): { added: number; removed: number } {
  let added = 0, removed = 0;
  for (const op of diffLines(logicalLines(before), logicalLines(after))) {
    if (op.kind === '+') added++;
    else if (op.kind === '-') removed++;
  }
  return { added, removed };
}

function hunkRanges(ops: Op[], context: number): { from: number; to: number }[] {
  const changed = ops.map((op, i) => (op.kind === ' ' ? -1 : i)).filter((i) => i >= 0);
  const out: { from: number; to: number }[] = [];
  let k = 0;
  while (k < changed.length) {
    const from = Math.max(0, changed[k] - context);
    let to = changed[k];
    while (k + 1 < changed.length && changed[k + 1] - to <= context * 2 + 1) to = changed[++k];
    out.push({ from, to: Math.min(ops.length - 1, to + context) });
    k++;
  }
  return out;
}

const range = (start: number, count: number) => (count === 1 ? `${start}` : `${count === 0 ? start - 1 : start},${count}`);

/**
 * A Git-format diff of one file (`before` null: new file, `after` null: deleted), on the logical text. `git apply`
 * reproduces `after` from `before` with it, including a last line without a newline. Hunks are numbered for
 * discard_changes.
 */
export function gitDiff(path: string, before: string | null, after: string | null, context = 3): { text: string; hunks: number } {
  if (before === after) return { text: '', hunks: 0 };
  const a = logicalLines(before), b = logicalLines(after);
  const ops = diffLines(a, b);
  const ranges = hunkRanges(ops, context);
  const out = [`diff --git a/${path} b/${path}`];
  if (before === null) out.push('new file mode 100644');
  if (after === null) out.push('deleted file mode 100644');
  if (!ranges.length) return { text: out.join('\n'), hunks: 0 };
  out.push(`--- ${before === null ? '/dev/null' : `a/${path}`}`, `+++ ${after === null ? '/dev/null' : `b/${path}`}`);
  for (const r of ranges) {
    const hunk = ops.slice(r.from, r.to + 1);
    const aLen = hunk.filter((o) => o.kind !== '+').length;
    const bLen = hunk.filter((o) => o.kind !== '-').length;
    const first = hunk[0];
    out.push(`@@ -${range(first.a + 1, aLen)} +${range(first.b + 1, bLen)} @@`);
    for (const op of hunk) {
      out.push(`${op.kind}${strip(op.line)}`);
      if (!op.line.endsWith('\n')) out.push('\\ No newline at end of file');
    }
  }
  return { text: out.join('\n'), hunks: ranges.length };
}

/**
 * `after` with one of its hunks (1-based, numbered as gitDiff numbers them) put back as it was in `before`; the
 * other hunks stay. Both versions must exist (a new or deleted file is discarded whole).
 */
export function revertHunk(before: string, after: string, index: number, context = 3): string {
  const a = toLogical(before).text;
  const { text: b, format } = toLogical(after);
  const ops = diffLines(splitLines(a), splitLines(b));
  const ranges = hunkRanges(ops, context);
  const target = ranges[index - 1];
  if (!target) throw new PatchError(`There is no hunk ${index}; this file's diff has ${ranges.length}.`);
  const out: string[] = [];
  ops.forEach((op, i) => {
    const inside = i >= target.from && i <= target.to;
    if (op.kind === ' ' || (op.kind === '-' && inside) || (op.kind === '+' && !inside)) out.push(op.line);
  });
  return fromLogical(out.join(''), format);
}

// ------------------------------------------------------------------ three-way merge

interface Region {
  start: number;
  end: number;
  lines: string[];
}

function regions(base: string[], other: string[]): Region[] {
  const out: Region[] = [];
  let cur: Region | null = null;
  for (const op of diffLines(base, other)) {
    if (op.kind === ' ') {
      if (cur) out.push(cur);
      cur = null;
      continue;
    }
    if (!cur) cur = { start: op.a, end: op.a, lines: [] };
    if (op.kind === '-') cur.end = op.a + 1;
    else cur.lines.push(op.line);
  }
  if (cur) out.push(cur);
  return out;
}

function applyRegions(base: string[], start: number, end: number, regs: Region[]): string[] {
  const out: string[] = [];
  let c = start;
  for (const r of regs) {
    out.push(...base.slice(c, r.start), ...r.lines);
    c = r.end;
  }
  out.push(...base.slice(c, end));
  return out;
}

/**
 * Three-way merge of two edits of the same base text (raw texts, compared line by line). Changes to different lines
 * are combined; changes to the same or neighbouring lines conflict unless both sides made the same change. Never
 * guesses: any conflict returns ok:false and nothing merged.
 */
export function merge3(base: string, ours: string, theirs: string): { ok: true; text: string } | { ok: false; conflicts: number; lines: number[] } {
  const b = splitLines(base);
  const mine = regions(b, splitLines(ours)).map((r) => ({ ...r, side: 'o' as const }));
  const other = regions(b, splitLines(theirs)).map((r) => ({ ...r, side: 't' as const }));
  const all = [...mine, ...other].sort((x, y) => x.start - y.start || x.end - y.end);
  const out: string[] = [];
  let cursor = 0;
  const conflictLines: number[] = [];
  for (let i = 0; i < all.length;) {
    const group = [all[i]];
    let gStart = all[i].start, gEnd = all[i].end;
    i++;
    while (i < all.length && all[i].start <= gEnd) {
      group.push(all[i]);
      gStart = Math.min(gStart, all[i].start);
      gEnd = Math.max(gEnd, all[i].end);
      i++;
    }
    const o = group.filter((r) => r.side === 'o'), t = group.filter((r) => r.side === 't');
    const oText = applyRegions(b, gStart, gEnd, o), tText = applyRegions(b, gStart, gEnd, t);
    out.push(...b.slice(cursor, gStart));
    if (!o.length) out.push(...tText);
    else if (!t.length) out.push(...oText);
    else if (oText.join('') === tText.join('')) out.push(...oText);
    else conflictLines.push(gStart + 1);
    cursor = gEnd;
  }
  if (conflictLines.length) return { ok: false, conflicts: conflictLines.length, lines: conflictLines };
  out.push(...b.slice(cursor));
  return { ok: true, text: out.join('') };
}

// ------------------------------------------------------------------ scope

/** Files at least this long get the scope check for targeted edits. */
export const SCOPE_MIN_LINES = 200;
/** A targeted edit may change at most this share of such a file's lines. */
export const SCOPE_MAX_SHARE = 0.4;

/** Why a targeted change is too large for its file, or null when it is in scope. */
export function scopeProblem(path: string, before: string | null, after: string | null): string | null {
  if (before === null || after === null) return null;
  const total = logicalLines(before).length;
  if (total < SCOPE_MIN_LINES) return null;
  const { added, removed } = lineCounts(before, after);
  const share = Math.max(added, removed) / total;
  if (share <= SCOPE_MAX_SHARE) return null;
  return `This would change ${Math.round(share * 100)}% of ${path} (${removed} of ${total} lines removed, ${added} added), more than ` +
    `${Math.round(SCOPE_MAX_SHARE * 100)}% for a targeted edit. Make a smaller change, or if rewriting most of the file is really right, ` +
    'call again with rewrite: true and a reason.';
}
