// Minimal GitHub REST client for the ARO coding agent. It uses the user's
// own token (fine-grained personal access token) for every call, so the
// agent can never reach a repository the user can't.

import { shortError } from './http.ts';
import { ProviderError } from './integrations/errors.ts';
import type { FileChanges, SearchHit, TreeEntry } from './integrations/source/provider.ts';

export type { FileChanges, SearchHit, TreeEntry };

const API = 'https://api.github.com';

/** A failed GitHub call, as a ProviderError (kind from the status) with what the user can do about it. */
export class GitHubError extends ProviderError {
  declare readonly status: number;
  constructor(message: string, status: number) {
    super(message, {
      provider: 'github',
      status,
      fix: status === 401
        ? 'Reconnect GitHub with a valid token.'
        : status === 403
        ? 'Check the token\'s repository access and permissions on GitHub.'
        : undefined,
    });
    this.name = 'GitHubError';
  }
}

export interface CheckRun {
  name: string;
  status: string;
  conclusion: string | null;
  url: string;
}

export class GitHubClient {
  constructor(
    private readonly token: string,
    readonly owner: string,
    readonly repo: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  /** The fetch used for GitHub calls (and for the tarball download it redirects to). */
  get fetcher(): typeof fetch {
    return this.fetchImpl;
  }

  get fullName(): string {
    return `${this.owner}/${this.repo}`;
  }

  private async request(
    method: string,
    path: string,
    body?: unknown,
    accept = 'application/vnd.github+json',
  ): Promise<Response> {
    const response = await this.fetchImpl(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: accept,
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'aro-ai-agent',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      let message = text;
      try {
        message = JSON.parse(text).message ?? text;
      } catch { /* not JSON */ }
      throw new GitHubError(`GitHub ${method} ${path.split('?')[0]} failed (${response.status}): ${shortError(message, 300)}`, response.status);
    }
    return response;
  }

  private async json(method: string, path: string, body?: unknown): Promise<any> {
    return await (await this.request(method, path, body)).json();
  }

  private repoPath(suffix: string): string {
    return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}${suffix}`;
  }

  /**
   * A short-lived download URL for the repository at `ref` (GitHub redirects
   * /tarball to codeload with a temporary token that expires in minutes), so
   * the sandbox can fetch the code without ever seeing the user's token.
   */
  async tarballUrl(ref: string): Promise<string> {
    const response = await this.fetchImpl(`${API}${this.repoPath(`/tarball/${encodeURIComponent(ref)}`)}`, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'aro-ai-agent',
      },
    });
    await response.body?.cancel().catch(() => {});
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location?.startsWith('https://')) return location;
    throw new GitHubError(`GitHub GET /tarball failed (${response.status})`, response.status);
  }

  /** canPush is undefined when GitHub doesn't say (tokens from GitHub Actions). */
  async getRepo(): Promise<{ defaultBranch: string; private: boolean; archived: boolean; canPush?: boolean }> {
    const data = await this.json('GET', this.repoPath(''));
    return {
      defaultBranch: data.default_branch,
      private: data.private === true,
      archived: data.archived === true,
      canPush: data.permissions ? data.permissions.push === true : undefined,
    };
  }

  /** Commit SHA a branch points at, or null if the branch does not exist. */
  async branchSha(branch: string): Promise<string | null> {
    try {
      const data = await this.json('GET', this.repoPath(`/git/ref/heads/${encodeRef(branch)}`));
      return data.object?.sha ?? null;
    } catch (err) {
      if (err instanceof GitHubError && err.status === 404) return null;
      throw err;
    }
  }

  /** True when the repository has no commits yet (GitHub answers 409 "Git Repository is empty."). */
  async isEmpty(branch: string): Promise<boolean> {
    try {
      await this.json('GET', this.repoPath(`/git/ref/heads/${encodeRef(branch)}`));
      return false;
    } catch (err) {
      if (err instanceof GitHubError && err.status === 409) return true;
      if (err instanceof GitHubError && err.status === 404) return false;
      throw err;
    }
  }

  /** Adds one file in its own commit through the contents API, the only write GitHub accepts on an empty repository. */
  async createFile(branch: string, path: string, content: string, message: string): Promise<string> {
    const bytes = new TextEncoder().encode(content);
    let binary = '';
    for (const b of bytes) binary += String.fromCharCode(b);
    const data = await this.json('PUT', this.repoPath(`/contents/${encodePath(path)}`), { message, content: btoa(binary), branch });
    return String(data.commit?.sha ?? '');
  }

  async createBranch(branch: string, fromSha: string): Promise<void> {
    await this.json('POST', this.repoPath('/git/refs'), { ref: `refs/heads/${branch}`, sha: fromSha });
  }

  async listTree(ref: string): Promise<{ entries: TreeEntry[]; truncated: boolean }> {
    const data = await this.json('GET', this.repoPath(`/git/trees/${encodeURIComponent(ref)}?recursive=1`));
    return { entries: (data.tree ?? []) as TreeEntry[], truncated: data.truncated === true };
  }

  /** Raw file text at a ref, or null when the file doesn't exist there. */
  async readFile(path: string, ref: string): Promise<string | null> {
    try {
      const response = await this.request(
        'GET',
        this.repoPath(`/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`),
        undefined,
        'application/vnd.github.raw+json',
      );
      return decodeText(await response.arrayBuffer());
    } catch (err) {
      if (err instanceof GitHubError && err.status === 404) return null;
      throw err;
    }
  }

  async searchCode(query: string, limit = 20): Promise<SearchHit[]> {
    const q = encodeURIComponent(`${query} repo:${this.fullName}`);
    const response = await this.request(
      'GET',
      `/search/code?q=${q}&per_page=${limit}`,
      undefined,
      'application/vnd.github.text-match+json',
    );
    const data = await response.json();
    return (data.items ?? []).map((item: any) => ({
      path: item.path,
      fragments: (item.text_matches ?? []).map((m: any) => String(m.fragment ?? '')).filter(Boolean),
    }));
  }

  /**
   * Creates ONE commit containing every staged change and moves `branch`
   * to it (fast-forward only — never a force push).
   */
  async commitChanges(
    branch: string,
    message: string,
    changes: FileChanges,
    modes: Record<string, string> = {},
    expectedHead?: string,
  ): Promise<{ sha: string; url: string }> {
    const headSha = await this.branchSha(branch);
    if (!headSha) throw new GitHubError(`Branch ${branch} does not exist`, 404);
    if (expectedHead && headSha !== expectedHead) throw new GitHubError(`The branch ${branch} moved while ARO was committing. Try again.`, 409);
    const head = await this.json('GET', this.repoPath(`/git/commits/${headSha}`));

    const tree = Object.entries(changes).map(([path, content]) =>
      content === null
        ? { path, mode: modes[path] ?? '100644', type: 'blob', sha: null }
        : { path, mode: modes[path] ?? '100644', type: 'blob', content }
    );
    const newTree = await this.json('POST', this.repoPath('/git/trees'), { base_tree: head.tree.sha, tree });
    const commit = await this.json('POST', this.repoPath('/git/commits'), {
      message,
      tree: newTree.sha,
      parents: [headSha],
    });
    await this.json('PATCH', this.repoPath(`/git/refs/heads/${encodeRef(branch)}`), { sha: commit.sha, force: false });
    return { sha: commit.sha, url: `https://github.com/${this.fullName}/commit/${commit.sha}` };
  }

