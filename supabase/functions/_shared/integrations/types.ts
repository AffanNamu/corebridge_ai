// Shared vocabulary of the integration layer: which provider, which repository, and what can be done there
// (docs/DEVELOPER_PLATFORM_INTEGRATIONS.md, 3.1 and 3.4).

export type SourceProviderId = 'github' | 'gitlab' | 'bitbucket' | 'azure_devops' | 'gitea' | 'forgejo' | 'codeberg';
export type DeployProviderId = 'heroku' | 'render' | 'railway' | 'vercel' | 'netlify' | 'fly' | 'digitalocean' | 'coolify';
/** The user's own backend services, where ARO applies database changes, settings and security rules. */
export type ServiceProviderId = 'supabase' | 'firebase';
export type ProviderId = SourceProviderId | DeployProviderId | ServiceProviderId;

/** A repository on any code host. GitLab has nested groups and Azure DevOps has organization/project, so the
 * namespace is a list. */
export interface RepoRef {
  provider: SourceProviderId;
  host: string;
  namespace: string[];
  name: string;
  /** The provider's own id when it has one (GitLab project id, Azure DevOps repository GUID). */
  id?: string;
}

/** "github:github.com/acme/app": how a repository is stored and compared. */
export function repoKey(r: RepoRef): string {
  return `${r.provider}:${r.host.toLowerCase()}/${[...r.namespace, r.name].join('/').toLowerCase()}`;
}

/** "acme/app": how a repository is shown. */
export function repoLabel(r: RepoRef): string {
  return [...r.namespace, r.name].join('/');
}

export type Capability =
  | 'repo.list'
  | 'repo.create'
  | 'repo.read'
  | 'code.search'
  | 'branch.create'
  | 'commit.push'
  | 'change_request.open'
  | 'change_request.merge'
  /** Pushing straight to the default branch (protected branches may forbid it). */
  | 'commit.push_default'
  | 'ci.read'
  | 'ci.logs'
  | 'deploy.list'
  | 'deploy.trigger'
  | 'deploy.status'
  | 'deploy.build_logs'
  | 'deploy.rollback'
  | 'env.write'
  | 'db.read'
  | 'db.write'
  | 'settings.write'
  | 'rules.read'
  | 'rules.deploy';

export type CapabilityStatus = 'yes' | 'no' | 'unknown';

export interface CapabilityEntry {
  status: CapabilityStatus;
  /** Why it is "no" or "unknown". */
  reason?: string;
  /** What the user can do to change a "no". */
  fix?: string;
}

export type CapabilityReport = Partial<Record<Capability, CapabilityEntry>>;

/** What each capability means, in the words ARO and the app use. */
export const CAPABILITY_LABELS: Record<Capability, string> = {
  'repo.list': 'list your repositories',
  'repo.create': 'create repositories',
  'repo.read': 'read code',
  'code.search': 'search code',
  'branch.create': 'create branches',
  'commit.push': 'commit and push',
  'change_request.open': 'open pull requests',
  'change_request.merge': 'merge pull requests',
  'commit.push_default': 'push straight to the default branch',
  'ci.read': 'read CI results',
  'ci.logs': 'read CI logs',
  'deploy.list': 'list deployments',
  'deploy.trigger': 'deploy',
  'deploy.status': 'check deployment status',
  'deploy.build_logs': 'read build logs',
  'deploy.rollback': 'roll back',
  'env.write': 'set environment variables',
  'db.read': 'read the database',
  'db.write': 'change the database (with your approval)',
  'settings.write': 'change settings (with your approval)',
  'rules.read': 'read security rules',
  'rules.deploy': 'publish security rules (with your approval)',
};

/** True only for a clear yes. */
export function can(report: CapabilityReport, c: Capability): boolean {
  return report[c]?.status === 'yes';
}

/** Not ruled out (yes or unknown): a tool for it may be offered, and says so when it is unknown. */
export function mayTry(report: CapabilityReport, c: Capability): boolean {
  return (report[c]?.status ?? 'no') !== 'no';
}

/** Lines for the agent's prompt and the app: what can't be done, and what isn't known in advance. */
export function capabilityNotes(report: CapabilityReport, platform: string): string[] {
  const lines: string[] = [];
  for (const [c, e] of Object.entries(report) as [Capability, CapabilityEntry][]) {
    if (e.status === 'yes') continue;
    const what = CAPABILITY_LABELS[c] ?? c;
    lines.push(
      e.status === 'no'
        ? `You can't ${what} on ${platform} with this connection${e.reason ? `: ${e.reason}` : '.'}${e.fix ? ` (${e.fix})` : ''}`
        : `Not known in advance whether you can ${what} on ${platform}${e.reason ? `: ${e.reason}` : '.'}`,
    );
  }
  return lines;
}
