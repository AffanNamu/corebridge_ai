// Opening a repository by name from a chat ("open bakery-site and fix the menu", "switch to corebridge ai"). ARO
// matches the name against the repositories the user connected (GitHub, GitLab, Bitbucket) and tells the app which
// one to open; the app opens that repository's code chat and carries the conversation over, so work can move between
// two similar repositories in one conversation. Nothing is changed by opening: it only picks where the next message
// goes. A name that fits more than one repository (the same name under two owners) is answered with the choices.

import type { Db } from './db.ts';
import { SSE_DONE, SSE_HEADERS, sseFrame } from './http.ts';
import { accountFor, type Connection, listConnections, openConnection } from './integrations/connections.ts';
import type { RepoSummary } from './integrations/source/provider.ts';

export interface OpenableRepo {
  provider: string;
  host: string;
  owner: string;
  name: string;
  connectionId: string;
  defaultBranch: string;
  private: boolean;
  canPush: boolean | null;
  description: string | null;
}

export type RepoAsk =
  | { kind: 'open'; repo: OpenableRepo; task: string }
  | { kind: 'choose'; repos: OpenableRepo[]; task: string; name: string };

/** Words that open: "open", "switch to", "go to", "work on", "move to", "jump to", "change to", "continue in". */
const VERB = String.raw`(?:re-?open|open(?:\s+up)?|switch(?:\s+over)?\s+to|switch|go\s+(?:back\s+)?to|move\s+to|jump\s+to|change\s+to|work\s+(?:on|in)|continue\s+(?:in|on|with))`;
const FILLER = String.raw`(?:\s+(?:the|my|our|this|that))?(?:\s+(?:repository|repo|project|codebase))?`;
const OPENING = new RegExp(String.raw`(?<![\p{L}\p{N}])${VERB}${FILLER}\s+`, 'giu');
/** "In the bakery repo, …" at the start of a message. */
const IN_REPO_START = /^\s*(?:in|on)\s+(?:the\s+|my\s+|our\s+)?/iu;
const L = String.raw`[\p{L}\p{N}_-]`;
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Cheap check before the repositories are listed: does the message ask to open something? */
export function asksToOpen(text: string): boolean {
  OPENING.lastIndex = 0;
  return OPENING.test(text) || (IN_REPO_START.test(text) && /\b(?:repo|repository)\b/i.test(text));
}

/** A pattern for a repository name however it's written: "corebridge_ai", "corebridge ai", "CoreBridge-AI", "core bridge ai". */
export function namePattern(name: string): string {
  const parts = name.split(/[-_.\s]+|(?<=[\p{Ll}\p{N}])(?=\p{Lu})|(?<=\p{L})(?=\p{N})/u).filter(Boolean);
  return parts.map(escape).join(String.raw`[\s_.-]*`);
}

interface Hit {
  repo: OpenableRepo;
  start: number;
  end: number;
  explicit: boolean;
}

/** The repository the message asks to open, choices when the name fits more than one, or null. */
export function findRepo(text: string, repos: OpenableRepo[]): RepoAsk | null {
  if (!repos.length || !text.trim()) return null;
  // Where a name may start: right after an opening phrase, or after "in the" at the start of the message.
  const starts: number[] = [];
  OPENING.lastIndex = 0;
  for (const m of text.matchAll(OPENING)) starts.push(m.index! + m[0].length);
  const lead = text.match(IN_REPO_START);
  if (lead) starts.push(lead[0].length);

  const hits: Hit[] = [];
  for (const repo of repos) {
    const full = new RegExp(String.raw`(?<!${L})${escape(repo.owner)}\s*/\s*${namePattern(repo.name)}(?!${L})`, 'iu');
    const f = full.exec(text);
    if (f) {
      hits.push({ repo, start: f.index, end: f.index + f[0].length, explicit: true });
      continue;
    }
    const bare = new RegExp(String.raw`^${namePattern(repo.name)}(?!${L})(?:\s+(?:repository|repo|project)(?![\p{L}]))?`, 'iu');
    for (const at of starts) {
      const m = bare.exec(text.slice(at));
      if (m) {
        // "In the X …" at the start needs the word repo after the name, so "in the morning" opens nothing.
        if (lead && at === lead[0].length && !/\b(?:repo|repository|project)\s*$/i.test(m[0]) && !startsAfterOpening(text, at)) continue;
        hits.push({ repo, start: at, end: at + m[0].length, explicit: false });
        break;
      }
    }
  }
  if (!hits.length) return null;
  // Written as owner/name wins; then the longest name (bakery-site-v2 over bakery-site when both fit).
  const explicit = hits.filter((h) => h.explicit);
  let best = explicit.length ? explicit : hits;
  const longest = Math.max(...best.map((h) => h.end - h.start));
  best = best.filter((h) => h.end - h.start === longest);
  const first = best.reduce((a, b) => (b.start < a.start ? b : a));
  const task = taskAfter(text, first.start, first.end);
  if (best.length === 1) return { kind: 'open', repo: best[0]!.repo, task };
  return { kind: 'choose', repos: best.map((h) => h.repo).slice(0, 6), task, name: best[0]!.repo.name };
}

function startsAfterOpening(text: string, at: number): boolean {
  OPENING.lastIndex = 0;
  return [...text.matchAll(OPENING)].some((m) => m.index! + m[0].length === at);
}

