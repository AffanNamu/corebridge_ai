// The GitHub adapter of the integration layer. It wraps the existing GitHub client (_shared/github.ts) without
// changing what it does, so everything that worked on GitHub keeps working the same way.

import { GitHubClient, GitHubError } from '../../github.ts';
import type { CapabilityReport, RepoRef } from '../types.ts';
import type {
  ChangeRequestRef,
  CiRun,
  CommitDetail,
  CommitRef,
  CommitSummary,
  FileChanges,
  RepoInfo,
  RepoSummary,
  SearchHit,
  SourceAccount,
  SourceProvider,
  TreeEntry,
  CommitOptions,
} from './provider.ts';

const API = 'https://api.github.com';
const HOST = 'github.com';

export class GitHubSource implements SourceProvider {
  readonly provider = 'github' as const;
  readonly repo: RepoRef;

  /** scopes: the classic token scopes GitHub reported when the account was connected (empty for fine-grained tokens). */
  constructor(readonly client: GitHubClient, private readonly scopes: string[] = []) {
    this.repo = { provider: 'github', host: HOST, namespace: [client.owner], name: client.repo };
  }

  static fromToken(token: string, owner: string, name: string, fetchImpl: typeof fetch = fetch, scopes: string[] = []): GitHubSource {
    return new GitHubSource(new GitHubClient(token, owner, name, fetchImpl), scopes);
  }

  get fullName(): string {
    return this.client.fullName;
  }
  get webUrl(): string {
    return `https://github.com/${this.client.fullName}`;
  }
  get fetcher(): typeof fetch {
    return this.client.fetcher;
  }

  async getRepo(): Promise<RepoInfo> {
    return await this.client.getRepo();
  }

  async capabilities(info?: RepoInfo): Promise<CapabilityReport> {
    const repo = info ?? await this.getRepo();
    return githubRepoCapabilities(repo, this.scopes);
  }

  branchHead(branch: string): Promise<string | null> {
    return this.client.branchSha(branch);
  }
  isEmpty(defaultBranch: string): Promise<boolean> {
    return this.client.isEmpty(defaultBranch);
  }
  initialize(branch: string, path: string, content: string, message: string): Promise<string> {
    return this.client.createFile(branch, path, content, message);
  }
  createBranch(branch: string, fromSha: string): Promise<void> {
    return this.client.createBranch(branch, fromSha);
  }
  listTree(ref: string): Promise<{ entries: TreeEntry[]; truncated: boolean }> {
    return this.client.listTree(ref);
  }
  readFile(path: string, ref: string): Promise<string | null> {
    return this.client.readFile(path, ref);
  }
  searchCode(query: string, limit = 20): Promise<SearchHit[]> {
    return this.client.searchCode(query, limit);
  }
  snapshotUrl(ref: string): Promise<string> {
    return this.client.tarballUrl(ref);
  }
  async commit(branch: string, message: string, changes: FileChanges, modes: Record<string, string> = {}, opts: CommitOptions = {}): Promise<CommitRef> {
    try {
      return await this.client.commitChanges(branch, message, changes, modes, opts.expectedHead);
    } catch (err) {
      // GitHub refuses a non-fast-forward ref update with 422: the branch moved under us.
      if (err instanceof GitHubError && err.status === 422) throw new GitHubError(`The branch ${branch} moved on GitHub while ARO was working. ${err.message}`, 409);
      throw err;
    }
  }
  history(ref: string, path?: string, limit?: number): Promise<CommitSummary[]> {
    return this.client.listCommits(ref, path, limit);
  }
  getCommit(sha: string): Promise<CommitDetail> {
    return this.client.getCommit(sha);
  }
  openChangeRequest(head: string, base: string, title: string, body: string): Promise<ChangeRequestRef> {
    return this.client.createPullRequest(head, base, title, body);
  }
  ciRuns(sha: string): Promise<CiRun[]> {
    return this.client.checkRuns(sha);
  }
  async mergeChangeRequest(number: number): Promise<{ sha: string | null; url: string }> {
    try {
      return await this.client.mergePullRequest(number);
    } catch (err) {
      // 405: not mergeable (checks, reviews or branch protection); 409: the head moved.
      if (err instanceof GitHubError && (err.status === 405 || err.status === 409)) {
        throw new GitHubError(`GitHub won't merge it yet: ${err.message}`, 409);
      }
      throw err;
    }
  }
}

