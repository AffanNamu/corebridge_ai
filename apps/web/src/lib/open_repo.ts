import type { Repo } from '@/lib/code';
import { repoName } from '@/lib/code';

/**
 * "Open corebridge ai and fix the login": the server answers with an `open_repo` event (Code Studio) or
 * `meta.openRepo` (chat). The page then opens that repository's chat and carries the conversation so far into it.
 * Mirrors the app's lib/presentation/widgets/repo_picker.dart.
 */
export interface OpenRepoEvent { repo?: Record<string, unknown>; choices?: Record<string, unknown>[]; task?: string; text?: string }

export interface OpenRequest {
  repo: Repo; task: string; carried?: string; carriedFrom?: string;
  /** Messages still waiting in the chat this came from: they go on waiting in the new one. */
  waiting?: string[];
}

/** A repository from the server's event. */
export function repoFromEvent(m: Record<string, unknown>): Repo {
  return {
    provider: typeof m.provider === 'string' ? m.provider : 'github',
    ...(typeof m.host === 'string' ? { host: m.host } : {}),
    ...(typeof m.connectionId === 'string' ? { connectionId: m.connectionId } : {}),
    owner: String(m.owner ?? ''), name: String(m.name ?? ''),
    defaultBranch: typeof m.defaultBranch === 'string' && m.defaultBranch ? m.defaultBranch : 'main',
    private: m.private === true, canPush: m.canPush !== false,
    description: typeof m.description === 'string' ? m.description : null,
  };
}

/** The repositories an event offers: one to open, or several to choose from. */
export function eventRepos(e: OpenRepoEvent): Repo[] {
  if (e.repo && typeof e.repo === 'object') return [repoFromEvent(e.repo)];
  return (Array.isArray(e.choices) ? e.choices : []).filter((c) => c && typeof c === 'object').map(repoFromEvent);
}

/** The conversation so far, as "User: …" and "ARO: …" lines, keeping the newest `max` characters. */
export function carriedConversation(lines: { who: 'User' | 'ARO'; text: string }[], max = 6000): string {
  const all = lines.filter((l) => l.text.trim()).map((l) => `${l.who}: ${l.text.trim()}`).join('\n');
  return all.length > max ? all.slice(all.length - max) : all;
}

const KEY = 'aro-open-repo';

/** Keeps the request for the page that opens next (the carried text is too long for its address). */
export function handOff(req: OpenRequest): string {
  try { sessionStorage.setItem(KEY, JSON.stringify(req)); } catch { /* opens without the carried part */ }
  const r = req.repo;
  return `/code-studio/?chat=new&repo=${encodeURIComponent(repoName(r))}&branch=${encodeURIComponent(r.defaultBranch)}&open=1`;
}

/** The handed-off request for this repository, once. */
export function takeHandOff(owner: string, name: string): OpenRequest | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    sessionStorage.removeItem(KEY);
    const req = JSON.parse(raw) as OpenRequest;
    return req?.repo?.owner === owner && req.repo.name === name ? req : null;
  } catch {
    return null;
  }
}
