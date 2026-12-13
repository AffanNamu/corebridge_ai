// An in-memory GitHub repository that answers the GitHub API calls ARO Code makes (_shared/github.ts):
// reading files, the file tree and the tarball, searching, history, commits, branches and pull requests.
// Used by the tests and by the model test bench (aro-jobs/bench_engine.ts), so an agent run can be
// measured without a real repository: nothing private is read and nothing is pushed anywhere.
// Everything is plain JSON, so a repository can be saved between job steps and picked up again.

export interface FakeRepo {
  owner: string;
  name: string;
  branches: Record<string, string>; // branch -> commit sha
  commits: Record<string, { tree: Record<string, string>; parents: string[]; message: string }>;
  pulls: { head: string; base: string; title: string; body: string }[];
  canPush: boolean;
  /** An archived repository can be read but not pushed to. */
  archived?: boolean;
  /** Classic token scopes GitHub reports in x-oauth-scopes (empty: a fine-grained token). */
  scopes?: string[];
  /** Issues and their comments (the @aro workflow, and the app's issue list). */
  issues?: { number: number; title: string; body: string; comments: string[] }[];
  /** Counter for new commit and tree ids. */
  seq: number;
  /** Trees staged by POST /git/trees, waiting for their commit. */
  staged: Record<string, Record<string, string>>;
}

export function fakeRepo(files: Record<string, string>, owner = 'acme', name = 'app'): FakeRepo {
  return {
    owner,
    name,
    branches: { main: 'c0' },
    commits: { c0: { tree: files, parents: [], message: 'init' } },
    pulls: [],
    canPush: true,
    seq: 0,
    staged: {},
  };
}

/** A new repository with no commits yet: GitHub answers 409 "Git Repository is empty." until a first file is added. */
export function emptyRepo(owner = 'acme', name = 'app'): FakeRepo {
  return { owner, name, branches: {}, commits: {}, pulls: [], canPush: true, seq: 0, staged: {} };
}

/** The files on a branch (or at a commit). */
export function filesAt(repo: FakeRepo, ref: string): Record<string, string> {
  return repo.commits[repo.branches[ref] ?? ref]?.tree ?? {};
}

/** A gzipped ustar archive of `files` under GitHub's "<owner>-<repo>-<sha>/" folder. */
export async function tarGz(files: Record<string, string>, top = 'acme-app-abc1234'): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const header = (name: string, size: number) => {
    const h = new Uint8Array(512);
    const put = (str: string, at: number) => h.set(enc.encode(str), at);
    put(name, 0);
    put('0000644\0', 100);
    put('0000000\0', 108);
    put('0000000\0', 116);
    put(size.toString(8).padStart(11, '0') + '\0', 124);
    put('00000000000\0', 136);
    put('        ', 148);
    h[156] = 48; // '0' regular file
    put('ustar\0', 257);
    put('00', 263);
    const sum = h.reduce((a, b) => a + b, 0);
    put(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    return h;
  };
  for (const [path, content] of Object.entries(files)) {
    const data = enc.encode(content);
    parts.push(header(`${top}/${path}`, data.length), data, new Uint8Array((512 - (data.length % 512)) % 512));
  }
  parts.push(new Uint8Array(1024));
  const tar = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of parts) {
    tar.set(x, at);
    at += x.length;
  }
  const gz = new Response(new Blob([tar]).stream().pipeThrough(new CompressionStream('gzip')));
  return new Uint8Array(await gz.arrayBuffer());
}

/** Counts of requests served, for tests that check how often something is downloaded. */
export const served = { tarballs: 0 };

const CODELOAD = 'codeload.example';

/**
 * A fetch that answers api.github.com for `repo` and sends every other request to `passThrough`
 * (the model in tests, the real network in the bench).
 */
