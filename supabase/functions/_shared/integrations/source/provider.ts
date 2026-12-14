// What ARO needs from a code host (docs/DEVELOPER_PLATFORM_INTEGRATIONS.md, 3.2). Every host (GitHub now; GitLab,
// Bitbucket, Azure DevOps, Gitea/Forgejo/Codeberg later) implements these, and the agent only talks to them.
//
// A SourceProvider is bound to one repository and one credential, like a session. A SourceAccount is the
// account-level part (who am I, list and create repositories).
//
// Rules every implementation keeps:
// - commit() makes ONE commit from all staged changes and moves the branch forward only (never a force push);
//   if the branch moved, it fails with kind 'conflict'.
// - Failures are ProviderError with the right kind (errors.ts), never raw HTTP errors.
// - Nothing deletes repositories or branches, or changes settings: those aren't in the interface. Merging is only
//   ARO's own change request, after the user approved it (never in background work; policy.ts).

import type { CapabilityReport, RepoRef } from '../types.ts';

export interface TreeEntry {
  path: string;
  mode: string;
  type: 'blob' | 'tree' | 'commit';
  sha: string;
  size?: number;
}

/** A staged change: new file content, or null to delete the file. */
export type FileChanges = Record<string, string | null>;

export interface SearchHit {
  path: string;
  fragments: string[];
}

export interface RepoInfo {
  defaultBranch: string;
  private: boolean;
  archived: boolean;
  /** undefined when the host doesn't say (e.g. tokens from a CI runner). */
  canPush?: boolean;
}

export interface CommitOptions {
  expectedHead?: string;
}

export interface CommitRef {
  sha: string;
  url: string;
}

export interface CommitSummary {
  sha: string;
  date: string;
  author: string;
  message: string;
}

export interface CommitDetail {
  sha: string;
  message: string;
  files: { filename: string; status: string; additions: number; deletions: number; patch?: string }[];
}

export interface ChangeRequestRef {
  number: number;
  url: string;
}

/** One CI result for a commit: a check run, pipeline, build or commit status. */
export interface CiRun {
  /** The job's id on the host, for ciLog (where the host has logs). */
  id?: string;
  name: string;
  /** queued, in_progress, completed */
  status: string;
  /** success, failure, cancelled, skipped, neutral… or null while running */
  conclusion: string | null;
  url: string;
}

export interface SourceProvider {
  readonly provider: RepoRef['provider'];
  readonly repo: RepoRef;
  /** "acme/app" */
  readonly fullName: string;
  /** Web address of the repository. */
  readonly webUrl: string;
  /** The fetch used for this host (and for downloads it redirects to). */
  readonly fetcher: typeof fetch;

  getRepo(): Promise<RepoInfo>;
  /** What this connection can do on this repository (after getRepo; see types.ts). */
  capabilities(info?: RepoInfo): Promise<CapabilityReport>;

  /** Commit id a branch points at, or null when the branch doesn't exist. */
  branchHead(branch: string): Promise<string | null>;
  /** True when the repository has no commits yet. */
  isEmpty(defaultBranch: string): Promise<boolean>;
  /** The first commit of an empty repository: one file on the default branch. */
  initialize(branch: string, path: string, content: string, message: string): Promise<string>;
  createBranch(branch: string, fromSha: string): Promise<void>;

  listTree(ref: string): Promise<{ entries: TreeEntry[]; truncated: boolean }>;
  /** File text at a ref, or null when it doesn't exist there. */
  readFile(path: string, ref: string): Promise<string | null>;
  /** Optional: not every host offers code search. */
  searchCode?(query: string, limit?: number): Promise<SearchHit[]>;
  /** A short-lived link to a .tar.gz of the repository at ref, usable without the credential (for the sandbox). */
  snapshotUrl(ref: string): Promise<string>;

  /**
   * With `expectedHead`, the commit is made only on top of that commit: if the branch moved since, it fails with kind
   * 'conflict' (GitHub and Bitbucket refuse atomically; GitLab checks just before committing).
   */
  commit(branch: string, message: string, changes: FileChanges, modes?: Record<string, string>, opts?: CommitOptions): Promise<CommitRef>;
  history(ref: string, path?: string, limit?: number): Promise<CommitSummary[]>;
  getCommit(sha: string): Promise<CommitDetail>;

  /** A pull request (merge request on GitLab). */
  openChangeRequest(head: string, base: string, title: string, body: string): Promise<ChangeRequestRef>;
  ciRuns(sha: string): Promise<CiRun[]>;
  /** The end of a CI job's log (hosts that offer logs). */
  ciLog?(id: string): Promise<string>;
  /** Merges an open change request. Callers check approval and CI first (tools.ts). */
  mergeChangeRequest?(number: number): Promise<{ sha: string | null; url: string }>;
  /** Frees anything made for this session (a stored snapshot). */
  dispose?(): Promise<void>;
}

export interface RepoSummary {
  ref: RepoRef;
  defaultBranch: string;
  private: boolean;
  canPush?: boolean;
  description?: string | null;
}

export interface SourceAccount {
  readonly provider: RepoRef['provider'];
  readonly host: string;
  /** Who the credential belongs to, and its scopes when the host says (empty when it doesn't). */
  viewer(): Promise<{ login: string; id: string; scopes: string[] }>;
  listRepos(opts?: { page?: number }): Promise<RepoSummary[]>;
  createRepo(opts: { name: string; description?: string; private: boolean }): Promise<RepoSummary>;
  /** What this connection can do at account level (list, create). */
  capabilities(scopes: string[]): CapabilityReport;
}
