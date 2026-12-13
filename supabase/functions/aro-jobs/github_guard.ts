// The GitHub guard for background builds: every request ARO makes to GitHub while nobody is watching goes through
// here (docs/RELIABILITY_AND_SECURITY.md).
//
// - Reads are allowed. Writes are allowed only to the build's own repository and only of the kinds a build needs:
//   blobs, trees and commits, creating or moving ARO's own aro/… branches, opening a pull request, and the one-file
//   first commit of an empty repository. Anything else (pushing to the main branch, deleting, merging, settings,
//   collaborators, webhooks, Actions secrets, other repositories) is refused and recorded in the audit log.
// - Before every write the build checks that it hasn't been stopped, so a cancelled build pushes nothing more.

export interface GuardOptions {
  owner: string;
  name: string;
  /** The job's state now (checked at most every few seconds). */
  state: () => Promise<string | null>;
  /** Records a refused write or a write made after a stop. */
  audit: (action: 'github.blocked' | 'github.stopped', target: string, why: string) => Promise<unknown>;
  now?: () => number;
}

const READ = new Set(['GET', 'HEAD']);
const ARO_BRANCH = /^aro\/[A-Za-z0-9._\/-]{1,200}$/;

/** Why a GitHub write is refused, or null when it is allowed. */
export function writeProblem(method: string, url: URL, body: string | undefined, owner: string, name: string): string | null {
  const prefix = `/repos/${owner}/${name}/`.toLowerCase();
  const path = decodeURIComponent(url.pathname);
  if (!path.toLowerCase().startsWith(prefix)) return 'writes go only to the repository of this build';
  const rest = path.slice(prefix.length);
  if (method === 'POST' && /^git\/(blobs|trees|commits)$/.test(rest)) return null;
  if (method === 'POST' && rest === 'git/refs') {
    let ref = '';
    try {
      ref = String(JSON.parse(body ?? '{}').ref ?? '');
    } catch { /* not JSON */ }
    return ARO_BRANCH.test(ref.replace(/^refs\/heads\//, '')) ? null : 'a background build only creates its own aro/… branches';
  }
  if (method === 'PATCH' && rest.startsWith('git/refs/heads/')) {
    let force = false;
    try {
      force = JSON.parse(body ?? '{}').force === true;
    } catch { /* not JSON */ }
    if (force) return 'a background build never force-pushes';
    return ARO_BRANCH.test(rest.slice('git/refs/heads/'.length)) ? null : 'a background build never pushes to the main branch or other branches';
  }
  if (method === 'POST' && rest === 'pulls') return null;
  if (method === 'PUT' && rest === 'contents/README.md') return null; // the first commit of an empty repository
  return `${method} ${rest.split('/').slice(0, 2).join('/')} is not something a background build may do`;
}

/** Wraps fetch with the guard. Requests to other hosts (the model, the sandbox) pass through. */
export function guardedFetch(inner: typeof fetch, opts: GuardOptions): typeof fetch {
  const now = opts.now ?? Date.now;
  let checkedAt = -Infinity;
  let lastState: string | null = null;
  const refuse = (status: number, message: string) => Response.json({ message }, { status });
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    if (url.hostname !== 'api.github.com' || READ.has(method)) return inner(input as string, init);
    const body = typeof init?.body === 'string' ? init.body : undefined;
    const problem = writeProblem(method, url, body, opts.owner, opts.name);
    if (problem) {
      await opts.audit('github.blocked', `${method} ${url.pathname}`, problem);
      return refuse(403, `ARO blocked this GitHub action: ${problem}.`);
    }
    if (now() - checkedAt > 5_000) {
      lastState = await opts.state();
      checkedAt = now();
    }
    if (lastState === 'cancelled' || lastState === 'failed' || lastState === 'completed') {
      await opts.audit('github.stopped', `${method} ${url.pathname}`, `the build is ${lastState}`);
      return refuse(409, 'This build was stopped, so ARO did not change anything on GitHub.');
    }
    return inner(input as string, init);
  }) as typeof fetch;
}
