'use client';

import { addDoc, collection, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { functionsUrl } from './api';
import { firebase } from './firebase';

// ARO Code on the web: the same servers (aro-agent with a GitHub repository, aro-studio without one) and the same saved
// tasks (Firestore agentSessions) as the app, so a task started on one continues on the other.

export interface Repo {
  owner: string; name: string; defaultBranch: string; private: boolean; canPush: boolean; description?: string | null;
  /** Just created in ARO to build something from scratch: the first message plans the project (README.md, PLAN.md). */
  isNew?: boolean;
}
export const repoName = (r: Pick<Repo, 'owner' | 'name'>) => `${r.owner}/${r.name}`;

// ------------------------------------------------------------------ GitHub connection (users/{uid}.apiKeys, like the app)

export async function getGitHub(uid: string): Promise<{ token: string; login: string } | null> {
  const snap = await getDoc(doc(firebase().db, 'users', uid));
  const keys = (snap.data()?.apiKeys ?? {}) as { github?: string; githubLogin?: string };
  return keys.github?.trim() ? { token: keys.github.trim(), login: keys.githubLogin ?? '' } : null;
}

async function gh<T>(token: string, path: string): Promise<T> {
  const res = await fetch(`https://api.github.com${path}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' } });
  if (res.status === 401) throw new Error('GitHub refused the token. Check it and try again.');
  if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
  return res.json() as Promise<T>;
}

/** Checks the token, then saves it (with the GitHub login) on the user's own record. */
export async function connectGitHub(uid: string, token: string): Promise<string> {
  const login = (await gh<{ login: string }>(token.trim(), '/user')).login;
  const ref = doc(firebase().db, 'users', uid);
  const keys = ((await getDoc(ref)).data()?.apiKeys ?? {}) as Record<string, unknown>;
  await setDoc(ref, { apiKeys: { ...keys, github: token.trim(), githubLogin: login } }, { merge: true });
  return login;
}

export async function disconnectGitHub(uid: string): Promise<void> {
  const ref = doc(firebase().db, 'users', uid);
  const keys = ((await getDoc(ref)).data()?.apiKeys ?? {}) as Record<string, unknown>;
  await setDoc(ref, { apiKeys: { ...keys, github: '', githubLogin: '' } }, { merge: true });
}

interface GhRepo { name: string; owner: { login: string }; default_branch: string; private: boolean; permissions?: { push?: boolean }; description: string | null }

/** The repositories the token can reach, most recently pushed first (up to 300). */
export async function listRepos(token: string): Promise<Repo[]> {
  const out: Repo[] = [];
  for (let page = 1; page <= 3; page++) {
    const list = await gh<GhRepo[]>(token, `/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`);
    out.push(...list.map((r) => ({ owner: r.owner.login, name: r.name, defaultBranch: r.default_branch, private: r.private, canPush: r.permissions?.push ?? false, description: r.description })));
    if (list.length < 100) break;
  }
  return out;
}

/** A repository name GitHub accepts, or what to fix. */
export function repoNameProblem(name: string): string | null {
  const n = name.trim();
  if (!n) return 'Give the repository a name.';
  if (n.length > 100) return 'Use at most 100 characters.';
  if (!/^[A-Za-z0-9._-]+$/.test(n)) return 'Use only letters, numbers, dots, dashes and underscores (no spaces).';
  if (n === '.' || n === '..' || n.toLowerCase().endsWith('.git')) return "That name isn't allowed on GitHub.";
  return null;
}

export const CREATE_REPO_PERMISSION_HELP = "Your GitHub token can't create repositories. On GitHub, edit the token: " +
  'Repository access → All repositories, and Permissions → Administration → Read and write ' +
  '(keep Contents and Pull requests → Read and write). Then try again.';

/** Creates a repository in the token owner's account, with a README so it has a first commit and a branch. */
export async function createRepo(token: string, opts: { name: string; description?: string; private: boolean }, fetchImpl: typeof fetch = fetch): Promise<Repo> {
  const problem = repoNameProblem(opts.name);
  if (problem) throw new Error(problem);
  const res = await fetchImpl('https://api.github.com/user/repos', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'content-type': 'application/json' },
    body: JSON.stringify({ name: opts.name.trim(), ...(opts.description?.trim() ? { description: opts.description.trim() } : {}), private: opts.private, auto_init: true }),
  });
  if (res.status === 401) throw new Error('GitHub refused the token. Check it and try again.');
  if (res.status === 403 || res.status === 404) throw new Error(CREATE_REPO_PERMISSION_HELP);
  const data = await res.json().catch(() => ({})) as GhRepo & { message?: string; errors?: { message?: string }[] };
  if (res.status === 422) {
    const why = [data.message, ...(data.errors ?? []).map((e) => e.message)].join(' ');
    throw new Error(/already exists/i.test(why) ? `You already have a repository called ${opts.name.trim()}. Pick another name.` : why || 'GitHub refused that name.');
  }
  if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
  return { owner: data.owner.login, name: data.name, defaultBranch: data.default_branch, private: data.private, canPush: true, description: data.description, isNew: true };
}

// ------------------------------------------------------------------ saved tasks

/** One step of a code chat, saved the same way as the app's AgentTimelineItem. */
export interface Step { kind: string; text: string; detail?: string; ok: boolean; url?: string; at: number; input?: string; output?: string }

export interface Session {
  id: string;
  title: string;
  repo: Repo | null;
  status: string;
  stateJson: string | null;
  timeline: Step[];
  workBranch: string | null;
  commitCount: number;
  pullRequestUrl: string | null;
  createdAt: number;
  updatedAt: number;
}

export async function loadSession(id: string): Promise<Session | null> {
  const snap = await getDoc(doc(firebase().db, 'agentSessions', id));
  const x = snap.data();
  if (!x) return null;
  const workspace = x.kind === 'workspace' || !x.repoOwner;
  return {
    id,
    title: x.title ?? 'Task',
    repo: workspace ? null : { owner: x.repoOwner, name: x.repoName, defaultBranch: x.baseBranch ?? 'main', private: false, canPush: true },
    status: x.status ?? 'idle',
    stateJson: x.stateJson ?? null,
    timeline: (x.timeline ?? []) as Step[],
    workBranch: x.workBranch ?? null,
    commitCount: x.commitCount ?? 0,
    pullRequestUrl: x.pullRequestUrl ?? null,
    createdAt: x.createdAt ?? Date.now(),
    updatedAt: x.updatedAt ?? Date.now(),
  };
}

/** Saves a task (new ones get an id), keeping the document well under Firestore's 1 MiB limit. */
export async function saveSession(uid: string, s: Session): Promise<string> {
  const steps = s.timeline.slice(-200).map((t, i, all) => {
    const keep = i >= all.length - 40;
    const out: Step = { kind: t.kind, text: t.text.slice(0, 20000), ok: t.ok, at: t.at };
    if (t.detail) out.detail = t.detail.slice(0, 8000);
    if (t.url) out.url = t.url;
    if (keep && t.input) out.input = t.input.slice(0, 8000);
    if (keep && t.output) out.output = t.output.slice(0, 8000);
    return out;
  });
  const stateJson = s.stateJson && s.stateJson.length < 600_000 ? s.stateJson : null;
  const data = s.repo
    ? {
        ownerId: uid, repoOwner: s.repo.owner, repoName: s.repo.name, repoFullName: repoName(s.repo), title: s.title, baseBranch: s.repo.defaultBranch,
        workBranch: s.workBranch, pushMode: 'branch', status: s.status, stateJson, timeline: steps, commitCount: s.commitCount,
        pullRequestUrl: s.pullRequestUrl, createdAt: s.createdAt, updatedAt: s.updatedAt,
      }
    : { ownerId: uid, kind: 'workspace', repoFullName: '', title: s.title, status: s.status, stateJson, timeline: steps, createdAt: s.createdAt, updatedAt: s.updatedAt };
  const col = collection(firebase().db, 'agentSessions');
  if (s.id) {
    await updateDoc(doc(col, s.id), data);
    return s.id;
  }
  return (await addDoc(col, data)).id;
}

// ------------------------------------------------------------------ running

export interface AgentEvent { type: string; [key: string]: unknown }

/** The user's connected tool servers (users/{uid}.mcpServers), as the app sends them: up to 3 enabled ones. */
async function mcpServers(uid: string): Promise<Record<string, unknown>[]> {
  const raw = ((await getDoc(doc(firebase().db, 'users', uid))).data()?.mcpServers ?? []) as { name: string; url: string; headerName?: string; token?: string; enabled?: boolean }[];
  return raw.filter((s) => s.enabled !== false && s.url).slice(0, 3).map((s) => {
    const header = s.headerName?.trim() || 'Authorization';
    const t = (s.token ?? '').trim();
    const value = t && header.toLowerCase() === 'authorization' && !t.includes(' ') ? `Bearer ${t}` : t;
    return { name: s.name, url: s.url, ...(value ? { headers: { [header]: value } } : {}) };
  });
}

/** Streams one run of ARO Code: aro-agent in a repository, aro-studio without one. */
export async function* runCode(opts: {
  uid: string; repo: Repo | null; github?: string; message?: string; continueRun?: boolean; state?: unknown;
  confirm?: Record<string, unknown>; answer?: Record<string, unknown>; signal?: AbortSignal;
  /** Pictures sent with a new message (base64). */
  images?: { mimeType: string; data: string }[];
}): AsyncGenerator<AgentEvent> {
  const user = firebase().auth.currentUser;
  if (!user) throw new Error('Sign in first.');
  const mcp = await mcpServers(opts.uid).catch(() => []);
  const body: Record<string, unknown> = {
    provider: 'aro', model: 'aro-1.5', apiKey: '',
    ...(opts.message?.trim() ? { message: opts.message.trim() } : {}),
    ...(opts.continueRun ? { continue: true } : {}),
    ...(opts.state ? { state: opts.state } : {}),
    ...(opts.confirm ? { confirm: opts.confirm } : {}),
    ...(opts.answer ? { answer: opts.answer } : {}),
    ...(mcp.length ? { mcp } : {}),
    ...(opts.images?.length ? { images: opts.images } : {}),
    ...(opts.repo?.isNew && !opts.state && opts.message?.trim() ? { newProject: true } : {}),
  };
  if (opts.repo) Object.assign(body, { githubToken: opts.github, repo: { owner: opts.repo.owner, name: opts.repo.name }, baseBranch: opts.repo.defaultBranch, pushMode: 'branch' });
  const res = await fetch(`${functionsUrl()}/${opts.repo ? 'aro-agent' : 'aro-studio'}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await user.getIdToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: opts.signal,
  });
  if (!res.ok || !res.body) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error ?? `ARO Code error (${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const t = line.trim();
      if (!t.startsWith('data:')) continue;
      const payload = t.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const e = JSON.parse(payload);
        yield { ...e, type: typeof e.type === 'string' ? e.type : 'status' };
      } catch {
        // A partial or non-JSON line: skip it.
      }
    }
  }
}

/** The text of an event (as the app reads it). */
export const eventText = (e: AgentEvent) => String(e.text ?? e.message ?? e.summary ?? '');