/**
 * What the user asked to do there, without the "open X" part: "open bakery and fix the menu" → "fix the menu".
 * Empty when the message only opens.
 */
export function taskAfter(text: string, start: number, end: number): string {
  // The opening phrase before the name, if any.
  let from = start;
  OPENING.lastIndex = 0;
  for (const m of text.matchAll(OPENING)) if (m.index! + m[0].length === start) from = m.index!;
  const lead = text.match(IN_REPO_START);
  if (lead && start === lead[0].length) from = 0;
  const before = text.slice(0, from).replace(/(?:\b(?:please|can you|could you|i want you to|i want to|now|ok(?:ay)?|first|then)\b[\s,]*)+$/i, '').trim();
  const after = text.slice(end).replace(/^[\s,.;:!-]*(?:(?:and|then|and then|to|so|so that|please)\b[\s,]*)*/i, '').trim();
  const task = [before.replace(/[\s,;:-]+$/, ''), after].filter(Boolean).join(' ').trim();
  return /[\p{L}\p{N}]{2,}/u.test(task) && !/^(?:please|now|thanks?|thank you)[.!]*$/i.test(task) ? task : '';
}

/** The user's repositories on every code host they connected: the 100 most recently pushed per account. */
export async function userRepos(
  db: Db, env: (name: string) => string | undefined, user: string, fetchImpl: typeof fetch = fetch,
): Promise<OpenableRepo[]> {
  const conns = (await listConnections(db, user, 'source').catch(() => [] as Connection[])).filter((c) => c.status === 'ok').slice(0, 5);
  const lists = await Promise.all(conns.map(async (c) => {
    try {
      const open = await openConnection(db, env, user, c.id, fetchImpl);
      if (!open?.credential || open.status !== 'ok') return [];
      const repos: RepoSummary[] = await accountFor(open.provider, open.credential, fetchImpl, open.host).listRepos({ page: 1 });
      return repos.map((r): OpenableRepo => ({
        provider: r.ref.provider, host: r.ref.host, owner: r.ref.namespace.join('/'), name: r.ref.name, connectionId: c.id,
        defaultBranch: r.defaultBranch, private: r.private, canPush: r.canPush ?? null, description: r.description ?? null,
      }));
    } catch {
      return [];
    }
  }));
  return lists.flat();
}

/** The SSE payload the app and web act on. */
export function openRepoEvent(ask: RepoAsk, from?: { owner: string; name: string; pending?: number }) {
  const repo = (r: OpenableRepo) => ({
    provider: r.provider, host: r.host, owner: r.owner, name: r.name, connectionId: r.connectionId,
    defaultBranch: r.defaultBranch, private: r.private, canPush: r.canPush, description: r.description,
  });
  const left = from?.pending ? ` Your ${from.pending} unsaved change${from.pending === 1 ? '' : 's'} in ${from.owner}/${from.name} stay in its chat.` : '';
  return ask.kind === 'open'
    ? { type: 'open_repo', repo: repo(ask.repo), task: ask.task, text: `Opening ${ask.repo.owner}/${ask.repo.name}.${left}` }
    : {
      type: 'open_repo', choices: ask.repos.map(repo), task: ask.task,
      text: `More than one of your repositories is called ${ask.name}. Which one should ARO open?`,
    };
}

/**
 * For a chat: the repository the message asks to open, other than `current`. Lists repositories only when the
 * message asks to open something. Null when it doesn't, or the name isn't one of the user's repositories.
 */
export async function repoToOpen(
  db: Db, env: (name: string) => string | undefined, user: string, text: string, current: { owner: string; name: string } | null,
  fetchImpl: typeof fetch = fetch, list: typeof userRepos = userRepos,
): Promise<RepoAsk | null> {
  if (!asksToOpen(text)) return null;
  const repos = await list(db, env, user, fetchImpl);
  const ask = findRepo(text, repos);
  if (!ask || !current) return ask;
  const same = (r: OpenableRepo) => r.owner.toLowerCase() === current.owner.toLowerCase() && r.name.toLowerCase() === current.name.toLowerCase();
  if (ask.kind === 'open') return same(ask.repo) ? null : ask;
  // The current repository is one of the choices: the user most likely means it.
  return ask.repos.some(same) ? null : ask;
}

/** The whole answer to a message that only opens a repository: the event, then done. No model is called. */
export function openRepoResponse(event: Record<string, unknown>): Response {
  const parts = [sseFrame({ type: 'status', text: event.text }), sseFrame(event), sseFrame({ type: 'done', status: 'completed' }), SSE_DONE];
  const body = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    body.set(p, at);
    at += p.length;
  }
  return new Response(body, { headers: SSE_HEADERS });
}

const MAX_CARRIED_CHARS = 6_000;

/**
 * The first message in a repository opened from another chat, with what was said there before it, so "do the same
 * here" works. `carried` is the earlier conversation the app sends (the user's own chat, clipped).
 */
export function withCarried(message: string, carried: unknown, from: unknown, here: string): string {
  if (typeof carried !== 'string' || !carried.trim()) return message;
  const where = typeof from === 'string' && /^[\w./ -]{1,200}$/.test(from) ? from : 'the chat before';
  const text = carried.trim().slice(-MAX_CARRIED_CHARS);
  return `[Earlier in this conversation, in ${where}, before the user opened ${here}:]\n${text}\n[End of the earlier part. ` +
    `Files and changes from there are not in ${here}.]\n\n${message}`;
}
