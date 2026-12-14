// GitLab (gitlab.com and self-managed) through the REST API v4, with a personal access token
// (docs/DEVELOPER_PLATFORM_INTEGRATIONS.md, Phase 1). Projects can sit in nested groups: a project's path is
// "group/subgroup/project", and the API takes it URL-encoded as the project id.
//
// The token needs the `api` scope to change anything (`read_api` reads only). What a token can do on a project comes
// from the project's access level (Developer = 30 can push to unprotected branches and open merge requests) and the
// branch's protection, so most capabilities are known in advance here.

import { ProviderError, kindFromStatus } from '../errors.ts';
import { decodeText } from '../../github.ts';
import type { CapabilityEntry, CapabilityReport, RepoRef } from '../types.ts';
import type {
  ChangeRequestRef, CiRun, CommitDetail, CommitOptions, CommitRef, CommitSummary, FileChanges, RepoInfo, RepoSummary, SearchHit, SourceAccount,
  SourceProvider, TreeEntry,
} from './provider.ts';

/** Stores a snapshot where the sandbox can download it without the token: a link that lasts a few minutes. */
export type SnapshotStash = (bytes: Uint8Array, name: string) => Promise<{ url: string; remove: () => Promise<void> }>;

const DEVELOPER = 30;
const MAX_SNAPSHOT_BYTES = 45 * 1024 * 1024;
const MAX_TREE_PAGES = 50;

export class GitLabError extends ProviderError {
  declare readonly status: number;
  constructor(message: string, status: number) {
    super(message, {
      provider: 'gitlab',
      kind: kindFromStatus(status),
      status,
      fix: status === 401
        ? 'The GitLab token is invalid or expired. Connect GitLab again with a new token.'
        : status === 403
        ? 'Give the token the api scope, and make sure your role on the project is Developer or higher.'
        : undefined,
    });
  }
}

/** One GitLab instance with one token. */
class GitLabApi {
  constructor(readonly host: string, private readonly token: string, readonly fetchImpl: typeof fetch) {}

  get base(): string {
    return `https://${this.host}/api/v4`;
  }

