// Bitbucket Cloud through the REST API 2.0 (https://api.bitbucket.org/2.0), with an Atlassian API token (sent with the
// account's email, as Basic auth) or a repository, project or workspace access token (sent as a Bearer token)
// (docs/DEVELOPER_PLATFORM_INTEGRATIONS.md, Phase 3). A repository is "workspace/slug".
//
// Branch names can contain slashes, which Bitbucket's /src and /commits paths can't tell apart from file paths, so
// branches are turned into commit ids first. Commits go through the /src form endpoint: one commit with every staged
// change, on top of the branch (never a force push).

import { ProviderError, kindFromStatus } from '../errors.ts';
import { decodeText } from '../../github.ts';
import type { CapabilityEntry, CapabilityReport, RepoRef } from '../types.ts';
import type {
  ChangeRequestRef, CiRun, CommitDetail, CommitOptions, CommitRef, CommitSummary, FileChanges, RepoInfo, RepoSummary, SearchHit, SourceAccount,
  SourceProvider, TreeEntry,
} from './provider.ts';
import type { SnapshotStash } from './gitlab.ts';

const API = 'https://api.bitbucket.org/2.0';
const WEB = 'https://bitbucket.org';
const MAX_SNAPSHOT_BYTES = 45 * 1024 * 1024;
const MAX_TREE_PAGES = 40;
const SHA = /^[0-9a-f]{40}$/;

export class BitbucketError extends ProviderError {
  declare readonly status: number;
  constructor(message: string, status: number) {
    super(message, {
      provider: 'bitbucket',
      kind: kindFromStatus(status),
      status,
      fix: status === 401
        ? 'The Bitbucket token is invalid or expired. Connect Bitbucket again: your Atlassian email and an API token (email:token), or an access token.'
        : status === 403
        ? 'Give the token the repository read and write scopes (and pull requests), and make sure you have write access to the repository.'
        : undefined,
    });
  }
}

/** "email:token" is an Atlassian API token (Basic auth); anything else is an access token (Bearer). */
export function bitbucketAuth(credential: string): string {
  const at = credential.indexOf(':');
  if (at > 0 && credential.slice(0, at).includes('@')) {
    const bytes = new TextEncoder().encode(credential);
    return `Basic ${btoa(String.fromCharCode(...bytes))}`;
  }
  return `Bearer ${credential}`;
}

class BitbucketApi {
  private readonly auth: string;
  private readonly hide: string[];

  constructor(private readonly credential: string, readonly fetchImpl: typeof fetch) {
    this.auth = bitbucketAuth(credential);
    this.hide = [credential, ...credential.split(':').filter((s) => s.length >= 8), this.auth.split(' ')[1]];
  }

  private clean(s: string): string {
    let out = s;
    for (const h of this.hide) out = out.replaceAll(h, '[hidden]');
    return out;
  }