export function fakeGitHubFetch(repo: FakeRepo, passThrough: typeof fetch): typeof fetch {
  const prefix = `/repos/${repo.owner}/${repo.name}`;
  const commitOf = (ref: string) => repo.commits[repo.branches[ref] ?? ref];
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();

    if (url.hostname === CODELOAD) {
      const ref = decodeURIComponent(url.pathname.split('/tar.gz/')[1] ?? '');
      served.tarballs++;
      const commit = commitOf(ref);
      if (!commit) return new Response('Not Found', { status: 404 });
      return new Response(new Blob([await tarGz(commit.tree, `${repo.owner}-${repo.name}-abc1234`) as BlobPart]));
    }
    if (url.hostname !== 'api.github.com') return passThrough(input as string, init);

    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    const notFound = () => Response.json({ message: 'Not Found' }, { status: 404 });

    if (url.pathname === '/search/code') {
      // Plain substring search over the default branch, shaped like GitHub's text-match results.
      const q = (url.searchParams.get('q') ?? '').replace(/\s*repo:\S+/g, '').trim().replace(/^"|"$/g, '');
      const items = Object.entries(filesAt(repo, 'main'))
        .filter(([, text]) => q && text.includes(q))
        .slice(0, Number(url.searchParams.get('per_page') ?? 20))
        .map(([path, text]) => {
          const at = text.indexOf(q);
          return { path, text_matches: [{ fragment: text.slice(Math.max(0, at - 80), at + q.length + 80) }] };
        });
      return Response.json({ total_count: items.length, items });
    }
    // The signed-in account: who it is, its repositories, and a new repository.
    const scopesHeader = { 'x-oauth-scopes': (repo.scopes ?? []).join(', ') };
    if (url.pathname === '/user' && method === 'GET') return Response.json({ login: repo.owner, id: 4242 }, { headers: scopesHeader });
    const summary = (name: string, isPrivate: boolean) => ({
      name, full_name: `${repo.owner}/${name}`, owner: { login: repo.owner }, private: isPrivate, default_branch: 'main',
      html_url: `https://github.com/${repo.owner}/${name}`, archived: false, permissions: { push: true },
    });
    if (url.pathname === '/user/repos' && method === 'GET') return Response.json([{ ...summary(repo.name, true), archived: repo.archived === true, permissions: { push: repo.canPush } }]);
    if (url.pathname === '/user/repos' && method === 'POST') {
      if (body?.name === repo.name) return Response.json({ message: 'Repository creation failed: name already exists on this account' }, { status: 422 });
      return Response.json(summary(String(body?.name), body?.private === true), { status: 201 });
    }
    if (!url.pathname.startsWith(prefix)) return notFound();
    const path = url.pathname.slice(prefix.length);

    if (path === '' && method === 'GET') {
      return Response.json({ default_branch: 'main', private: true, archived: repo.archived === true, permissions: { push: repo.canPush } });
    }
    if (path === '/branches' && method === 'GET') return Response.json(Object.entries(repo.branches).map(([name, sha]) => ({ name, commit: { sha } })));
    const issues = (repo.issues ??= []);
    if (path === '/issues' && method === 'GET') return Response.json(issues.map((i) => ({ number: i.number, title: i.title, body: i.body, comments: i.comments.length })));
    if (path === '/issues' && method === 'POST') {
      const issue = { number: issues.length + 1, title: String(body?.title ?? ''), body: String(body?.body ?? ''), comments: [] as string[] };
      issues.push(issue);
      return Response.json({ number: issue.number, html_url: `https://github.com/${repo.owner}/${repo.name}/issues/${issue.number}` }, { status: 201 });
    }
    let im = path.match(/^\/issues\/(\d+)\/comments$/);
    if (im) {
      const issue = issues.find((i) => i.number === Number(im![1]));
      if (!issue) return notFound();
      if (method === 'POST') {
        issue.comments.push(String(body?.body ?? ''));
        return Response.json({ id: issue.comments.length }, { status: 201 });
      }
      return Response.json(issue.comments.map((c, i) => ({ id: i + 1, body: c, user: { login: repo.owner } })));
    }
    im = null;
    const empty = Object.keys(repo.branches).length === 0;
    if (empty && /^\/git\//.test(path)) return Response.json({ message: 'Git Repository is empty.' }, { status: 409 });
    let m = path.match(/^\/git\/ref\/heads\/(.+)$/);
    if (m) {
      const sha = repo.branches[decodeURIComponent(m[1])];
      return sha ? Response.json({ object: { sha } }) : notFound();
    }
    if (path === '/git/refs' && method === 'POST') {
      repo.branches[String(body.ref).replace('refs/heads/', '')] = body.sha;
      return Response.json({}, { status: 201 });
    }
    m = path.match(/^\/git\/trees\/(.+)$/);
    if (m && method === 'GET') {
      const commit = commitOf(decodeURIComponent(m[1]));
      if (!commit) return notFound();
      return Response.json({
        tree: Object.keys(commit.tree).map((p) => ({ path: p, mode: p.endsWith('.sh') ? '100755' : '100644', type: 'blob', sha: 'x' })),
        truncated: false,
      });
    }
    if (path === '/commits' && method === 'GET') {
      // Walk first parents from the branch head; with ?path=, only commits that changed it.
      const filter = url.searchParams.get('path');
      const out: unknown[] = [];
      let sha: string | undefined = repo.branches[url.searchParams.get('sha') ?? 'main'];
      while (sha) {
        const c: FakeRepo['commits'][string] = repo.commits[sha];
        const parent = c.parents[0] ? repo.commits[c.parents[0]] : undefined;
        if (!filter || c.tree[filter] !== parent?.tree[filter]) {
          out.push({ sha: sha.padEnd(40, '0'), commit: { message: c.message, author: { name: 'Dev', date: '2026-11-20T10:00:00Z' } } });
        }
        sha = c.parents[0];
      }
      return Response.json(out.slice(0, Number(url.searchParams.get('per_page') ?? 30)));
    }
    m = path.match(/^\/commits\/([0-9a-z]+)\/check-runs$/);
    if (m && method === 'GET') return Response.json({ total_count: 0, check_runs: [] });
    m = path.match(/^\/commits\/([0-9a-z]+)$/);
    if (m && method === 'GET') {
      const id = m[1];
      const sha = Object.keys(repo.commits).find((k) => k.padEnd(40, '0').startsWith(id) || id.startsWith(k));
      if (!sha) return notFound();
      const c = repo.commits[sha];
      const before = c.parents[0] ? repo.commits[c.parents[0]].tree : {};
      const files = [...new Set([...Object.keys(before), ...Object.keys(c.tree)])]
        .filter((f) => before[f] !== c.tree[f])
        .map((f) => ({
          filename: f,
          status: !(f in before) ? 'added' : !(f in c.tree) ? 'removed' : 'modified',
          additions: 1,
          deletions: f in before ? 1 : 0,
          patch: `-${before[f] ?? ''}\n+${c.tree[f] ?? ''}`,
        }));
      return Response.json({ sha: sha.padEnd(40, '0'), commit: { message: c.message }, files });
    }
    m = path.match(/^\/tarball\/(.+)$/);
    if (m && method === 'GET') {
      // GitHub redirects to codeload with a short-lived token (the user's PAT is never in the URL).
      return new Response(null, { status: 302, headers: { location: `https://${CODELOAD}/${repo.owner}/${repo.name}/tar.gz/${m[1]}?token=SHORTLIVED` } });
    }
    m = path.match(/^\/contents\/(.+)$/);
    if (m && method === 'PUT') {
      // Creating a file through the contents API is the one write GitHub accepts on an empty repository.
      const branch = String(body.branch ?? 'main');
      const head = repo.branches[branch];
      const bytes = Uint8Array.from(atob(String(body.content)), (ch) => ch.charCodeAt(0));
      const sha = `c${++repo.seq}`;
      repo.commits[sha] = {
        tree: { ...(head ? repo.commits[head].tree : {}), [decodeURIComponent(m[1])]: new TextDecoder().decode(bytes) },
        parents: head ? [head] : [],
        message: String(body.message),
      };
      repo.branches[branch] = sha;
      return Response.json({ commit: { sha } }, { status: 201 });
    }
    if (m) {
      const content = filesAt(repo, url.searchParams.get('ref') ?? 'main')[decodeURIComponent(m[1])];
      return content === undefined ? notFound() : new Response(content);
    }
    m = path.match(/^\/git\/commits\/(.+)$/);
    if (m && method === 'GET') return Response.json({ tree: { sha: `tree-of-${m[1]}` } });
    if (path === '/git/trees' && method === 'POST') {
      const baseCommit = String(body.base_tree).replace('tree-of-', '');
      const next = { ...(repo.commits[baseCommit]?.tree ?? {}) };
      for (const entry of body.tree) {
        if (entry.sha === null) delete next[entry.path];
        else next[entry.path] = entry.content;
      }
      const sha = `t${++repo.seq}`;
      repo.staged[sha] = next;
      return Response.json({ sha });
    }
    if (path === '/git/commits' && method === 'POST') {
      const tree = repo.staged[body.tree];
      if (!tree) return Response.json({ message: 'Tree not found' }, { status: 422 });
      delete repo.staged[body.tree];
      const sha = `c${++repo.seq}`;
      repo.commits[sha] = { tree, parents: body.parents, message: body.message };
      return Response.json({ sha });
    }
    m = path.match(/^\/git\/refs\/heads\/(.+)$/);
    if (m && method === 'PATCH') {
      // ARO never force-pushes: a force update is refused, like a protected branch would.
      if (body.force !== false) return Response.json({ message: 'Force updates are not allowed' }, { status: 422 });
      repo.branches[decodeURIComponent(m[1])] = body.sha;
      return Response.json({});
    }
    if (path === '/pulls' && method === 'POST') {
      repo.pulls.push(body);
      const number = 6 + repo.pulls.length;
      return Response.json({ number, html_url: `https://github.com/${repo.owner}/${repo.name}/pull/${number}` });
    }
    return Response.json({ message: `unhandled ${method} ${path}` }, { status: 500 });
  }) as typeof fetch;
}