  async request(method: string, path: string, body?: unknown): Promise<Response> {
    const res = await this.fetchImpl(`${this.base}${path}`, {
      method,
      headers: {
        'PRIVATE-TOKEN': this.token,
        Accept: 'application/json',
        'User-Agent': 'aro-ai-agent',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let message = text;
      try {
        const data = JSON.parse(text);
        message = typeof data.message === 'string' ? data.message : JSON.stringify(data.message ?? data.error ?? data);
      } catch { /* not JSON */ }
      throw new GitLabError(`GitLab ${method} ${path.split('?')[0]} failed (${res.status}): ${message.replaceAll(this.token, '[hidden]').slice(0, 300)}`, res.status);
    }
    return res;
  }

  async json(method: string, path: string, body?: unknown): Promise<any> {
    const res = await this.request(method, path, body);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  /** null on 404, the JSON otherwise. */
  async maybe(path: string): Promise<any | null> {
    try {
      return await this.json('GET', path);
    } catch (err) {
      if (err instanceof GitLabError && err.status === 404) return null;
      throw err;
    }
  }
}

const enc = encodeURIComponent;

function accessLevel(project: any): number | undefined {
  const p = project?.permissions;
  if (!p) return undefined;
  const levels = [p.project_access?.access_level, p.group_access?.access_level].filter((n) => typeof n === 'number');
  return levels.length ? Math.max(...levels) : 0;
}

function runStatus(s: string): { status: string; conclusion: string | null } {
  switch (s) {
    case 'success':
      return { status: 'completed', conclusion: 'success' };
    case 'failed':
      return { status: 'completed', conclusion: 'failure' };
    case 'canceled':
      return { status: 'completed', conclusion: 'cancelled' };
    case 'skipped':
      return { status: 'completed', conclusion: 'skipped' };
    case 'manual':
      return { status: 'completed', conclusion: 'neutral' };
    case 'running':
      return { status: 'in_progress', conclusion: null };
    default:
      return { status: 'queued', conclusion: null };
  }
}

export class GitLabSource implements SourceProvider {
  readonly provider = 'gitlab' as const;
  readonly repo: RepoRef;
  private readonly api: GitLabApi;
  private readonly pid: string;
  private project: any = null;
  private snapshots = new Map<string, { url: string; at: number; remove: () => Promise<void> }>();

  /**
   * scopes: the token's scopes as GitLab reported them when it was connected (empty when unknown).
   * stash: where snapshots go for the sandbox; without it, running code isn't available.
   */
  constructor(
    host: string,
    token: string,
    readonly namespace: string,
    readonly name: string,
    fetchImpl: typeof fetch = fetch,
    private readonly scopes: string[] = [],
    private readonly stash?: SnapshotStash,
    private readonly now: () => number = Date.now,
  ) {
    this.api = new GitLabApi(host, token, fetchImpl);
    this.pid = enc(`${namespace}/${name}`);
    this.repo = { provider: 'gitlab', host, namespace: namespace.split('/'), name };
  }

  get fullName(): string {
    return `${this.namespace}/${this.name}`;
  }
  get webUrl(): string {
    return `https://${this.api.host}/${this.fullName}`;
  }
  /** Downloads ARO makes from this host carry the token; the sandbox only ever gets stored copies. */
  get fetcher(): typeof fetch {
    return this.api.fetchImpl;
  }

  private p(path: string): string {
    return `/projects/${this.pid}${path}`;
  }

  private async loadProject(fresh = false): Promise<any> {
    if (!this.project || fresh) this.project = await this.api.json('GET', this.p(''));
    return this.project;
  }

  async getRepo(): Promise<RepoInfo> {
    const project = await this.loadProject(true);
    const level = accessLevel(project);
    return {
      defaultBranch: project.default_branch || 'main',
      private: project.visibility !== 'public',
      archived: project.archived === true,
      canPush: level === undefined ? undefined : level >= DEVELOPER,
    };
  }

  async capabilities(info?: RepoInfo): Promise<CapabilityReport> {
    const repo = info ?? await this.getRepo();
    const project = await this.loadProject();
    const level = accessLevel(project) ?? 0;
    const known = this.scopes.length > 0;
    const writeScope = !known || this.scopes.includes('api');
    const no = (reason: string, fix?: string): CapabilityEntry => ({ status: 'no', reason, fix });
    const push: CapabilityEntry = repo.archived
      ? no('the project is archived', 'Unarchive it in GitLab (Settings → General → Advanced).')
      : !writeScope
      ? no('the token only has read access', 'Make a token with the api scope and connect GitLab again.')
      : repo.canPush === false
      ? no('your role on this project is below Developer', 'Ask a maintainer for the Developer role or higher.')
      : known
      ? { status: 'yes' }
      : { status: 'unknown', reason: "GitLab didn't say which scopes the token has" };

    // Pushing straight to the default branch: protected branches name who may push.
    let pushDefault: CapabilityEntry = push;
    if (push.status !== 'no' && project.default_branch) {
      const protection = await this.api.maybe(this.p(`/protected_branches/${enc(project.default_branch)}`)).catch(() => undefined);
      if (protection === undefined) {
        pushDefault = { status: 'unknown', reason: "GitLab didn't say whether the default branch is protected" };
      } else if (protection) {
        const allowed = (protection.push_access_levels ?? []).map((l: any) => Number(l.access_level)).filter((n: number) => n > 0);
        if (!allowed.length || level < Math.min(...allowed)) {
          pushDefault = no(`"${project.default_branch}" is protected`, 'ARO works on its own branch and opens a merge request instead.');
        }
      }
    }
    const merge: CapabilityEntry = push.status !== 'yes'
      ? push
      : { status: 'unknown', reason: 'approval rules or "pipelines must succeed" may block it, which GitLab checks when ARO asks' };
    return {
      'repo.read': { status: 'yes' },
      'code.search': { status: 'yes' },
      'branch.create': push,
      'commit.push': push,
      'commit.push_default': pushDefault,
      'change_request.open': push,
      'change_request.merge': merge,
      'ci.read': { status: 'yes' },
      'ci.logs': { status: 'yes' },
    };
  }

  async branchHead(branch: string): Promise<string | null> {
    const data = await this.api.maybe(this.p(`/repository/branches/${enc(branch)}`));
    return data?.commit?.id ?? null;
  }

  async isEmpty(_defaultBranch: string): Promise<boolean> {
    return (await this.loadProject(true)).empty_repo === true;
  }

  async initialize(branch: string, path: string, content: string, message: string): Promise<string> {
    await this.api.json('POST', this.p(`/repository/files/${enc(path)}`), { branch, content, commit_message: message });
    this.project = null;
    return (await this.branchHead(branch)) ?? '';
  }

  async createBranch(branch: string, fromSha: string): Promise<void> {
    await this.api.json('POST', this.p('/repository/branches'), { branch, ref: fromSha });
  }

  async listTree(ref: string): Promise<{ entries: TreeEntry[]; truncated: boolean }> {
    const entries: TreeEntry[] = [];
    for (let page = 1; page <= MAX_TREE_PAGES; page++) {
      const res = await this.api.request('GET', this.p(`/repository/tree?ref=${enc(ref)}&recursive=true&per_page=100&page=${page}`));
      const list = (await res.json()) as any[];
      for (const e of list) {
        if (e.type === 'blob') entries.push({ path: e.path, mode: e.mode ?? '100644', type: 'blob', sha: e.id });
      }
      const next = res.headers.get('x-next-page');
      if (!next || list.length < 100) return { entries, truncated: false };
    }
    return { entries, truncated: true };
  }

  async readFile(path: string, ref: string): Promise<string | null> {
    try {
      return decodeText(await (await this.api.request('GET', this.p(`/repository/files/${enc(path)}/raw?ref=${enc(ref)}`))).arrayBuffer());
    } catch (err) {
      if (err instanceof GitLabError && err.status === 404) return null;
      throw err;
    }
  }

  async searchCode(query: string, limit = 20): Promise<SearchHit[]> {
    const ref = (await this.loadProject()).default_branch;
    const hits = await this.api.json('GET', this.p(`/search?scope=blobs&search=${enc(query)}&per_page=${Math.min(limit, 50)}${ref ? `&ref=${enc(ref)}` : ''}`));
    return (hits as any[]).map((h) => ({ path: h.path ?? h.filename, fragments: h.data ? [String(h.data)] : [] }));
  }

  /** A short-lived link to a copy of the archive: GitLab's own archive link needs the token. */
  async snapshotUrl(ref: string): Promise<string> {
    const cached = this.snapshots.get(ref);
    if (cached && this.now() - cached.at < 8 * 60_000) return cached.url;
    if (!this.stash) {
      throw new ProviderError("ARO can't copy this GitLab project for running code here (no file storage on the server).", {
        provider: 'gitlab', kind: 'unsupported', status: 501,
      });
    }
    const res = await this.api.request('GET', this.p(`/repository/archive.tar.gz?sha=${enc(ref)}`));
    const size = Number(res.headers.get('content-length') ?? 0);
    if (size > MAX_SNAPSHOT_BYTES) throw new ProviderError('The project is too large to copy for running code (45 MB at most).', { provider: 'gitlab', kind: 'invalid', status: 413 });
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > MAX_SNAPSHOT_BYTES) throw new ProviderError('The project is too large to copy for running code (45 MB at most).', { provider: 'gitlab', kind: 'invalid', status: 413 });
    const stored = await this.stash(bytes, `${this.name}-${ref.replace(/[^A-Za-z0-9._-]/g, '_')}.tar.gz`);
    await cached?.remove().catch(() => {});
    this.snapshots.set(ref, { ...stored, at: this.now() });
    return stored.url;
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.snapshots.values()].map((s) => s.remove().catch(() => {})));
    this.snapshots.clear();
  }