  async request(method: string, url: string, body?: unknown, form?: FormData): Promise<Response> {
    const res = await this.fetchImpl(url.startsWith('https://') ? url : `${API}${url}`, {
      method,
      headers: {
        Authorization: this.auth,
        Accept: 'application/json',
        'User-Agent': 'aro-ai-agent',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
      redirect: url.startsWith(WEB) ? 'follow' : 'manual',
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let message = text;
      try {
        const data = JSON.parse(text);
        message = String(data?.error?.message ?? data?.error ?? text);
      } catch { /* not JSON */ }
      throw new BitbucketError(`Bitbucket ${method} ${url.split('?')[0].replace(API, '')} failed (${res.status}): ${this.clean(message).slice(0, 300)}`, res.status);
    }
    return res;
  }

  async json(method: string, url: string, body?: unknown): Promise<any> {
    const text = await (await this.request(method, url, body)).text();
    return text ? JSON.parse(text) : null;
  }

  async maybe(url: string): Promise<any | null> {
    try {
      return await this.json('GET', url);
    } catch (err) {
      if (err instanceof BitbucketError && err.status === 404) return null;
      throw err;
    }
  }
}

const enc = encodeURIComponent;
/** File content as a file part: plain form fields would have their line endings turned into CRLF on the way. */
const fileOf = (content: string) => new Blob([content], { type: 'application/octet-stream' });
const encPath = (p: string) => p.split('/').map(enc).join('/');

function ciStatus(state: string): { status: string; conclusion: string | null } {
  switch (state) {
    case 'SUCCESSFUL':
      return { status: 'completed', conclusion: 'success' };
    case 'FAILED':
      return { status: 'completed', conclusion: 'failure' };
    case 'STOPPED':
      return { status: 'completed', conclusion: 'cancelled' };
    default:
      return { status: 'in_progress', conclusion: null };
  }
}

export class BitbucketSource implements SourceProvider {
  readonly provider = 'bitbucket' as const;
  readonly repo: RepoRef;
  private readonly api: BitbucketApi;
  private info: any = null;
  private snapshots = new Map<string, { url: string; at: number; remove: () => Promise<void> }>();

  constructor(
    credential: string,
    readonly workspace: string,
    readonly slug: string,
    fetchImpl: typeof fetch = fetch,
    private readonly stash?: SnapshotStash,
    private readonly now: () => number = Date.now,
  ) {
    if (!/^[A-Za-z0-9_.-]{1,100}$/.test(workspace) || !/^[A-Za-z0-9_.-]{1,100}$/.test(slug)) {
      throw new ProviderError('Bitbucket repositories are workspace/name.', { provider: 'bitbucket', kind: 'invalid', status: 400 });
    }
    this.api = new BitbucketApi(credential, fetchImpl);
    this.repo = { provider: 'bitbucket', host: 'bitbucket.org', namespace: [workspace], name: slug };
  }

  get fullName(): string {
    return `${this.workspace}/${this.slug}`;
  }
  get webUrl(): string {
    return `${WEB}/${this.fullName}`;
  }
  get fetcher(): typeof fetch {
    return this.api.fetchImpl;
  }

  private r(path: string): string {
    return `/repositories/${enc(this.workspace)}/${enc(this.slug)}${path}`;
  }

  /** A branch or commit as a commit id (branch names may contain slashes). */
  private async commitOf(ref: string): Promise<string> {
    if (SHA.test(ref)) return ref;
    const head = await this.branchHead(ref);
    if (!head) throw new BitbucketError(`Bitbucket has no branch "${ref}".`, 404);
    return head;
  }

  async getRepo(): Promise<RepoInfo> {
    this.info = await this.api.json('GET', this.r(''));
    // What the credential may do here: only answered for account tokens (access tokens can't ask).
    let canPush: boolean | undefined;
    const q = enc(`repository.full_name="${this.fullName}"`);
    const perm = await this.api.json('GET', `/user/permissions/repositories?q=${q}`).catch(() => null);
    const p = perm?.values?.[0]?.permission;
    if (typeof p === 'string') canPush = p === 'write' || p === 'admin';
    return { defaultBranch: this.info?.mainbranch?.name || 'main', private: this.info?.is_private !== false, archived: false, canPush };
  }

  async capabilities(info?: RepoInfo): Promise<CapabilityReport> {
    const repo = info ?? await this.getRepo();
    const no = (reason: string, fix?: string): CapabilityEntry => ({ status: 'no', reason, fix });
    const push: CapabilityEntry = repo.canPush === false
      ? no('you only have read access to this repository', 'Ask a workspace admin for write access, or connect with a token that has it.')
      : repo.canPush === true
      ? { status: 'yes' }
      : { status: 'unknown', reason: "an access token can't ask Bitbucket what it may do; Bitbucket checks when ARO pushes" };
    const restricted: CapabilityEntry = push.status === 'no' ? push : { status: 'unknown', reason: 'branch restrictions may block it, which Bitbucket checks when ARO asks' };
    return {
      'repo.read': { status: 'yes' },
      'code.search': { status: 'unknown', reason: 'Bitbucket searches code only in workspaces where code search is turned on' },
      'branch.create': push,
      'commit.push': push,
      'commit.push_default': restricted,
      'change_request.open': push,
      'change_request.merge': restricted,
      'ci.read': { status: 'yes' },
    };
  }

  async branchHead(branch: string): Promise<string | null> {
    const data = await this.api.maybe(this.r(`/refs/branches/${enc(branch)}`));
    return data?.target?.hash ?? null;
  }

  async isEmpty(_defaultBranch: string): Promise<boolean> {
    const data = await this.api.json('GET', this.r('/refs/branches?pagelen=1'));
    return !(data?.values ?? []).length;
  }

  async initialize(branch: string, path: string, content: string, message: string): Promise<string> {
    const form = new FormData();
    form.append('message', message);
    form.append('branch', branch);
    form.append(path, fileOf(content), path.split('/').pop());
    await this.api.request('POST', this.r('/src'), undefined, form);
    return (await this.branchHead(branch)) ?? '';
  }

  async createBranch(branch: string, fromSha: string): Promise<void> {
    await this.api.json('POST', this.r('/refs/branches'), { name: branch, target: { hash: fromSha } });
  }

  async listTree(ref: string): Promise<{ entries: TreeEntry[]; truncated: boolean }> {
    const sha = await this.commitOf(ref);
    const entries: TreeEntry[] = [];
    let next: string | null = this.r(`/src/${sha}/?pagelen=100&max_depth=30`);
    for (let page = 0; next && page < MAX_TREE_PAGES; page++) {
      const data: any = await this.api.json('GET', next);
      for (const e of data?.values ?? []) {
        if (e.type === 'commit_file') {
          entries.push({ path: e.path, mode: (e.attributes ?? []).includes('executable') ? '100755' : '100644', type: 'blob', sha: `${sha}:${e.path}`, size: e.size });
        }
      }
      next = typeof data?.next === 'string' && data.next.startsWith(`${API}/`) ? data.next : null;
    }
    return { entries, truncated: !!next };
  }

  async readFile(path: string, ref: string): Promise<string | null> {
    const sha = SHA.test(ref) ? ref : await this.branchHead(ref);
    if (!sha) return null;
    try {
      const res = await this.api.request('GET', this.r(`/src/${sha}/${encPath(path)}`));
      const text = decodeText(await res.arrayBuffer());
      // A directory answers with a page of entries, not a file.
      if ((res.headers.get('content-type') ?? '').includes('application/json')) {
        try {
          const j = JSON.parse(text);
          if (Array.isArray(j?.values) && 'pagelen' in j) return null;
        } catch { /* a file */ }
      }
      return text;
    } catch (err) {
      if (err instanceof BitbucketError && err.status === 404) return null;
      throw err;
    }
  }

  async searchCode(query: string, limit = 20): Promise<SearchHit[]> {
    const q = enc(`${query} repo:${this.slug}`);
    const data = await this.api.json('GET', `/workspaces/${enc(this.workspace)}/search/code?search_query=${q}&pagelen=${Math.min(limit, 50)}`).catch(() => null);
    return (data?.values ?? []).map((h: any) => ({
      path: h?.file?.path ?? '',
      fragments: (h?.content_matches ?? []).flatMap((m: any) => (m?.lines ?? []).map((l: any) => (l?.segments ?? []).map((s: any) => s?.text ?? '').join(''))).slice(0, 3),
    })).filter((h: SearchHit) => h.path);
  }

  /** A short-lived link to a copy of the archive: Bitbucket's own link needs the credential for private repositories. */
  async snapshotUrl(ref: string): Promise<string> {
    const cached = this.snapshots.get(ref);
    if (cached && this.now() - cached.at < 8 * 60_000) return cached.url;
    if (!this.stash) {
      throw new ProviderError("ARO can't copy this Bitbucket repository for running code here (no file storage on the server).", {
        provider: 'bitbucket', kind: 'unsupported', status: 501,
      });
    }
    const sha = await this.commitOf(ref);
    const res = await this.api.request('GET', `${WEB}/${enc(this.workspace)}/${enc(this.slug)}/get/${sha}.tar.gz`);
    const tooBig = () => new ProviderError('The repository is too large to copy for running code (45 MB at most).', { provider: 'bitbucket', kind: 'invalid', status: 413 });
    if (Number(res.headers.get('content-length') ?? 0) > MAX_SNAPSHOT_BYTES) throw tooBig();
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > MAX_SNAPSHOT_BYTES) throw tooBig();
    const stored = await this.stash(bytes, `${this.slug}-${sha.slice(0, 12)}.tar.gz`);
    await cached?.remove().catch(() => {});
    this.snapshots.set(ref, { ...stored, at: this.now() });
    return stored.url;
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.snapshots.values()].map((s) => s.remove().catch(() => {})));
    this.snapshots.clear();
  }

  async commit(branch: string, message: string, changes: FileChanges, _modes: Record<string, string> = {}, opts: CommitOptions = {}): Promise<CommitRef> {
    const paths = Object.keys(changes);
    if (!paths.length) throw new ProviderError('Nothing to commit.', { provider: 'bitbucket', kind: 'invalid', status: 400 });
    const head = await this.branchHead(branch);
    if (!head) throw new BitbucketError(`Bitbucket has no branch "${branch}".`, 404);
    if (opts.expectedHead && head !== opts.expectedHead) {
      throw new ProviderError(`The branch ${branch} moved while ARO was committing. Try again.`, { provider: 'bitbucket', kind: 'conflict', status: 409 });
    }
    const form = new FormData();
    form.append('message', message);
    form.append('branch', branch);
    // On top of the head ARO saw: if the branch moved meanwhile, Bitbucket refuses instead of losing work.
    form.append('parents', head);
    for (const p of paths) {
      const content = changes[p];
      if (content === null) form.append('files', p);
      else form.append(p, fileOf(content), p.split('/').pop());
    }
    const res = await this.api.request('POST', this.r('/src'), undefined, form);
    await res.body?.cancel().catch(() => {});
    const sha = /\/commit\/([0-9a-f]{40})/.exec(res.headers.get('location') ?? '')?.[1] ?? (await this.branchHead(branch)) ?? '';
    if (sha === head) throw new ProviderError('The branch moved while ARO was committing. Try again.', { provider: 'bitbucket', kind: 'conflict', status: 409 });
    return { sha, url: `${this.webUrl}/commits/${sha}` };
  }

  async history(ref: string, path?: string, limit = 15): Promise<CommitSummary[]> {
    const sha = await this.commitOf(ref);
    const q = new URLSearchParams({ pagelen: String(Math.min(Math.max(limit, 1), 30)) });
    if (path) q.set('path', path);
    const data = await this.api.json('GET', this.r(`/commits/${sha}?${q}`));
    return (data?.values ?? []).map((c: any) => ({ sha: c.hash, date: c.date ?? '', author: c.author?.user?.display_name ?? c.author?.raw ?? '', message: c.message ?? '' }));
  }

  async getCommit(sha: string): Promise<CommitDetail> {
    if (!SHA.test(sha)) throw new ProviderError('Unknown commit.', { provider: 'bitbucket', kind: 'invalid', status: 400 });
    const c = await this.api.json('GET', this.r(`/commit/${sha}`));
    const stat = await this.api.json('GET', this.r(`/diffstat/${sha}?pagelen=100`));
    return {
      sha: c.hash,
      message: c.message ?? '',
      files: (stat?.values ?? []).map((d: any) => ({
        filename: d.new?.path ?? d.old?.path,
        status: d.status === 'added' ? 'added' : d.status === 'removed' ? 'removed' : d.status === 'renamed' ? 'renamed' : 'modified',
        additions: Number(d.lines_added ?? 0),
        deletions: Number(d.lines_removed ?? 0),
      })),
    };
  }

  async openChangeRequest(head: string, base: string, title: string, body: string): Promise<ChangeRequestRef> {
    const pr = await this.api.json('POST', this.r('/pullrequests'), {
      title, description: body, source: { branch: { name: head } }, destination: { branch: { name: base } },
    });
    return { number: pr.id, url: pr.links?.html?.href ?? `${this.webUrl}/pull-requests/${pr.id}` };
  }

  async ciRuns(sha: string): Promise<CiRun[]> {
    const data = await this.api.json('GET', this.r(`/commit/${enc(sha)}/statuses?pagelen=50`));
    return (data?.values ?? []).map((s: any) => ({ id: s.key, name: s.name || s.key, ...ciStatus(s.state), url: s.url ?? '' }));
  }

  async mergeChangeRequest(number: number): Promise<{ sha: string | null; url: string }> {
    try {
      const pr = await this.api.json('POST', this.r(`/pullrequests/${number}/merge`), { close_source_branch: false });
      return { sha: pr?.merge_commit?.hash ?? null, url: pr?.links?.html?.href ?? `${this.webUrl}/pull-requests/${number}` };
    } catch (err) {
      // 400/409/555: not mergeable yet (conflicts, required approvals or builds, branch restrictions).
      if (err instanceof BitbucketError && [400, 409, 555].includes(err.status)) throw new BitbucketError(`Bitbucket won't merge it yet: ${err.message}`, 409);
      throw err;
    }
  }
}

