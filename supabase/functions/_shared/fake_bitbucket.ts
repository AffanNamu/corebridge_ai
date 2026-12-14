// A small in-memory Bitbucket Cloud (REST API 2.0) for tests: one repository with branches, commits, pull requests and
// commit statuses, plus the account calls aro-connect makes. Behaves like Bitbucket where the adapter depends on it:
// Basic (email:API token) or Bearer auth, /src by commit id, the multipart /src commit with `parents` and `files`,
// paged directory listings with max_depth, and the Location header of a new commit.

export interface FakeBbRepo {
  workspace: string;
  slug: string;
  /** The credential as the user pastes it: "email:token" or an access token. */
  credential: string;
  /** What /user/permissions/repositories answers (null: an access token, which can't ask). */
  permission: 'read' | 'write' | 'admin' | null;
  isPrivate: boolean;
  mainbranch: string;
  commits: Map<string, { files: Record<string, string>; parent: string | null; message: string; date: string }>;
  branches: Map<string, string>;
  pullRequests: { id: number; source: string; dest: string; title: string; state: 'OPEN' | 'MERGED' }[];
  statuses: { sha: string; key: string; name: string; state: string; url: string }[];
  /** Other repositories /repositories lists. */
  others: { full_name: string; is_private: boolean }[];
  /** Every call, as "METHOD /path". */
  calls: string[];
  seq: number;
}

function nextSha(r: FakeBbRepo): string {
  r.seq++;
  return r.seq.toString(16).padStart(40, 'b');
}

export function fakeBbRepo(files: Record<string, string>, opts: Partial<FakeBbRepo> = {}): FakeBbRepo {
  const r: FakeBbRepo = {
    workspace: 'acme', slug: 'app', credential: 'ada@example.com:ATATT3xFAKEtoken0123456789', permission: 'write', isPrivate: true,
    mainbranch: 'main', commits: new Map(), branches: new Map(), pullRequests: [], statuses: [], others: [], calls: [], seq: 0, ...opts,
  };
  if (Object.keys(files).length || !opts.commits) {
    const sha = nextSha(r);
    r.commits.set(sha, { files: { ...files }, parent: null, message: 'Initial commit', date: '2026-01-01T00:00:00Z' });
    r.branches.set(r.mainbranch, sha);
  }
  return r;
}

export function emptyBbRepo(opts: Partial<FakeBbRepo> = {}): FakeBbRepo {
  const r = fakeBbRepo({}, opts);
  r.commits.clear();
  r.branches.clear();
  return r;
}

export function bbFilesAt(r: FakeBbRepo, branch: string): Record<string, string> {
  const sha = r.branches.get(branch);
  return sha ? { ...r.commits.get(sha)!.files } : {};
}

const expectedAuth = (credential: string) => {
  const at = credential.indexOf(':');
  return at > 0 && credential.slice(0, at).includes('@')
    ? `Basic ${btoa(String.fromCharCode(...new TextEncoder().encode(credential)))}`
    : `Bearer ${credential}`;
};

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
const err = (status: number, message: string) => json({ type: 'error', error: { message } }, status);