  async commit(branch: string, message: string, changes: FileChanges, modes: Record<string, string> = {}, opts: CommitOptions = {}): Promise<CommitRef> {
    // GitLab wants to be told whether each file is created or updated.
    const paths = Object.keys(changes);
    const exists = new Map<string, boolean>();
    for (let i = 0; i < paths.length; i += 8) {
      await Promise.all(paths.slice(i, i + 8).map(async (path) => {
        try {
          await this.api.request('HEAD', this.p(`/repository/files/${enc(path)}?ref=${enc(branch)}`));
          exists.set(path, true);
        } catch (err) {
          if (err instanceof GitLabError && err.status === 404) exists.set(path, false);
          else throw err;
        }
      }));
    }
    const actions = paths.flatMap((path) => {
      const content = changes[path];
      if (content === null) return exists.get(path) ? [{ action: 'delete', file_path: path }] : [];
      return [{
        action: exists.get(path) ? 'update' : 'create',
        file_path: path,
        content,
        ...(modes[path] === '100755' ? { execute_filemode: true } : {}),
      }];
    });
    if (!actions.length) throw new ProviderError('Nothing to commit.', { provider: 'gitlab', kind: 'invalid', status: 400 });
    // GitLab has no "only on top of this commit" option: check just before (a narrow window remains).
    if (opts.expectedHead && (await this.branchHead(branch)) !== opts.expectedHead) {
      throw new ProviderError(`The branch ${branch} moved while ARO was committing. Try again.`, { provider: 'gitlab', kind: 'conflict', status: 409 });
    }
    const data = await this.api.json('POST', this.p('/repository/commits'), { branch, commit_message: message, actions });
    return { sha: data.id, url: data.web_url ?? `${this.webUrl}/-/commit/${data.id}` };
  }