export class BitbucketAccount implements SourceAccount {
  readonly provider = 'bitbucket' as const;
  readonly host = 'bitbucket.org';
  private readonly api: BitbucketApi;

  constructor(credential: string, fetchImpl: typeof fetch = fetch) {
    this.api = new BitbucketApi(credential, fetchImpl);
  }

  async viewer(): Promise<{ login: string; id: string; scopes: string[] }> {
    const res = await this.api.request('GET', '/user');
    const me = await res.json();
    const scopes = (res.headers.get('x-oauth-scopes') ?? '').split(/[\s,]+/).filter(Boolean);
    return { login: String(me?.username ?? me?.nickname ?? me?.display_name ?? ''), id: String(me?.account_id ?? me?.uuid ?? ''), scopes };
  }

  async listRepos(opts: { page?: number } = {}): Promise<RepoSummary[]> {
    const page = Math.max(1, Math.min(opts.page ?? 1, 10));
    const data = await this.api.json('GET', `/repositories?role=contributor&sort=-updated_on&pagelen=100&page=${page}`);
    return (data?.values ?? []).map((r: any) => this.summary(r));
  }

  async createRepo(opts: { name: string; description?: string; private: boolean }): Promise<RepoSummary> {
    const { login } = await this.viewer();
    const slug = opts.name.toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 62);
    if (!login || !slug) throw new ProviderError("ARO couldn't tell which workspace to create it in.", { provider: 'bitbucket', kind: 'invalid', status: 400 });
    const data = await this.api.json('POST', `/repositories/${enc(login)}/${enc(slug)}`, {
      scm: 'git', is_private: opts.private, ...(opts.description ? { description: opts.description } : {}),
    });
    return this.summary(data);
  }

  capabilities(_scopes: string[]): CapabilityReport {
    return {
      'repo.list': { status: 'yes' },
      'repo.create': { status: 'unknown', reason: 'needs a token with the repository admin scope; Bitbucket checks when ARO asks' },
    };
  }

  private summary(r: any): RepoSummary {
    const [workspace, slug] = String(r?.full_name ?? '').split('/');
    return {
      ref: { provider: 'bitbucket', host: this.host, namespace: [r?.workspace?.slug ?? workspace], name: r?.slug ?? slug },
      defaultBranch: r?.mainbranch?.name || 'main',
      private: r?.is_private !== false,
      canPush: true,
      description: r?.description || null,
    };
  }
}
