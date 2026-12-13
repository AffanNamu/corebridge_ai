// A small in-memory GitLab (REST API v4) for tests: one project with branches, commits, merge requests, pipelines and
// the account calls aro-connect makes. Behaves like GitLab where the adapter depends on it: the token header, the
// URL-encoded project id, create vs update in the commits API, paged trees, protected branches and merge refusals.

export interface FakeJob {
  id: number;
  name: string;
  stage: string;
  status: string;
  trace?: string;
}

export interface FakeProject {
  host: string;
  /** namespace/name, e.g. "acme/web/app". */
  path: string;
  token: string;
  /** The token's scopes as /personal_access_tokens/self reports them (null: an older instance that doesn't say). */
  scopes: string[] | null;
  accessLevel: number;
  archived: boolean;
  visibility: 'private' | 'public';
  defaultBranch: string;
  commits: Map<string, { files: Record<string, string>; parent: string | null; message: string; date: string }>;
  branches: Map<string, string>;
  /** Protected branches and the access levels that may push (0 = no one). */
  protectedBranches: Record<string, number[]>;
  mergeRequests: { iid: number; source: string; target: string; title: string; state: 'opened' | 'merged' }[];
  pipelines: { id: number; sha: string; status: string; jobs: FakeJob[] }[];
  /** When set, merging answers 405 with this message (e.g. "pipeline must succeed"). */
  mergeBlocked?: string;
  /** Other projects /projects lists. */
  others: { path: string; accessLevel: number; visibility: 'private' | 'public'; description?: string }[];
  /** Every call, as "METHOD /path". */
  calls: string[];
  seq: number;
}

export function fakeProject(files: Record<string, string>, opts: Partial<Omit<FakeProject, 'commits' | 'branches'>> = {}): FakeProject {
  const p: FakeProject = {
    host: 'gitlab.com', path: 'acme/app', token: 'glpat-FAKE_token_123', scopes: ['api'], accessLevel: 30, archived: false,
    visibility: 'private', defaultBranch: 'main', commits: new Map(), branches: new Map(), protectedBranches: {}, mergeRequests: [],
    pipelines: [], others: [], calls: [], seq: 0, ...opts,
  };
  {
    const sha = nextSha(p);
    p.commits.set(sha, { files: { ...files }, parent: null, message: 'Initial commit', date: '2026-01-01T00:00:00Z' });
    p.branches.set(p.defaultBranch, sha);
  }
  return p;
}

/** A project with no commits. */
export function emptyProject(opts: Partial<FakeProject> = {}): FakeProject {
  const p = fakeProject({}, opts);
  p.commits.clear();
  p.branches.clear();
  return p;
}

export function gitlabFilesAt(p: FakeProject, branch: string): Record<string, string> {
  const sha = p.branches.get(branch);
  return sha ? { ...p.commits.get(sha)!.files } : {};
}

function nextSha(p: FakeProject): string {
  p.seq++;
  return p.seq.toString(16).padStart(8, '0').repeat(5);
}

const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', ...headers } });
const missing = (what = '404 Not Found') => json({ message: what }, 404);

function projectJson(p: FakeProject) {
  const [name, ...ns] = p.path.split('/').reverse();
  return {
    id: 4242, name, path: name, path_with_namespace: p.path, namespace: { full_path: ns.reverse().join('/') },
    default_branch: p.branches.size ? p.defaultBranch : null, visibility: p.visibility, archived: p.archived,
    empty_repo: p.branches.size === 0, web_url: `https://${p.host}/${p.path}`, description: null,
    permissions: { project_access: { access_level: p.accessLevel }, group_access: null },
  };
}

