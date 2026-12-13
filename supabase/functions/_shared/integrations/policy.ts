// What ARO may do on its own, what needs the user's approval, and what it never does, for every code host and
// deploy platform (docs/DEVELOPER_PLATFORM_INTEGRATIONS.md, 3.7). The rules sit on typed operations rather than on a
// platform's URLs, so a new provider gets the same rules without new patterns.

import { changeRequestWord } from './registry.ts';

export interface Confirmation {
  summary: string;
  details: string[];
}

export type Decision = { decision: 'allow' } | { decision: 'confirm'; ask: Confirmation } | { decision: 'refuse'; reason: string };

/** Changes to these always need the user's approval: CI, secrets, infrastructure, database migrations, deploy configs. */
export const SENSITIVE_PATH = new RegExp(
  '(^|/)(' + [
    // CI on every host
    String.raw`\.github/workflows/`, String.raw`\.gitlab-ci`, String.raw`\.circleci/`, 'Jenkinsfile', String.raw`azure-pipelines[^/]*\.ya?ml$`,
    String.raw`\.azure-pipelines/`, String.raw`bitbucket-pipelines\.yml$`, String.raw`\.gitea/workflows/`, String.raw`\.forgejo/workflows/`,
    String.raw`\.woodpecker`,
    // secrets and keys
    String.raw`\.env`, String.raw`secrets?[./]`, 'credentials', 'id_rsa', String.raw`.*\.pem$`, String.raw`.*\.keystore$`, String.raw`.*\.jks$`,
    // infrastructure and deploy configs
    'Dockerfile', 'docker-compose', String.raw`terraform/`, String.raw`.*\.tf$`, String.raw`k8s/`, String.raw`helm/`,
    String.raw`render\.ya?ml$`, String.raw`vercel\.json$`, String.raw`railway\.(json|toml)$`, String.raw`netlify\.toml$`, String.raw`fly\.toml$`,
    'Procfile$', String.raw`app\.json$`, String.raw`\.do/`, String.raw`nixpacks\.toml$`,
    // database migrations
    String.raw`supabase/migrations/`, String.raw`migrations/`,
  ].join('|') + ')',
  'i',
);

/** Never changed from an @aro comment on a code host (no one approves live): CI files and secrets. */
export const CI_BLOCKED_PATH =
  /(^|\/)(\.github\/workflows\/|\.gitlab-ci|azure-pipelines[^/]*\.ya?ml$|bitbucket-pipelines\.yml$|\.gitea\/workflows\/|\.forgejo\/workflows\/|\.env|secrets?[./]|credentials|id_rsa|.*\.pem$|.*\.keystore$|.*\.jks$)/i;

export const MANY_FILES = 20;

/** ARO's own branches: background work only ever writes here. */
export const ARO_BRANCH = /^aro\/[A-Za-z0-9._\/-]{1,200}$/;

/** A commit and push: approval for pushing straight to the base branch, deletes, sensitive files or many files. */
export function reviewCommit(opts: {
  pushMode: 'branch' | 'direct';
  baseBranch: string;
  message: string;
  changes: Record<string, string | null>;
}): Confirmation | null {
  const paths = Object.keys(opts.changes);
  const deleted = paths.filter((p) => opts.changes[p] === null);
  const sensitive = paths.filter((p) => SENSITIVE_PATH.test(p));
  const reasons: string[] = [];
  if (opts.pushMode === 'direct') reasons.push(`pushes straight to "${opts.baseBranch}" (no pull request to review first)`);
  if (deleted.length) reasons.push(`deletes ${deleted.length} file(s): ${deleted.slice(0, 10).join(', ')}`);
  if (sensitive.length) reasons.push(`changes sensitive files: ${sensitive.slice(0, 10).join(', ')}`);
  if (paths.length > MANY_FILES) reasons.push(`changes ${paths.length} files`);
  if (!reasons.length) return null;
  return {
    summary: `Commit and push "${opts.message.split('\n')[0].slice(0, 120)}" (${paths.length} file(s))`,
    details: reasons,
  };
}

