'use client';

import { answerIn } from './speech';
import { type AgentEvent, readAgentStream } from './agent_stream';
import { addDoc, collection, deleteField, doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { callFn, functionsUrl } from './api';
import { firebase } from './firebase';

// ARO Code on the web: the same servers (aro-agent with a GitHub repository, aro-studio without one) and the same saved
// tasks (Firestore agentSessions) as the app, so a task started on one continues on the other.

export interface Repo {
  /** 'github' (the default), 'gitlab' or 'bitbucket'; on GitLab the owner can be a nested group path (group/subgroup). */
  provider?: string; host?: string;
  /** The connection it was listed with (aro-connect). */
  connectionId?: string;
  owner: string; name: string; defaultBranch: string; private: boolean; canPush: boolean; description?: string | null;
  /** Just created in ARO to build something from scratch: the first message plans the project (README.md, PLAN.md). */
  isNew?: boolean;
}
export const repoName = (r: Pick<Repo, 'owner' | 'name'>) => `${r.owner}/${r.name}`;
/** GitHub, GitLab, Bitbucket, or a company's own GitLab by its address. */
export const platformOf = (r: Pick<Repo, 'provider' | 'host'>) =>
  r.provider === 'gitlab' ? (r.host && r.host !== 'gitlab.com' ? `GitLab (${r.host})` : 'GitLab') : r.provider === 'bitbucket' ? 'Bitbucket' : 'GitHub';
/** GitLab calls a pull request a merge request. */
export const changeRequestWord = (r: Pick<Repo, 'provider'> | null | undefined) => (r?.provider === 'gitlab' ? 'Merge request' : 'Pull request');
export const connectionLabel = (c: Pick<Connection, 'provider' | 'host'>) => platformOf(c);
const sameRepo = (a: Repo, b: Repo) => repoName(a) === repoName(b) && (a.provider ?? 'github') === (b.provider ?? 'github');
export { sameRepo };

// ------------------------------------------------------------------ GitHub connection (aro-connect, like the app)
// The key is checked and kept encrypted on ARO's server; the browser only knows the connection's id and the account name.

/** auth: 'token' (a pasted key) or 'oauth' (one-tap Connect GitHub through ARO's GitHub App). */
export interface Connection { id: string; provider: string; kind: string; host: string; login: string; scopes: string[]; status: 'ok' | 'needs_reauth'; auth?: 'token' | 'oauth' }
export interface CapabilityEntry { status: 'yes' | 'no' | 'unknown'; reason?: string; fix?: string }
export interface PlatformInfo { id: string; label: string; kind: 'source' | 'deploy' | 'service'; status: 'available' | 'planned'; phase: number }

/** The user's GitHub connection. The first time, a token saved by an older version (on the user's record) is moved to
 * the server and removed from the record. */
export async function getGitHub(uid: string): Promise<Connection | null> {
  const { connections } = await callFn<{ connections: Connection[] }>('aro-connect', 'list', { kind: 'source' });
  const found = connections.find((c) => c.provider === 'github');
  if (found) return found;
  const ref = doc(firebase().db, 'users', uid);
  const keys = ((await getDoc(ref)).data()?.apiKeys ?? {}) as Record<string, unknown>;
  const old = typeof keys.github === 'string' ? keys.github.trim() : '';
  if (!old) return null;
  const clear = () => setDoc(ref, { apiKeys: { ...keys, github: '', githubLogin: '' } }, { merge: true });
  try {
    const { connection } = await callFn<{ connection: Connection }>('aro-connect', 'connect', { provider: 'github', token: old });
    await clear();
    return connection;
  } catch (e) {
    // GitHub no longer accepts the old token: forget it, so the user is asked to connect again.
    if (/refused this token/i.test(String((e as Error).message))) await clear();
    throw e;
  }
}

/** Every code-host connection (GitHub, GitLab and Bitbucket accounts). */
export async function sourceConnections(): Promise<Connection[]> {
  return (await callFn<{ connections: Connection[] }>('aro-connect', 'list', { kind: 'source' })).connections;
}

/** GitLab: gitlab.com, or a company's own GitLab by its address. ARO checks the address and the token first. */
export async function connectGitLab(token: string, host?: string): Promise<Connection> {
  const h = (host ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0];
  return (await callFn<{ connection: Connection }>('aro-connect', 'connect', { provider: 'gitlab', token: token.trim(), ...(h ? { host: h } : {}) })).connection;
}

/** Bitbucket Cloud: an Atlassian API token as email:token, or a workspace, project or repository access token. */
export async function connectBitbucket(token: string): Promise<Connection> {
  return (await callFn<{ connection: Connection }>('aro-connect', 'connect', { provider: 'bitbucket', token: token.trim() })).connection;
}

/** The user's services (Supabase accounts, Firebase projects): where ARO applies SQL, settings and security rules. */
export async function serviceConnections(): Promise<Connection[]> {
  return (await callFn<{ connections: Connection[] }>('aro-connect', 'list', { kind: 'service' })).connections;
}

/** Supabase: an access token (sbp_…). Firebase: the whole service account key file. ARO checks it first. */
export async function connectService(provider: 'supabase' | 'firebase', secret: string): Promise<Connection> {
  return (await callFn<{ connection: Connection }>('aro-connect', 'connect', { provider, token: secret.trim() })).connection;
}

export async function testConnection(id: string): Promise<boolean> {
  return (await callFn<{ ok: boolean }>('aro-connect', 'test', { id })).ok === true;
}

/** Repositories the user can push to through a connection (any host). */
export async function connectedRepos(c: Connection): Promise<Repo[]> {
  if (c.provider === 'github') return (await listRepos(c.id)).map((r) => ({ ...r, connectionId: c.id }));
  const { repos } = await callFn<{ repos: Repo[] }>('aro-connect', 'repos', { id: c.id });
  return repos.map((r) => ({ ...r, connectionId: c.id }));
}

/** A new repository in the user's own account on the connection's host. */
export async function createRepoOn(c: Connection, opts: { name: string; description?: string; private: boolean }): Promise<Repo> {
  if (c.provider === 'github') return { ...(await createRepo(c.id, opts)), connectionId: c.id };
  const problem = repoNameProblem(opts.name);
  if (problem) throw new Error(problem);
  const { repo } = await callFn<{ repo: Repo }>('aro-connect', 'create_repo', {
    id: c.id, name: opts.name.trim(), private: opts.private, ...(opts.description?.trim() ? { description: opts.description.trim() } : {}),
  });
  return { ...repo, connectionId: c.id, isNew: true };
}

/** The connection a repository is worked on with: the one it was listed with, else the user's account on its host. */
export async function connectionFor(uid: string, repo: Repo): Promise<Connection | null> {
  if ((repo.provider ?? 'github') === 'github') return getGitHub(uid);
  const all = (await sourceConnections()).filter((c) => c.provider === repo.provider);
  return all.find((c) => c.id === repo.connectionId) ?? all.find((c) => c.host === repo.host) ?? null;
}

/** Checks the token with GitHub, then ARO keeps it on its server. Returns the account name. */
export async function connectGitHub(token: string): Promise<string> {
  const { connection } = await callFn<{ connection: Connection }>('aro-connect', 'connect', { provider: 'github', token: token.trim() });
  return connection.login;
}

export async function disconnectGitHub(id: string): Promise<void> {
  await callFn('aro-connect', 'disconnect', { id });
}

/** What a connection can do (on one repository when given). */
export async function connectionCapabilities(id: string, repo?: { owner: string; name: string }): Promise<Record<string, CapabilityEntry>> {
  return (await callFn<{ capabilities: Record<string, CapabilityEntry> }>('aro-connect', 'capabilities', { id, ...(repo ? { repo } : {}) })).capabilities;
}

export async function platforms(): Promise<PlatformInfo[]> {
  return (await callFn<{ providers: PlatformInfo[] }>('aro-connect', 'providers')).providers;
}

/** Whether one-tap Connect GitHub is set up on ARO's server, and GitHub's page for choosing the app's repositories. */
export async function githubAppInfo(): Promise<{ ready: boolean; url: string | null }> {
  const out = await callFn<{ githubApp?: boolean; githubAppUrl?: string }>('aro-connect', 'providers');
  const url = typeof out.githubAppUrl === 'string' && out.githubAppUrl.startsWith('https://github.com/') ? out.githubAppUrl : null;
  return { ready: out.githubApp === true, url };
}

/**
 * One-tap Connect GitHub: the address to open. GitHub asks which repositories ARO may use and to allow ARO, then
 * sends the browser back to ARO's server, which saves the connection. Valid for 15 minutes.
 */
export async function githubStart(): Promise<string> {
  return (await callFn<{ url: string }>('aro-connect', 'github_start')).url;
}

/** One of the GitHub calls ARO's server makes for the user with their connection. */
async function gh<T>(connection: string, method: string, path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const out = await callFn<{ status: number; data: T }>('aro-connect', 'github_call', { id: connection, method, path, ...(body === undefined ? {} : { body }) });
  if (out.status === 401) throw new Error('GitHub stopped accepting your key. Connect GitHub again.');
  return out;
}

interface GhRepo { name: string; owner: { login: string }; default_branch: string; private: boolean; permissions?: { push?: boolean }; description: string | null }

/** The repositories the connection can reach, most recently pushed first (up to 300). */
export async function listRepos(connection: string): Promise<Repo[]> {
  const out: Repo[] = [];
  for (let page = 1; page <= 3; page++) {
    const { status, data: list } = await gh<GhRepo[]>(connection, 'GET', `/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`);
    if (status !== 200 || !Array.isArray(list)) throw new Error(`GitHub answered ${status}.`);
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

/** Creates a repository in the connected account, with a README so it has a first commit and a branch. */
export async function createRepo(connection: string, opts: { name: string; description?: string; private: boolean }): Promise<Repo> {
  const problem = repoNameProblem(opts.name);
  if (problem) throw new Error(problem);
  const { status, data } = await gh<GhRepo & { message?: string; errors?: { message?: string }[] }>(connection, 'POST', '/user/repos', {
    name: opts.name.trim(), ...(opts.description?.trim() ? { description: opts.description.trim() } : {}), private: opts.private, auto_init: true,
  });
  if (status === 403 || status === 404) throw new Error(CREATE_REPO_PERMISSION_HELP);
  if (status === 422) {
    const why = [data?.message, ...(data?.errors ?? []).map((e) => e.message)].join(' ');
    throw new Error(/already exists/i.test(why) ? `You already have a repository called ${opts.name.trim()}. Pick another name.` : why || 'GitHub refused that name.');
  }
  if (status < 200 || status >= 300) throw new Error(`GitHub answered ${status}.`);
  return { owner: data.owner.login, name: data.name, defaultBranch: data.default_branch, private: data.private, canPush: true, description: data.description, isNew: true };
}

// ------------------------------------------------------------------ saved tasks

/** One step of a code chat, saved the same way as the app's AgentTimelineItem. */
export interface Step {
  kind: string; text: string; detail?: string; ok: boolean; url?: string; at: number; input?: string; output?: string;
  /** On ARO's answers: the user's 👍 (1) or 👎 (-1). */
  rating?: number;
}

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
    repo: workspace ? null : {
      provider: x.provider ?? 'github', host: x.host ?? 'github.com', owner: x.repoOwner, name: x.repoName, defaultBranch: x.baseBranch ?? 'main', private: false, canPush: true,
    },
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
    if (t.rating === 1 || t.rating === -1) out.rating = t.rating;
    if (keep && t.input) out.input = t.input.slice(0, 8000);
    if (keep && t.output) out.output = t.output.slice(0, 8000);
    return out;
  });
  const stateJson = s.stateJson && s.stateJson.length < 600_000 ? s.stateJson : null;
  const data = s.repo
    ? {
        ownerId: uid, provider: s.repo.provider ?? 'github', host: s.repo.host ?? 'github.com', repoOwner: s.repo.owner, repoName: s.repo.name, repoFullName: repoName(s.repo), title: s.title, baseBranch: s.repo.defaultBranch,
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

export type { AgentEvent } from './agent_stream';
export { DROPPED_CONNECTION_MESSAGE, isDroppedConnection } from './agent_stream';

const movedFor = new Set<string>();

/**
 * Tool servers (MCP) are kept on ARO's server with their keys (aro-connect, docs/ARO_CONNECT.md). Older app versions
 * kept them in users/{uid}.mcpServers: they are moved once, with ARO's suggested settings (all tools off for a server
 * that was switched off), and the old copy is deleted when every one has moved. The app's Connected tools page
 * retries servers that couldn't be moved.
 */
export async function moveToolServers(uid: string): Promise<{ moved: number; failed: string[] }> {
  const ref = doc(firebase().db, 'users', uid);
  const raw = ((await getDoc(ref)).data()?.mcpServers ?? []) as { name: string; url: string; headerName?: string; token?: string; enabled?: boolean }[];
  if (!Array.isArray(raw) || raw.length === 0) return { moved: 0, failed: [] };
  let moved = 0;
  const failed: string[] = [];
  for (const s of raw) {
    const header = s.headerName?.trim() || 'Authorization';
    const t = (s.token ?? '').trim();
    const value = t && header.toLowerCase() === 'authorization' && !t.includes(' ') ? `Bearer ${t}` : t;
    const server = { name: s.name, url: s.url, ...(value ? { headers: { [header]: value } } : {}) };
    try {
      const out = await callFn<{ connection: { id: string }; ops: { op: string; def_hash: string; cls: string }[] }>('aro-connect', 'mcp_add', { server });
      if (s.enabled === false) {
        await callFn('aro-connect', 'mcp_review', { id: out.connection.id, ops: out.ops.map((o) => ({ op: o.op, def_hash: o.def_hash, cls: o.cls, enabled: false })) });
      }
      moved++;
    } catch (e) {
      failed.push(`${s.name}: ${e instanceof Error ? e.message : e}`);
    }
  }
  if (!failed.length) await updateDoc(ref, { mcpServers: deleteField() });
  return { moved, failed };
}

/** ARO Code's "Install packages without asking" (users/{uid}.autoPackages, shared with the app). Off by default. */
export async function getAutoPackages(uid: string): Promise<boolean> {
  const snap = await getDoc(doc(firebase().db, 'users', uid));
  return snap.data()?.autoPackages === true;
}

export async function setAutoPackages(uid: string, on: boolean): Promise<void> {
  await setDoc(doc(firebase().db, 'users', uid), { autoPackages: on, autoPackagesUpdatedAt: Date.now() }, { merge: true });
}

/** Streams one run of ARO Code: aro-agent in a repository, aro-studio without one. */
export async function* runCode(opts: {
  uid: string; repo: Repo | null; /** The repository's connection id (GitHub or GitLab). */ github?: string; message?: string; continueRun?: boolean; state?: unknown;
  confirm?: Record<string, unknown>; answer?: Record<string, unknown>; signal?: AbortSignal;
  /** Pictures sent with a new message (base64). */
  images?: { mimeType: string; data: string }[];
  /** The user's setting: new packages with no warning signs install without asking. */
  autoPackages?: boolean;
  /** The task's id, sent while there is no state yet, so a run cut off early is found on the server. */
  sessionId?: string;
  /** The message is the one a dropped run was cut off on, sent again by Continue: the server ignores it when it
   *  recovers a newer checkpoint (which already has it). */
  resend?: boolean;
  /** The conversation from the chat this repository was opened from (sent with the first message only). */
  carried?: string; carriedFrom?: string;
}): AsyncGenerator<AgentEvent> {
  const user = firebase().auth.currentUser;
  if (!user) throw new Error('Sign in first.');
  if (!movedFor.has(opts.uid)) {
    movedFor.add(opts.uid);
    await moveToolServers(opts.uid).catch(() => undefined);
  }
  const body: Record<string, unknown> = {
    provider: 'aro', model: 'aro-1.5', apiKey: '',
    ...(opts.message?.trim() ? { message: opts.message.trim() } : {}),
    ...(opts.continueRun ? { continue: true } : {}),
    // This page starts the next round by itself when `done` says auto (docs/BIG_JOBS.md).
    autoContinue: true,
    // It shows the card that takes work to another Studio (docs/SHARED_INTELLIGENCE.md).
    studioHints: true,
    ...answerIn(),
    ...(opts.state ? { state: opts.state } : {}),
    ...(opts.confirm ? { confirm: opts.confirm } : {}),
    ...(opts.answer ? { answer: opts.answer } : {}),
    ...(opts.images?.length ? { images: opts.images } : {}),
    ...(opts.repo?.isNew && !opts.state && opts.message?.trim() ? { newProject: true } : {}),
    ...(opts.autoPackages ? { autoPackages: true } : {}),
    ...(!opts.state && opts.sessionId ? { sessionId: opts.sessionId } : {}),
    ...(opts.resend ? { resend: true } : {}),
    ...(!opts.state && opts.carried?.trim() ? { carried: opts.carried, ...(opts.carriedFrom ? { carriedFrom: opts.carriedFrom } : {}) } : {}),
  };
  if (opts.repo) Object.assign(body, { connectionId: opts.github, repo: { owner: opts.repo.owner, name: opts.repo.name }, baseBranch: opts.repo.defaultBranch, pushMode: 'branch' });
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
  yield* readAgentStream(res.body, opts.signal);
}

/** The text of an event (as the app reads it). */
export const eventText = (e: AgentEvent) => String(e.text ?? e.message ?? e.summary ?? '');