  async history(ref: string, path?: string, limit = 15): Promise<CommitSummary[]> {
    const q = new URLSearchParams({ ref_name: ref, per_page: String(Math.min(Math.max(limit, 1), 30)) });
    if (path) q.set('path', path);
    const data = await this.api.json('GET', this.p(`/repository/commits?${q}`));
    return (data as any[]).map((c) => ({ sha: c.id, date: c.authored_date ?? c.created_at ?? '', author: c.author_name ?? '', message: c.message ?? c.title ?? '' }));
  }

  async getCommit(sha: string): Promise<CommitDetail> {
    const c = await this.api.json('GET', this.p(`/repository/commits/${enc(sha)}`));
    const diffs = await this.api.json('GET', this.p(`/repository/commits/${enc(sha)}/diff?per_page=100`));
    return {
      sha: c.id,
      message: c.message ?? '',
      files: (diffs as any[]).map((d) => {
        const lines = String(d.diff ?? '').split('\n');
        return {
          filename: d.new_path ?? d.old_path,
          status: d.new_file ? 'added' : d.deleted_file ? 'removed' : d.renamed_file ? 'renamed' : 'modified',
          additions: lines.filter((l) => l.startsWith('+') && !l.startsWith('+++')).length,
          deletions: lines.filter((l) => l.startsWith('-') && !l.startsWith('---')).length,
          patch: d.diff,
        };
      }),
    };
  }

  async openChangeRequest(head: string, base: string, title: string, body: string): Promise<ChangeRequestRef> {
    const mr = await this.api.json('POST', this.p('/merge_requests'), { source_branch: head, target_branch: base, title, description: body });
    return { number: mr.iid, url: mr.web_url };
  }

  async ciRuns(sha: string): Promise<CiRun[]> {
    const pipelines = await this.api.json('GET', this.p(`/pipelines?sha=${enc(sha)}&per_page=5&order_by=id&sort=desc`));
    const latest = (pipelines as any[])[0];
    if (!latest) return [];
    const jobs = await this.api.json('GET', this.p(`/pipelines/${latest.id}/jobs?per_page=100`));
    if (!(jobs as any[]).length) return [{ name: 'pipeline', ...runStatus(latest.status), url: latest.web_url }];
    return (jobs as any[]).map((j) => ({ id: String(j.id), name: j.stage ? `${j.stage}: ${j.name}` : j.name, ...runStatus(j.status), url: j.web_url }));
  }

