// Background work's guard on any code host: every write goes through the policy (only ARO's own aro/… branches, the
// first file of an empty repository, change requests from ARO's branches), and nothing is written once the build is
// stopped. Refusals are logged. This works the same for every provider; the GitHub URL guard
// (aro-jobs/github_guard.ts) stays as a second check underneath for GitHub.

import { ProviderError } from './errors.ts';
import { backgroundWriteProblem, type BackgroundWrite } from './policy.ts';
import type { CommitOptions, FileChanges, SourceProvider } from './source/provider.ts';

export interface SourceGuardOptions {
  /** The job's state now (checked at most every few seconds). */
  state: () => Promise<string | null>;
  audit: (action: 'source.blocked' | 'source.stopped', target: string, why: string) => Promise<unknown>;
  now?: () => number;
}

const STOPPED = new Set(['cancelled', 'failed', 'completed']);

export function guardSource(inner: SourceProvider, opts: SourceGuardOptions): SourceProvider {
  const now = opts.now ?? Date.now;
  let checkedAt = -Infinity;
  let last: string | null = null;

  const check = async (w: BackgroundWrite, target: string) => {
    const problem = backgroundWriteProblem(w);
    if (problem) {
      await opts.audit('source.blocked', target, problem);
      throw new ProviderError(`ARO blocked this action: ${problem}.`, { provider: inner.provider, kind: 'forbidden', status: 403 });
    }
    if (now() - checkedAt > 5_000) {
      last = await opts.state();
      checkedAt = now();
    }
    if (last && STOPPED.has(last)) {
      await opts.audit('source.stopped', target, `the build is ${last}`);
      throw new ProviderError('This build was stopped, so ARO did not change anything.', { provider: inner.provider, kind: 'conflict', status: 409 });
    }
  };

  // Reads pass straight through; the four writes are checked first.
  return Object.assign(Object.create(inner) as SourceProvider, {
    async createBranch(branch: string, fromSha: string) {
      await check({ op: 'create_branch', branch }, `${inner.fullName}@${branch}`);
      return inner.createBranch(branch, fromSha);
    },
    async commit(branch: string, message: string, changes: FileChanges, modes?: Record<string, string>, opts?: CommitOptions) {
      await check({ op: 'commit', branch }, `${inner.fullName}@${branch}`);
      return inner.commit(branch, message, changes, modes, opts);
    },
    async initialize(branch: string, path: string, content: string, message: string) {
      await check({ op: 'initialize', empty: await inner.isEmpty(branch) }, `${inner.fullName}@${branch}`);
      return inner.initialize(branch, path, content, message);
    },
    async mergeChangeRequest(number: number) {
      await check({ op: 'merge' }, `${inner.fullName}#${number}`);
      throw new ProviderError('Not merged.', { provider: inner.provider, kind: 'forbidden', status: 403 });
    },
    async openChangeRequest(head: string, base: string, title: string, body: string) {
      await check({ op: 'open_change_request', head }, `${inner.fullName}: ${head} → ${base}`);
      return inner.openChangeRequest(head, base, title, body);
    },
  });
}