  async createPullRequest(head: string, base: string, title: string, body: string): Promise<{ number: number; url: string }> {
    const data = await this.json('POST', this.repoPath('/pulls'), { head, base, title, body });
    return { number: data.number, url: data.html_url };
  }

  /** Merges a pull request with the repository's default method. */
  async mergePullRequest(number: number): Promise<{ sha: string | null; url: string }> {
    const data = await this.json('PUT', this.repoPath(`/pulls/${number}/merge`), {});
    return { sha: typeof data?.sha === 'string' ? data.sha : null, url: `https://github.com/${this.fullName}/pull/${number}` };
  }

  /** Recent commits on a ref, optionally only those touching `path`. */
  async listCommits(ref: string, path?: string, limit = 15): Promise<{ sha: string; date: string; author: string; message: string }[]> {
    const q = new URLSearchParams({ sha: ref, per_page: String(Math.min(Math.max(limit, 1), 30)) });
    if (path) q.set('path', path);
    const data = await this.json('GET', this.repoPath(`/commits?${q}`));
    return (data as any[]).map((c) => ({
      sha: c.sha,
      date: c.commit?.author?.date ?? '',
      author: c.commit?.author?.name ?? c.author?.login ?? '',
      message: c.commit?.message ?? '',
    }));
  }

  /** One commit: its message and the files it changed (with patches). */
  async getCommit(sha: string): Promise<{ sha: string; message: string; files: { filename: string; status: string; additions: number; deletions: number; patch?: string }[] }> {
    const data = await this.json('GET', this.repoPath(`/commits/${encodeURIComponent(sha)}`));
    return {
      sha: data.sha,
      message: data.commit?.message ?? '',
      files: (data.files ?? []).map((f: any) => ({ filename: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, patch: f.patch })),
    };
  }

  async checkRuns(sha: string): Promise<CheckRun[]> {
    const data = await this.json('GET', this.repoPath(`/commits/${sha}/check-runs?per_page=50`));
    return (data.check_runs ?? []).map((run: any) => ({
      name: run.name,
      status: run.status,
      conclusion: run.conclusion ?? null,
      url: run.html_url,
    }));
  }
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

function encodeRef(ref: string): string {
  return ref.split('/').map(encodeURIComponent).join('/');
}

const keepBom = new TextDecoder('utf-8', { ignoreBOM: true });

/** File bytes as text, keeping a UTF-8 byte-order mark (Response.text() drops it, and the commit would lose it). */
export function decodeText(bytes: ArrayBuffer | Uint8Array): string {
  return keepBom.decode(bytes);
}