/** Opening a pull/merge request always asks: it notifies other people. */
export function reviewChangeRequest(opts: { provider: string; head: string; base: string; title: string }): Confirmation {
  return {
    summary: `Open a ${changeRequestWord(opts.provider)} "${opts.title.slice(0, 120)}" from ${opts.head} into ${opts.base}`,
    details: ['Collaborators on the repository may be notified.'],
  };
}

/**
 * Merging ARO's own pull/merge request: only in a live session, only when the user asked, always with their approval
 * (docs/DEVELOPER_PLATFORM_INTEGRATIONS.md, decisions). Checks that failed or are still running block it (tools.ts).
 */
export function reviewMerge(opts: { provider: string; number: number; head: string; base: string }): Confirmation {
  const word = changeRequestWord(opts.provider);
  return {
    summary: `Merge ${word} #${opts.number} (${opts.head}) into ${opts.base}`,
    details: [
      `This changes "${opts.base}", the branch people use. It can be undone with a revert, not removed.`,
      'ARO checked that no checks failed or are still running.',
    ],
  };
}

/** A write by background work (nobody watching): only ARO's own branches, never a force push, never after a stop. */
export type BackgroundWrite =
  | { op: 'create_branch'; branch: string }
  | { op: 'commit'; branch: string }
  | { op: 'initialize'; empty: boolean }
  | { op: 'open_change_request'; head: string }
  | { op: 'merge' };

export function backgroundWriteProblem(w: BackgroundWrite): string | null {
  switch (w.op) {
    case 'create_branch':
    case 'commit':
      return ARO_BRANCH.test(w.branch) ? null : `a background build only writes to its own aro/… branches, not "${w.branch}"`;
    case 'initialize':
      return w.empty ? null : 'a background build only adds a first file to an empty repository';
    case 'open_change_request':
      return ARO_BRANCH.test(w.head) ? null : 'a background build only proposes its own aro/… branches';
    case 'merge':
      return 'a background build never merges; you merge after you review it';
  }
}

/** Deploy-side operations (Phase 2 on), and anything ARO never does. */
export type DeployOperation =
  | { op: 'deploy'; environment: 'preview' | 'production'; target: string; previewsAllowed?: boolean }
  | { op: 'rollback'; target: string; to: string }
  | { op: 'cancel_deployment'; target: string }
  | { op: 'create_target'; name: string; price?: string }
  | { op: 'set_env'; target: string; name: string }
  | { op: 'never'; what: 'delete_repository' | 'delete_branch' | 'delete_service' | 'change_settings' | 'change_members' | 'change_webhooks' };

export function decideDeploy(o: DeployOperation): Decision {
  switch (o.op) {
    case 'deploy':
      if (o.environment === 'preview' && o.previewsAllowed) return { decision: 'allow' };
      return {
        decision: 'confirm',
        ask: {
          summary: `Deploy to ${o.environment === 'production' ? 'production' : 'a preview'} on ${o.target}`,
          details: o.environment === 'production' ? ['This changes what your users see.'] : ['A preview has its own address and doesn\'t change production.'],
        },
      };
    case 'rollback':
      return { decision: 'confirm', ask: { summary: `Roll ${o.target} back to ${o.to}`, details: ['Production goes back to that version.'] } };
    case 'cancel_deployment':
      return { decision: 'confirm', ask: { summary: `Cancel the running deployment of ${o.target}`, details: [] } };
    case 'create_target':
      return { decision: 'confirm', ask: { summary: `Create ${o.name}`, details: o.price ? [`Cost: ${o.price}`] : ['The platform may charge for it.'] } };
    case 'set_env':
      return { decision: 'confirm', ask: { summary: `Set ${o.name} on ${o.target}`, details: ['ARO uses only the value you give it.'] } };
    case 'never':
      return { decision: 'refuse', reason: `ARO doesn't ${o.what.replace(/_/g, ' ')}. Do it yourself on the platform if you need to.` };
  }
}