/** A fetch that answers like api.bitbucket.org for this repository (other URLs go to `fallback`). */
export function fakeBitbucketFetch(r: FakeBbRepo, fallback: typeof fetch): typeof fetch {
  return (async (input: any, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (url.host !== 'api.bitbucket.org' && url.host !== 'bitbucket.org') return fallback(input, init);
    r.calls.push(`${req.method} ${url.pathname}`);
    if (req.headers.get('authorization') !== expectedAuth(r.credential)) return err(401, 'Unauthorized');
    if (url.host === 'bitbucket.org') {
      const m = /^\/([^/]+)\/([^/]+)\/get\/([0-9a-f]{40})\.tar\.gz$/.exec(url.pathname);
      if (!m || m[1] !== r.workspace || m[2] !== r.slug || !r.commits.has(m[3])) return err(404, 'Not found');
      return new Response(new Uint8Array([0x1f, 0x8b, 8, 0, 1, 2, 3]), { headers: { 'content-type': 'application/x-gzip' } });
    }
    const path = url.pathname.replace(/^\/2\.0/, '');
    const full = `${r.workspace}/${r.slug}`;
    const repoBase = `/repositories/${r.workspace}/${r.slug}`;
    const summary = { full_name: full, slug: r.slug, workspace: { slug: r.workspace }, is_private: r.isPrivate, mainbranch: { name: r.mainbranch }, description: '' };

    if (req.method === 'GET' && path === '/user') {
      if (r.permission === null) return err(403, 'Access tokens cannot read the user');
      return json({ username: 'ada', account_id: '5b10ac8d82e05b22cc7d4ef5', display_name: 'Ada' });
    }
    if (req.method === 'GET' && path === '/user/permissions/repositories') {
      if (r.permission === null) return err(403, 'Access tokens cannot read permissions');
      const q = url.searchParams.get('q') ?? '';
      return json({ values: q.includes(`"${full}"`) ? [{ permission: r.permission, repository: { full_name: full } }] : [] });
    }
    if (req.method === 'GET' && path === '/repositories') {
      return json({ values: [summary, ...r.others.map((o) => ({ ...o, slug: o.full_name.split('/')[1], workspace: { slug: o.full_name.split('/')[0] }, mainbranch: { name: 'main' } }))] });
    }
    const create = /^\/repositories\/([^/]+)\/([^/]+)$/.exec(path);
    if (req.method === 'POST' && create) {
      const body = await req.json();
      return json({ full_name: `${create[1]}/${create[2]}`, slug: create[2], workspace: { slug: create[1] }, is_private: body.is_private, mainbranch: null }, 200);
    }
    if (!path.startsWith(repoBase)) return err(404, 'Repository not found');
    const rest = path.slice(repoBase.length);

    if (req.method === 'GET' && rest === '') return json(summary);
    if (req.method === 'GET' && rest === '/refs/branches') return json({ values: [...r.branches].slice(0, 1).map(([name, hash]) => ({ name, target: { hash } })) });
    let m = /^\/refs\/branches\/(.+)$/.exec(rest);
    if (req.method === 'GET' && m) {
      const name = decodeURIComponent(m[1]);
      const hash = r.branches.get(name);
      return hash ? json({ name, target: { hash } }) : err(404, 'Branch not found');
    }
    if (req.method === 'POST' && rest === '/refs/branches') {
      if (r.permission === 'read') return err(403, 'No write access');
      const body = await req.json();
      if (!r.commits.has(body?.target?.hash)) return err(400, 'Unknown commit');
      r.branches.set(body.name, body.target.hash);
      return json({ name: body.name, target: { hash: body.target.hash } }, 201);
    }
    if (req.method === 'POST' && rest === '/src') {
      if (r.permission === 'read') return err(403, 'No write access');
      const form = await req.formData();
      const branch = String(form.get('branch') ?? r.mainbranch);
      const head = r.branches.get(branch) ?? null;
      const parents = form.getAll('parents').map(String);
      if (parents.length && head && !parents.includes(head)) return err(409, 'The branch has moved');
      const files = head ? { ...r.commits.get(head)!.files } : {};
      for (const f of form.getAll('files').map(String)) delete files[f.replace(/^\//, '')];
      for (const [k, v] of form.entries()) {
        if (['message', 'branch', 'parents', 'files', 'author'].includes(k)) continue;
        files[k.replace(/^\//, '')] = typeof v === 'string' ? v : await v.text();
      }
      const sha = nextSha(r);
      r.commits.set(sha, { files, parent: head, message: String(form.get('message') ?? ''), date: `2026-02-0${Math.min(r.seq, 9)}T00:00:00Z` });
      r.branches.set(branch, sha);
      return new Response(null, { status: 201, headers: { location: `https://api.bitbucket.org/2.0${repoBase}/commit/${sha}` } });
    }
    m = /^\/src\/([0-9a-f]{40})\/(.*)$/.exec(rest);
    if (req.method === 'GET' && m) {
      const c = r.commits.get(m[1]);
      if (!c) return err(404, 'No such commit');
      const p = decodeURIComponent(m[2]).replace(/\/$/, '');
      if (p && c.files[p] !== undefined) return new Response(c.files[p], { headers: { 'content-type': 'text/plain' } });
      const under = Object.keys(c.files).filter((f) => !p || f.startsWith(`${p}/`)).sort();
      if (p && !under.length) return err(404, 'No such file');
      // Paged, two entries a page, to exercise `next`.
      const page = Number(url.searchParams.get('page') ?? 1);
      const dirs = [...new Set(under.flatMap((f) => f.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'))))];
      const all = [...dirs.map((d) => ({ type: 'commit_directory', path: d })), ...under.map((f) => ({ type: 'commit_file', path: f, size: c.files[f].length, attributes: [] }))];
      const values = all.slice((page - 1) * 2, page * 2);
      const next = page * 2 < all.length ? `https://api.bitbucket.org/2.0${repoBase}/src/${m[1]}/${m[2]}?pagelen=100&max_depth=30&page=${page + 1}` : undefined;
      return json({ pagelen: 2, values, ...(next ? { next } : {}) });
    }
    m = /^\/commits\/([0-9a-f]{40})$/.exec(rest);
    if (req.method === 'GET' && m) {
      const out = [];
      for (let sha: string | null = m[1]; sha && out.length < 30; sha = r.commits.get(sha)?.parent ?? null) {
        const c = r.commits.get(sha)!;
        out.push({ hash: sha, date: c.date, message: c.message, author: { raw: 'Ada <ada@example.com>' } });
      }
      return json({ values: out });
    }
    m = /^\/commit\/([0-9a-f]{40})$/.exec(rest);
    if (req.method === 'GET' && m) {
      const c = r.commits.get(m[1]);
      return c ? json({ hash: m[1], message: c.message }) : err(404, 'No such commit');
    }
    m = /^\/diffstat\/([0-9a-f]{40})$/.exec(rest);
    if (req.method === 'GET' && m) {
      const c = r.commits.get(m[1]);
      if (!c) return err(404, 'No such commit');
      const before = c.parent ? r.commits.get(c.parent)!.files : {};
      const names = [...new Set([...Object.keys(before), ...Object.keys(c.files)])].filter((f) => before[f] !== c.files[f]);
      return json({
        values: names.map((f) => ({
          status: before[f] === undefined ? 'added' : c.files[f] === undefined ? 'removed' : 'modified',
          lines_added: c.files[f]?.split('\n').length ?? 0, lines_removed: before[f]?.split('\n').length ?? 0,
          ...(c.files[f] !== undefined ? { new: { path: f } } : {}), ...(before[f] !== undefined ? { old: { path: f } } : {}),
        })),
      });
    }
    m = /^\/commit\/([0-9a-f]{40})\/statuses$/.exec(rest);
    if (req.method === 'GET' && m) return json({ values: r.statuses.filter((s) => s.sha === m![1]) });
    if (req.method === 'POST' && rest === '/pullrequests') {
      if (r.permission === 'read') return err(403, 'No write access');
      const body = await req.json();
      const id = r.pullRequests.length + 1;
      r.pullRequests.push({ id, source: body.source.branch.name, dest: body.destination.branch.name, title: body.title, state: 'OPEN' });
      return json({ id, links: { html: { href: `https://bitbucket.org/${full}/pull-requests/${id}` } } }, 201);
    }
    m = /^\/pullrequests\/(\d+)\/merge$/.exec(rest);
    if (req.method === 'POST' && m) {
      const pr = r.pullRequests.find((p) => p.id === Number(m![1]));
      if (!pr || pr.state !== 'OPEN') return err(400, 'Not open');
      const src = r.branches.get(pr.source)!;
      const sha = nextSha(r);
      r.commits.set(sha, { files: { ...r.commits.get(src)!.files }, parent: r.branches.get(pr.dest) ?? null, message: `Merged ${pr.source}`, date: '2026-03-01T00:00:00Z' });
      r.branches.set(pr.dest, sha);
      pr.state = 'MERGED';
      return json({ id: pr.id, state: 'MERGED', merge_commit: { hash: sha }, links: { html: { href: `https://bitbucket.org/${full}/pull-requests/${pr.id}` } } });
    }
    return err(404, `No route ${req.method} ${rest}`);
  }) as typeof fetch;
}
