// Every code host and deploy platform ARO knows about, and whether it can be connected yet
// (docs/DEVELOPER_PLATFORM_INTEGRATIONS.md, section 5). "planned" providers are listed so the app can say what is
// coming, never offered as working.

import type { Capability, ProviderId } from './types.ts';

export interface ProviderInfo {
  id: ProviderId;
  label: string;
  kind: 'source' | 'deploy' | 'service';
  status: 'available' | 'planned';
  /** The phase of docs/DEVELOPER_PLATFORM_INTEGRATIONS.md it is planned for. */
  phase: number;
  defaultHost?: string;
  /** Self-hosted instances can be connected with their own address. */
  selfHosted?: boolean;
  auth: ('token' | 'oauth')[];
  /** How ARO names a change request there. */
  changeRequest?: 'pull request' | 'merge request';
  /** Where to make a token, and what to give it. */
  tokenHelp?: { url: string; text: string };
  /** What the platform supports at all (an account may still be limited; see capabilities). */
  supports: Capability[];
}

const SOURCE_BASICS: Capability[] = ['repo.list', 'repo.create', 'repo.read', 'branch.create', 'commit.push', 'change_request.open', 'ci.read', 'ci.logs'];
const DEPLOY_BASICS: Capability[] = ['deploy.list', 'deploy.trigger', 'deploy.status', 'deploy.build_logs'];

export const PROVIDERS: ProviderInfo[] = [
  {
    id: 'github', label: 'GitHub', kind: 'source', status: 'available', phase: 0, defaultHost: 'github.com', auth: ['token'],
    changeRequest: 'pull request',
    tokenHelp: {
      url: 'https://github.com/settings/personal-access-tokens/new',
      text: 'Make a fine-grained token for the repositories ARO may use, with Contents and Pull requests set to Read and write. ' +
        'To let ARO create repositories, choose All repositories and Administration → Read and write.',
    },
    // CI logs aren't read yet (check results are).
    supports: ['repo.list', 'repo.create', 'repo.read', 'code.search', 'branch.create', 'commit.push', 'change_request.open', 'change_request.merge', 'ci.read'],
  },
  {
    id: 'gitlab', label: 'GitLab', kind: 'source', status: 'available', phase: 1, defaultHost: 'gitlab.com', selfHosted: true, auth: ['token'],
    changeRequest: 'merge request',
    tokenHelp: {
      url: 'https://gitlab.com/-/user_settings/personal_access_tokens',
      text: 'Make a personal access token with the api scope (read_api only lets ARO read). On your own GitLab, open ' +
        'Preferences → Access tokens there instead, and enter its address. Your role on a project must be Developer or higher for ARO to push.',
    },
    supports: [...SOURCE_BASICS, 'code.search', 'change_request.merge', 'commit.push_default'],
  },
  {
    id: 'bitbucket', label: 'Bitbucket', kind: 'source', status: 'available', phase: 3, defaultHost: 'bitbucket.org', auth: ['token'],
    changeRequest: 'pull request',
    tokenHelp: {
      url: 'https://id.atlassian.com/manage-profile/security/api-tokens',
      text: 'Create an API token with scopes for Bitbucket (repositories: read and write; pull requests: read and write), then paste ' +
        'your Atlassian email and the token as email:token. A repository, project or workspace access token also works: paste it on its own.',
    },
    supports: [...SOURCE_BASICS, 'change_request.merge'],
  },
  { id: 'azure_devops', label: 'Azure DevOps Repos', kind: 'source', status: 'planned', phase: 3, defaultHost: 'dev.azure.com', auth: ['oauth', 'token'], changeRequest: 'pull request', supports: SOURCE_BASICS },
  { id: 'gitea', label: 'Gitea', kind: 'source', status: 'planned', phase: 5, selfHosted: true, auth: ['token', 'oauth'], changeRequest: 'pull request', supports: SOURCE_BASICS },
  { id: 'forgejo', label: 'Forgejo', kind: 'source', status: 'planned', phase: 5, selfHosted: true, auth: ['token', 'oauth'], changeRequest: 'pull request', supports: SOURCE_BASICS },
  { id: 'codeberg', label: 'Codeberg', kind: 'source', status: 'planned', phase: 5, defaultHost: 'codeberg.org', auth: ['token', 'oauth'], changeRequest: 'pull request', supports: SOURCE_BASICS },
  { id: 'render', label: 'Render', kind: 'deploy', status: 'planned', phase: 2, defaultHost: 'api.render.com', auth: ['token'], supports: [...DEPLOY_BASICS, 'deploy.rollback', 'env.write'] },
  { id: 'vercel', label: 'Vercel', kind: 'deploy', status: 'planned', phase: 2, defaultHost: 'api.vercel.com', auth: ['oauth', 'token'], supports: [...DEPLOY_BASICS, 'deploy.rollback', 'env.write'] },
  { id: 'railway', label: 'Railway', kind: 'deploy', status: 'planned', phase: 4, defaultHost: 'backboard.railway.com', auth: ['token'], supports: [...DEPLOY_BASICS, 'deploy.rollback', 'env.write'] },
  { id: 'heroku', label: 'Heroku', kind: 'deploy', status: 'planned', phase: 5, defaultHost: 'api.heroku.com', auth: ['oauth', 'token'], supports: [...DEPLOY_BASICS, 'deploy.rollback', 'env.write'] },
  { id: 'digitalocean', label: 'DigitalOcean App Platform', kind: 'deploy', status: 'planned', phase: 5, defaultHost: 'api.digitalocean.com', auth: ['oauth', 'token'], supports: [...DEPLOY_BASICS, 'env.write'] },
  { id: 'netlify', label: 'Netlify', kind: 'deploy', status: 'planned', phase: 5, defaultHost: 'api.netlify.com', auth: ['oauth', 'token'], supports: [...DEPLOY_BASICS, 'deploy.rollback', 'env.write'] },
  {
    id: 'supabase', label: 'Supabase', kind: 'service', status: 'available', phase: 1, defaultHost: 'api.supabase.com', auth: ['token'],
    tokenHelp: {
      url: 'https://supabase.com/dashboard/account/tokens',
      text: 'Make an access token (Account → Access tokens). It covers every project your account can open, so ARO only changes a ' +
        'database or settings after you approve the exact SQL or values. Revoke it there at any time.',
    },
    supports: ['db.read', 'db.write', 'settings.write'],
  },
  {
    id: 'firebase', label: 'Firebase', kind: 'service', status: 'available', phase: 1, defaultHost: 'firebaserules.googleapis.com', auth: ['token'],
    tokenHelp: {
      url: 'https://console.firebase.google.com/project/_/settings/serviceaccounts/adminsdk',
      text: 'Firebase console → Project settings → Service accounts → Generate new private key, then paste the whole file. For less access, ' +
        'make a service account in Google Cloud IAM with only the Firebase Rules Admin role and use its key. One key is one project.',
    },
    supports: ['rules.read', 'rules.deploy'],
  },
  { id: 'fly', label: 'Fly.io', kind: 'deploy', status: 'planned', phase: 6, defaultHost: 'api.machines.dev', auth: ['token'], supports: DEPLOY_BASICS },
  { id: 'coolify', label: 'Coolify', kind: 'deploy', status: 'planned', phase: 6, selfHosted: true, auth: ['token'], supports: DEPLOY_BASICS },
];

export function providerInfo(id: string): ProviderInfo | undefined {
  return PROVIDERS.find((p) => p.id === id);
}

/** "pull request" or "merge request", as the platform calls it. */
export function changeRequestWord(id: string): string {
  return providerInfo(id)?.changeRequest ?? 'pull request';
}