/** fetch for one fake GitLab instance; anything else goes to `other` (the model, in agent tests). */
export function fakeGitLabFetch(p: FakeProject, other: typeof fetch): typeof fetch {
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== p.host || !url.pathname.startsWith('/api/v4/')) return other(input as string, init);
    const method = (init.method ?? 'GET').toUpperCase();
    p.calls.push(`${method} ${url.pathname}`);
    const headers = new Headers(init.headers);
    if (headers.get('PRIVATE-TOKEN') !== p.token) return json({ message: '401 Unauthorized' }, 401);
    const body = init.body ? JSON.parse(String(init.body)) : {};
    const route = url.pathname.slice('/api/v4'.length);
    const q = url.searchParams;

    if (route === '/user' && method === 'GET') return json({ id: 7, username: 'acme', name: 'Acme' });
    if (route === '/personal_access_tokens/self' && method === 'GET') {
      return p.scopes ? json({ id: 1, name: 'aro', scopes: p.scopes, active: true }) : missing();
    }
    if (route === '/projects' && method === 'GET') {
      const all = [projectJson(p), ...p.others.map((o) => {
        const [name, ...ns] = o.path.split('/').reverse();
        return {
          name, path: name, path_with_namespace: o.path, namespace: { full_path: ns.reverse().join('/') }, default_branch: 'main',
          visibility: o.visibility, description: o.description ?? null, permissions: { project_access: { access_level: o.accessLevel } },
        };
      })];
      const min = Number(q.get('min_access_level') ?? 0);
      return json(all.filter((x) => (x.permissions.project_access?.access_level ?? 0) >= min));
    }
    if (route === '/projects' && method === 'POST') {
      if (p.scopes && !p.scopes.includes('api')) return json({ message: '403 Forbidden' }, 403);
      p.others.push({ path: `acme/${body.path}`, accessLevel: 50, visibility: body.visibility, description: body.description });
      return json({
        name: body.name, path: body.path, path_with_namespace: `acme/${body.path}`, namespace: { full_path: 'acme' }, default_branch: 'main',
        visibility: body.visibility, description: body.description ?? null, permissions: { project_access: { access_level: 50 } },
      }, 201);
    }

    const m = route.match(/^\/projects\/([^/]+)(\/.*)?$/);
    if (!m || decodeURIComponent(m[1]) !== p.path) return missing('404 Project Not Found');
    const rest = m[2] ?? '';
    const write = method !== 'GET' && method !== 'HEAD';
    if (write && ((p.scopes && !p.scopes.includes('api')) || p.accessLevel < 30 || p.archived)) return json({ message: '403 Forbidden' }, 403);
    const ref = (name: string | null) => (name ? p.branches.get(name) ?? (p.commits.has(name) ? name : undefined) : undefined);
    const filesOf = (sha: string | undefined) => (sha ? p.commits.get(sha)?.files : undefined);

    if (rest === '' && method === 'GET') return json(projectJson(p));

    let r = rest.match(/^\/protected_branches\/([^/]+)$/);
    if (r && method === 'GET') {
      const levels = p.protectedBranches[decodeURIComponent(r[1])];
      return levels ? json({ name: decodeURIComponent(r[1]), push_access_levels: levels.map((l) => ({ access_level: l })) }) : missing();
    }

    r = rest.match(/^\/repository\/branches\/([^/]+)$/);
    if (r && method === 'GET') {
      const sha = p.branches.get(decodeURIComponent(r[1]));
      return sha ? json({ name: decodeURIComponent(r[1]), commit: { id: sha } }) : missing('404 Branch Not Found');
    }
    if (rest === '/repository/branches' && method === 'POST') {
      const from = ref(body.ref);
      if (!from) return json({ message: 'Invalid reference name' }, 400);
      if (p.branches.has(body.branch)) return json({ message: 'Branch already exists' }, 400);
      if (!pushAllowed(p, body.branch)) return json({ message: '403 Forbidden' }, 403);
      p.branches.set(body.branch, from);
      return json({ name: body.branch, commit: { id: from } }, 201);
    }

    r = rest.match(/^\/repository\/files\/([^/]+)\/raw$/);
    if (r && method === 'GET') {
      const content = filesOf(ref(q.get('ref')))?.[decodeURIComponent(r[1])];
      return content === undefined ? missing('404 File Not Found') : new Response(content, { headers: { 'content-type': 'text/plain' } });
    }
    r = rest.match(/^\/repository\/files\/([^/]+)$/);
    if (r && method === 'HEAD') {
      return filesOf(ref(q.get('ref')))?.[decodeURIComponent(r[1])] === undefined ? new Response(null, { status: 404 }) : new Response(null, { status: 200 });
    }
    if (r && method === 'POST') {
      const path = decodeURIComponent(r[1]);
      const head = p.branches.get(body.branch);
      const files = head ? { ...p.commits.get(head)!.files } : {};
      if (path in files) return json({ message: 'A file with this name already exists' }, 400);
      files[path] = body.content;
      const sha = nextSha(p);
      p.commits.set(sha, { files, parent: head ?? null, message: body.commit_message, date: new Date(Date.UTC(2026, 0, 1, 0, p.seq)).toISOString() });
      p.branches.set(body.branch, sha);
      return json({ file_path: path, branch: body.branch }, 201);
    }

    if (rest === '/repository/tree' && method === 'GET') {
      const files = filesOf(ref(q.get('ref')));
      if (!files) return missing('404 Tree Not Found');
      const all = Object.keys(files).sort().map((path, i) => ({ id: `blob${i}`, name: path.split('/').pop(), type: 'blob', path, mode: '100644' }));
      const per = Number(q.get('per_page') ?? 20);
      const page = Number(q.get('page') ?? 1);
      const slice = all.slice((page - 1) * per, page * per);
      return json(slice, 200, page * per < all.length ? { 'x-next-page': String(page + 1) } : {});
    }

    if (rest === '/search' && method === 'GET') {
      const files = filesOf(ref(q.get('ref') ?? p.defaultBranch)) ?? {};
      const term = q.get('search') ?? '';
      return json(Object.entries(files).filter(([, c]) => c.includes(term)).map(([path, c]) => ({ path, filename: path, data: c.slice(0, 200) })));
    }

    if (rest === '/repository/archive.tar.gz' && method === 'GET') {
      const files = filesOf(ref(q.get('sha')));
      if (!files) return missing();
      const bytes = new TextEncoder().encode(JSON.stringify(files));
      return new Response(bytes, { headers: { 'content-type': 'application/gzip', 'content-length': String(bytes.length) } });
    }

    if (rest === '/repository/commits' && method === 'POST') {
      const head = p.branches.get(body.branch);
      if (!head) return json({ message: 'You can only create or edit files when you are on a branch' }, 400);
      if (!pushAllowed(p, body.branch)) return json({ message: 'You are not allowed to push into this branch' }, 403);
      const files = { ...p.commits.get(head)!.files };
      for (const a of body.actions as { action: string; file_path: string; content?: string }[]) {
        const exists = a.file_path in files;
        if (a.action === 'create' && exists) return json({ message: `A file with this name already exists` }, 400);
        if ((a.action === 'update' || a.action === 'delete') && !exists) return json({ message: `A file with this name doesn't exist` }, 400);
        if (a.action === 'delete') delete files[a.file_path];
        else files[a.file_path] = a.content ?? '';
      }
      const sha = nextSha(p);
      p.commits.set(sha, { files, parent: head, message: body.commit_message, date: new Date(Date.UTC(2026, 0, 1, 0, p.seq)).toISOString() });
      p.branches.set(body.branch, sha);
      return json({ id: sha, web_url: `https://${p.host}/${p.path}/-/commit/${sha}` }, 201);
    }
    if (rest === '/repository/commits' && method === 'GET') {
      const out = [];
      for (let sha = ref(q.get('ref_name')); sha && out.length < Number(q.get('per_page') ?? 20); sha = p.commits.get(sha)!.parent ?? undefined) {
        const c = p.commits.get(sha)!;
        const path = q.get('path');
        if (path && c.files[path] === (c.parent ? p.commits.get(c.parent)!.files[path] : undefined)) continue;
        out.push({ id: sha, message: c.message, title: c.message.split('\n')[0], author_name: 'Acme', authored_date: c.date });
      }
      return json(out);
    }
    r = rest.match(/^\/repository\/commits\/([^/]+)(\/diff)?$/);
    if (r && method === 'GET') {
      const c = p.commits.get(decodeURIComponent(r[1]));
      if (!c) return missing('404 Commit Not Found');
      if (!r[2]) return json({ id: r[1], message: c.message });
      const before = c.parent ? p.commits.get(c.parent)!.files : {};
      const paths = [...new Set([...Object.keys(before), ...Object.keys(c.files)])].filter((f) => before[f] !== c.files[f]).sort();
      return json(paths.map((f) => ({
        old_path: f, new_path: f, new_file: !(f in before), deleted_file: !(f in c.files), renamed_file: false,
        diff: [...(f in before ? before[f].split('\n').filter(Boolean).map((l) => `-${l}`) : []), ...(f in c.files ? c.files[f].split('\n').filter(Boolean).map((l) => `+${l}`) : [])].join('\n'),
      })));
    }

    if (rest === '/merge_requests' && method === 'POST') {
      if (!p.branches.has(body.source_branch)) return json({ message: ['Source branch does not exist'] }, 400);
      const iid = p.mergeRequests.length + 1;
      p.mergeRequests.push({ iid, source: body.source_branch, target: body.target_branch, title: body.title, state: 'opened' });
      return json({ iid, web_url: `https://${p.host}/${p.path}/-/merge_requests/${iid}`, state: 'opened' }, 201);
    }
    r = rest.match(/^\/merge_requests\/(\d+)\/merge$/);
    if (r && method === 'PUT') {
      const mr = p.mergeRequests.find((x) => x.iid === Number(r![1]));
      if (!mr) return missing('404 Merge Request Not Found');
      if (p.mergeBlocked) return json({ message: p.mergeBlocked }, 405);
      if (mr.state !== 'opened') return json({ message: 'Method Not Allowed' }, 405);
      const src = p.commits.get(p.branches.get(mr.source)!)!;
      const sha = nextSha(p);
      p.commits.set(sha, { files: { ...src.files }, parent: p.branches.get(mr.target) ?? null, message: `Merge branch '${mr.source}' into '${mr.target}'`, date: '2026-02-01T00:00:00Z' });
      p.branches.set(mr.target, sha);
      mr.state = 'merged';
      return json({ iid: mr.iid, state: 'merged', merge_commit_sha: sha, web_url: `https://${p.host}/${p.path}/-/merge_requests/${mr.iid}` });
    }

    if (rest === '/pipelines' && method === 'GET') {
      return json(p.pipelines.filter((x) => x.sha === q.get('sha')).sort((a, b) => b.id - a.id)
        .map((x) => ({ id: x.id, sha: x.sha, status: x.status, web_url: `https://${p.host}/${p.path}/-/pipelines/${x.id}` })));
    }
    r = rest.match(/^\/pipelines\/(\d+)\/jobs$/);
    if (r && method === 'GET') {
      const pipe = p.pipelines.find((x) => x.id === Number(r![1]));
      return pipe ? json(pipe.jobs.map((j) => ({ ...j, web_url: `https://${p.host}/${p.path}/-/jobs/${j.id}` }))) : missing();
    }
    r = rest.match(/^\/jobs\/(\d+)\/trace$/);
    if (r && method === 'GET') {
      const job = p.pipelines.flatMap((x) => x.jobs).find((j) => j.id === Number(r![1]));
      return job ? new Response(job.trace ?? '', { headers: { 'content-type': 'text/plain' } }) : missing();
    }

    return json({ message: `fake GitLab has no ${method} ${rest}` }, 404);
  }) as typeof fetch;
}

function pushAllowed(p: FakeProject, branch: string): boolean {
  const levels = p.protectedBranches[branch];
  if (!levels) return p.accessLevel >= 30;
  const allowed = levels.filter((l) => l > 0);
  return allowed.length > 0 && p.accessLevel >= Math.min(...allowed);
}
