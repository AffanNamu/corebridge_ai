// Up-to-date library documentation for ARO Code, from Context7 (https://context7.com, REST API v2).
// Two calls: find the library, then fetch the passages that answer the question. Each counts against
// the owner's Context7 quota (free plan: 1,000 a month), so results are cached for an hour and the
// agent may look up only a few times per run. Needs the CONTEXT7_API_KEY secret (ctx7sk…).
// Only the library name and the question are sent, never the user's code.

const BASE = 'https://context7.com/api/v2';
const CACHE_MS = 60 * 60 * 1000;
const CACHE_MAX = 200;
const cache = new Map<string, { at: number; value: string }>();

export interface DocsDeps {
  env: (name: string) => string | undefined;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

export const docsLookupConfigured = (env: (name: string) => string | undefined) => /^ctx7sk/.test(env('CONTEXT7_API_KEY') ?? '');

export class DocsError extends Error {}

export interface LibraryHit {
  id: string;
  title: string;
  description?: string;
  state?: string;
  trustScore?: number;
  benchmarkScore?: number;
  versions?: string[];
}

const LIBRARY_ID = /^\/[^/\s]+\/[^/\s]+([/@][^/\s]+)?$/;

/** The best match: indexed (finalized) first, keeping Context7's order otherwise. */
export function pickLibrary(results: LibraryHit[], wanted: string): LibraryHit | undefined {
  const ready = results.filter((r) => r && typeof r.id === 'string' && (!r.state || r.state === 'finalized'));
  const name = wanted.trim().toLowerCase();
  return ready.find((r) => r.title?.toLowerCase() === name) ?? ready[0];
}

function clipDocs(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  // Cut at a snippet boundary when possible.
  const cut = text.lastIndexOf('\n### ', maxChars);
  return `${text.slice(0, cut > maxChars / 2 ? cut : maxChars).trimEnd()}\n… (more documentation was cut; ask a narrower question)`;
}

async function get(path: string, params: Record<string, string>, deps: DocsDeps): Promise<Response> {
  const url = `${BASE}${path}?${new URLSearchParams(params)}`;
  const res = await (deps.fetchImpl ?? fetch)(url, {
    headers: { Authorization: `Bearer ${deps.env('CONTEXT7_API_KEY') ?? ''}`, 'X-Context7-Source': 'aro-ai' },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.ok) return res;
  let code = '';
  try {
    code = (await res.json())?.error ?? '';
  } catch { /* not JSON */ }
  if (res.status === 404) throw new DocsError('not_found');
  if (res.status === 202) throw new DocsError('Context7 is still indexing this library. Use web_search for now.');
  if (res.status === 429 || res.status === 402) throw new DocsError('The documentation lookup has used up its quota for now. Use web_search and read_webpage instead.');
  if (res.status === 401 || res.status === 403) throw new DocsError(`The documentation lookup is not set up correctly (${code || res.status}). Use web_search instead.`);
  throw new DocsError(`The documentation lookup failed (${res.status}${code ? ` ${code}` : ''}). Use web_search instead.`);
}

/**
 * Documentation passages about `question` for `library` ("next.js", "flutter_riverpod" or a Context7 id
 * like "/vercel/next.js"), optionally for one version. Returns text for the model, with where it came from.
 */
export async function lookupDocs(library: string, question: string, deps: DocsDeps, opts: { version?: string; maxChars?: number } = {}): Promise<string> {
  const lib = library.trim().slice(0, 200);
  const q = question.trim().slice(0, 500);
  if (!lib || !q) throw new DocsError('Send the library and the question.');
  const version = opts.version?.trim().replace(/^v(?=\d)/, '').slice(0, 40) || undefined;
  const maxChars = opts.maxChars ?? 8_000;
  const now = deps.now ?? Date.now;
  const key = JSON.stringify([lib.toLowerCase(), q.toLowerCase(), version ?? '', maxChars]);
  const hit = cache.get(key);
  if (hit && now() - hit.at < CACHE_MS) return hit.value;

  let id = LIBRARY_ID.test(lib) ? lib : '';
  let title = lib;
  let versions: string[] = [];
  if (!id) {
    const found = await (await get('/libs/search', { libraryName: lib, query: q }, deps)).json().catch(() => ({}));
    const best = pickLibrary(Array.isArray(found?.results) ? found.results : [], lib);
    if (!best) return `Context7 has no documentation for "${lib}". Use web_search to find the official docs.`;
    id = best.id;
    title = best.title ?? best.id;
    versions = Array.isArray(best.versions) ? best.versions.slice(0, 8) : [];
  }
  let text: string;
  try {
    const res = await get('/context', { libraryId: id, query: q, type: 'txt', ...(version ? { version } : {}) }, deps);
    text = (await res.text()).trim();
  } catch (err) {
    if (err instanceof DocsError && err.message === 'not_found') {
      return `Context7 found ${title} (${id}) but no passages about that${version ? ` for version ${version}` : ''}. Try other words, or use web_search.`;
    }
    throw err;
  }
  if (!text) return `Context7 returned nothing for ${title} (${id}). Use web_search.`;
  const header = [
    `Documentation for ${title} (${id})${version ? `, version ${version}` : ''}, from Context7 (community-indexed; check against the version this repo uses):`,
    ...(versions.length && !version ? [`Indexed versions: ${versions.join(', ')}. Pass version to match the repo.`] : []),
    '',
  ].join('\n');
  const value = header + clipDocs(text, maxChars);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, { at: now(), value });
  return value;
}

/** For tests. */
export function clearDocsCache() {
  cache.clear();
}