/** What a GitHub connection can do on one repository. Fine-grained tokens don't list their permissions, so what
 * can't be known in advance is "unknown", never "yes". */
export function githubRepoCapabilities(info: RepoInfo, scopes: string[]): CapabilityReport {
  const classic = scopes.includes('repo') || (scopes.includes('public_repo') && !info.private);
  const push = info.archived
    ? { status: 'no' as const, reason: 'the repository is archived', fix: 'Unarchive it on GitHub.' }
    : info.canPush === true
    ? { status: 'yes' as const }
    : info.canPush === false
    ? { status: 'no' as const, reason: "the token can't push to this repository", fix: 'Give the token Contents → Read and write for it.' }
    : { status: 'unknown' as const, reason: "GitHub didn't say whether this token can push" };
  return {
    'repo.read': { status: 'yes' },
    'code.search': { status: 'yes' },
    'branch.create': push,
    'commit.push': push,
    'change_request.open': push.status !== 'yes'
      ? push
      : classic
      ? { status: 'yes' }
      : { status: 'unknown', reason: 'it needs Pull requests → Read and write on the token, which GitHub only checks when the request is made' },
    'ci.read': classic ? { status: 'yes' } : { status: 'unknown', reason: 'GitHub only checks access to CI results when ARO asks for them' },
    'change_request.merge': push.status !== 'yes'
      ? push
      : { status: 'unknown', reason: 'branch protection may require reviews or passing checks, which GitHub checks when ARO asks' },
    'ci.logs': { status: 'no', reason: "ARO doesn't read GitHub Actions logs yet; it reads the check results" },
  };
}

export class GitHubAccount implements SourceAccount {
  readonly provider = 'github' as const;
  readonly host = HOST;

  constructor(private readonly token: string, private readonly fetchImpl: typeof fetch = fetch) {}

  private async call(method: string, path: string, body?: unknown): Promise<{ data: any; headers: Headers }> {
    const res = await this.fetchImpl(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'aro-ai-agent',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text().catch(() => '');
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch { /* not JSON */ }
    if (!res.ok) throw new GitHubError(`GitHub ${method} ${path.split('?')[0]} failed (${res.status}): ${String(data?.message ?? text).slice(0, 300)}`, res.status);
    return { data, headers: res.headers };
  }

  async viewer(): Promise<{ login: string; id: string; scopes: string[] }> {
    const { data, headers } = await this.call('GET', '/user');
    const scopes = (headers.get('x-oauth-scopes') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    return { login: String(data?.login ?? ''), id: String(data?.id ?? ''), scopes };
  }

  async listRepos(opts: { page?: number } = {}): Promise<RepoSummary[]> {
    const page = Math.max(1, Math.min(opts.page ?? 1, 10));
    const { data } = await this.call('GET', `/user/repos?per_page=100&page=${page}&sort=pushed&affiliation=owner,collaborator,organization_member`);
    return (Array.isArray(data) ? data : []).map(summary);
  }

  async createRepo(opts: { name: string; description?: string; private: boolean }): Promise<RepoSummary> {
    const { data } = await this.call('POST', '/user/repos', {
      name: opts.name, private: opts.private, auto_init: true, ...(opts.description ? { description: opts.description } : {}),
    });
    return summary(data);
  }

  capabilities(scopes: string[]): CapabilityReport {
    return {
      'repo.list': { status: 'yes' },
      'repo.create': scopes.includes('repo') || scopes.includes('public_repo')
        ? { status: 'yes' }
        : { status: 'unknown', reason: 'a fine-grained token needs All repositories and Administration → Read and write to create repositories' },
    };
  }
}

function summary(r: any): RepoSummary {
  return {
    ref: { provider: 'github', host: HOST, namespace: [String(r?.owner?.login ?? '')], name: String(r?.name ?? '') },
    defaultBranch: String(r?.default_branch ?? 'main'),
    private: r?.private === true,
    canPush: r?.permissions ? r.permissions.push === true : undefined,
    description: r?.description ?? null,
  };
}