  async ciLog(id: string): Promise<string> {
    if (!/^\d{1,15}$/.test(id)) throw new ProviderError('Unknown job.', { provider: 'gitlab', kind: 'invalid', status: 400 });
    const text = await (await this.api.request('GET', this.p(`/jobs/${id}/trace`))).text();
    // eslint-disable-next-line no-control-regex
    return text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/section_(start|end):\d+:\S+\r?/g, '').slice(-6_000);
  }

  async mergeChangeRequest(number: number): Promise<{ sha: string | null; url: string }> {
    try {
      const mr = await this.api.json('PUT', this.p(`/merge_requests/${number}/merge`), {});
      return { sha: mr.merge_commit_sha ?? mr.sha ?? null, url: mr.web_url ?? `${this.webUrl}/-/merge_requests/${number}` };
    } catch (err) {
      // 405/406/409/422: not mergeable yet (conflicts, approvals, a pipeline that must pass, or a draft).
      if (err instanceof GitLabError && [405, 406, 409, 422].includes(err.status)) {
        throw new GitLabError(`GitLab won't merge it yet: ${err.message}`, 409);
      }
      throw err;
    }
  }
}

export class GitLabAccount implements SourceAccount {
  readonly provider = 'gitlab' as const;
  private readonly api: GitLabApi;

  constructor(readonly host: string, token: string, fetchImpl: typeof fetch = fetch) {
    this.api = new GitLabApi(host, token, fetchImpl);
  }

  async viewer(): Promise<{ login: string; id: string; scopes: string[] }> {
    const me = await this.api.json('GET', '/user');
    // GitLab 15.5 and later say which scopes the token has; older instances don't (then scopes stay unknown).
    const self = await this.api.maybe('/personal_access_tokens/self').catch(() => null);
    return { login: String(me?.username ?? ''), id: String(me?.id ?? ''), scopes: Array.isArray(self?.scopes) ? self.scopes.map(String) : [] };
  }

  async listRepos(opts: { page?: number } = {}): Promise<RepoSummary[]> {
    const page = Math.max(1, Math.min(opts.page ?? 1, 10));
    const data = await this.api.json('GET', `/projects?membership=true&min_access_level=${DEVELOPER}&archived=false&order_by=last_activity_at&per_page=100&page=${page}`);
    return (data as any[]).map((p) => this.summary(p));
  }

  async createRepo(opts: { name: string; description?: string; private: boolean }): Promise<RepoSummary> {
    const data = await this.api.json('POST', '/projects', {
      name: opts.name, path: opts.name, visibility: opts.private ? 'private' : 'public', initialize_with_readme: true,
      ...(opts.description ? { description: opts.description } : {}),
    });
    return this.summary(data);
  }

  capabilities(scopes: string[]): CapabilityReport {
    const write = scopes.length === 0 || scopes.includes('api');
    return {
      'repo.list': { status: 'yes' },
      'repo.create': write
        ? { status: scopes.length ? 'yes' : 'unknown' }
        : { status: 'no', reason: 'the token only has read access', fix: 'Make a token with the api scope and connect GitLab again.' },
    };
  }

  private summary(p: any): RepoSummary {
    const namespace = String(p.namespace?.full_path ?? String(p.path_with_namespace ?? '').split('/').slice(0, -1).join('/'));
    const level = accessLevel(p);
    return {
      ref: { provider: 'gitlab', host: this.host, namespace: namespace.split('/').filter(Boolean), name: String(p.path ?? p.name) },
      defaultBranch: p.default_branch || 'main',
      private: p.visibility !== 'public',
      canPush: level === undefined ? true : level >= DEVELOPER,
      description: p.description ?? null,
    };
  }
}
