// A read-only snapshot of a repository for whole-repo search inside the Edge
// Function (no sandbox, no cost): GitHub's tarball is downloaded through its
// short-lived link, gunzipped and untarred in memory, and text files are kept.
// grep / find_files then run over every file, with the agent's staged edits
// layered on top.

export interface Snapshot {
  files: Map<string, string>;
  /** Files left out: binary, too large, or past the size budget. */
  skipped: number;
  truncated: boolean;
}

export const SNAPSHOT_LIMITS = {
  /** Uncompressed tar bytes read at most. */
  maxTarBytes: 120 * 1024 * 1024,
  maxFileBytes: 512 * 1024,
  maxTextBytes: 60 * 1024 * 1024,
};

const decoder = new TextDecoder('utf-8', { fatal: false });

function field(buf: Uint8Array, start: number, len: number): string {
  let end = start;
  while (end < start + len && buf[end] !== 0) end++;
  return decoder.decode(buf.subarray(start, end));
}

function paxPath(data: Uint8Array): string | null {
  // Records: "<len> <key>=<value>\n"
  const text = decoder.decode(data);
  const m = text.match(/(?:^|\n)\d+ path=([^\n]*)\n/);
  return m ? m[1] : null;
}

/** Parses an uncompressed tar (ustar + pax long names), dropping GitHub's top "<owner>-<repo>-<sha>/" folder. */
export function untar(tar: Uint8Array, limits = SNAPSHOT_LIMITS): Snapshot {
  const files = new Map<string, string>();
  let skipped = 0, textBytes = 0, truncated = false;
  let offset = 0;
  let nextName: string | null = null;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const size = parseInt(field(header, 124, 12).trim() || '0', 8) || 0;
    const type = String.fromCharCode(header[156] || 48);
    const prefix = field(header, 345, 155);
    let name = field(header, 0, 100);
    if (prefix) name = `${prefix}/${name}`;
    const dataStart = offset + 512;
    const data = tar.subarray(dataStart, Math.min(dataStart + size, tar.length));
    offset = dataStart + Math.ceil(size / 512) * 512;

    if (type === 'x') { nextName = paxPath(data); continue; }
    if (type === 'g' || type === 'L') {
      if (type === 'L') nextName = field(data, 0, data.length);
      continue;
    }
    const full = nextName ?? name;
    nextName = null;
    if (type !== '0' && type !== '\0' && type !== '7') continue; // regular files only
    const slash = full.indexOf('/');
    const path = slash >= 0 ? full.slice(slash + 1) : full;
    if (!path || path.startsWith('.git/')) continue;
    if (size > limits.maxFileBytes || data.subarray(0, 8000).includes(0)) { skipped++; continue; }
    if (textBytes + size > limits.maxTextBytes) { skipped++; truncated = true; continue; }
    files.set(path, decoder.decode(data));
    textBytes += size;
  }
  return { files, skipped, truncated };
}

/** Downloads and unpacks a .tar.gz URL (GitHub's tarball redirect target). */
export async function loadSnapshot(url: string, fetchImpl: typeof fetch = fetch, limits = SNAPSHOT_LIMITS): Promise<Snapshot> {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(45_000) });
  if (!res.ok || !res.body) throw new Error(`Couldn't download the repository (${res.status}).`);
  const reader = res.body.pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks: Uint8Array[] = [];
  let total = 0, truncated = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (total + value.length > limits.maxTarBytes) {
      truncated = true;
      await reader.cancel().catch(() => {});
      break;
    }
    chunks.push(value);
    total += value.length;
  }
  const tar = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { tar.set(c, at); at += c.length; }
  const snap = untar(tar, limits);
  return { ...snap, truncated: snap.truncated || truncated };
}

/** "**\/*.dart", "src/**", "*.json" → RegExp over repo paths. A plain prefix ("lib/") matches everything under it. */
export function globToRegExp(glob: string): RegExp {
  const g = glob.trim().replace(/^\.?\//, '');
  if (!/[*?[{]/.test(g)) return new RegExp(`^${g.replace(/[.+^$()|\\]/g, '\\$&')}${g.endsWith('/') ? '' : '(/|$)'}`);
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') { re += g[i + 2] === '/' ? '(?:.*/)?' : '.*'; i += g[i + 2] === '/' ? 2 : 1; } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') { const end = g.indexOf('}', i); re += `(?:${g.slice(i + 1, end).split(',').map((s) => s.replace(/[.+^$()|\\]/g, '\\$&')).join('|')})`; i = end; }
    else re += /[.+^$()|\\[\]]/.test(c) ? `\\${c}` : c;
  }
  // A glob without a slash ("*.ts") matches the file name anywhere.
  return new RegExp(g.includes('/') ? `^${re}$` : `(^|/)${re}$`);
}

/** Patterns likely to backtrack catastrophically on large files. */
export function unsafePattern(pattern: string): boolean {
  return pattern.length > 300 || /\([^)]*[+*][^)]*\)[+*{]/.test(pattern) || /(\.\*){3,}/.test(pattern);
}

export interface GrepOptions {
  pattern: string;
  regex?: boolean;
  ignoreCase?: boolean;
  path?: string;
  context?: number;
  maxResults?: number;
}

/** grep -rn over the snapshot (with staged edits applied). */
export function grep(files: Map<string, string>, o: GrepOptions): string {
  if (!o.pattern) throw new Error('pattern is required');
  if (o.regex !== false && unsafePattern(o.pattern)) throw new Error('That pattern could be very slow; use a simpler one or regex: false.');
  const re = new RegExp(o.regex === false ? o.pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : o.pattern, o.ignoreCase ? 'i' : '');
  const scope = o.path ? globToRegExp(o.path) : null;
  const ctx = Math.min(Math.max(o.context ?? 0, 0), 3);
  const max = Math.min(Math.max(o.maxResults ?? 80, 1), 300);
  const out: string[] = [];
  let hits = 0, filesHit = 0;
  const started = Date.now();
  for (const path of [...files.keys()].sort()) {
    if (scope && !scope.test(path)) continue;
    const lines = files.get(path)!.split('\n');
    let fileHit = false;
    for (let i = 0; i < lines.length; i++) {
      if (!re.test(lines[i])) continue;
      if (!fileHit) { filesHit++; fileHit = true; }
      hits++;
      if (hits <= max) {
        if (ctx) {
          for (let j = Math.max(0, i - ctx); j <= Math.min(lines.length - 1, i + ctx); j++) {
            out.push(`${path}:${j + 1}${j === i ? ':' : '-'} ${lines[j].slice(0, 300)}`);
          }
          out.push('--');
        } else {
          out.push(`${path}:${i + 1}: ${lines[i].slice(0, 300)}`);
        }
      }
    }
    if (Date.now() - started > 4_000) { out.push('… (stopped after 4 s — narrow the path)'); break; }
  }
  if (!hits) return `No matches for ${JSON.stringify(o.pattern)}${o.path ? ` in ${o.path}` : ''}.`;
  return [...out, `${hits} match(es) in ${filesHit} file(s)${hits > max ? ` (showing the first ${max})` : ''}.`].join('\n');
}

export function findFiles(files: Map<string, string>, glob: string, max = 500): string {
  const re = globToRegExp(glob);
  const matches = [...files.keys()].filter((p) => re.test(p)).sort();
  if (!matches.length) return `No files match ${glob}.`;
  return [...matches.slice(0, max), ...(matches.length > max ? [`… ${matches.length - max} more`] : []), `${matches.length} file(s).`].join('\n');
}
