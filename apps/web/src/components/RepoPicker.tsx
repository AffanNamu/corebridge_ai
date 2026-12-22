'use client';

import { confirm } from '@/lib/pidgin';
import { Check, ChevronDown, FolderGit2, FolderX, Globe, Lock, PlusCircle, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth';
import {
  type Connection, connectedRepos, connectBitbucket, connectGitHub, connectGitLab, connectionLabel, createRepoOn, disconnectGitHub, getGitHub, githubAppInfo, githubStart, type PlatformInfo, platformOf,
  platforms, type Repo, repoName, sameRepo, sourceConnections,
} from '@/lib/code';

/** The repository a code chat works in, at the top of the chat like the model picker. Choosing another one (or none)
 *  calls onChange; while ARO works it is disabled. */
const hostName = { github: 'GitHub', gitlab: 'GitLab', bitbucket: 'Bitbucket' } as const;

export function RepoPicker({ repo, onChange, disabled, open: openProp, onOpenChange }: {
  repo: Repo | null; onChange: (repo: Repo | null) => void; disabled?: boolean;
  /** Controlled from outside (a Connect card in the chat opens it). */
  open?: boolean; onOpenChange?: (open: boolean) => void;
}) {
  const [openState, setOpenState] = useState(false);
  const open = openProp ?? openState;
  const setOpen = (o: boolean) => { setOpenState(o); onOpenChange?.(o); };
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
        className="inline-flex max-w-full items-center gap-2 rounded-full border border-border bg-surface px-3 py-1.5 text-sm font-semibold text-text-primary hover:bg-raised disabled:opacity-60"
      >
        {repo ? <FolderGit2 size={16} aria-hidden className="shrink-0 text-accent-text" /> : <FolderX size={16} aria-hidden className="shrink-0 text-text-muted" />}
        <span className="truncate">{repo ? repoName(repo) : 'No repository'}</span>
        <ChevronDown size={16} aria-hidden className="shrink-0 text-text-muted" />
      </button>
      {open && <RepoDialog current={repo} onClose={() => setOpen(false)} onPick={(r) => { setOpen(false); onChange(r); }} />}
    </>
  );
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function RepoDialog({ current, onClose, onPick }: { current: Repo | null; onClose: () => void; onPick: (r: Repo | null) => void }) {
  const { user } = useAuth();
  /** undefined while loading. GitHub first, then GitLab and Bitbucket accounts. */
  const [connections, setConnections] = useState<Connection[] | undefined>(undefined);
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  /** Which connect form is open: GitHub's, GitLab's or Bitbucket's. */
  const [adding, setAdding] = useState<'github' | 'gitlab' | 'bitbucket' | null>(null);
  const [token, setToken] = useState('');
  const [host, setHost] = useState('');
  /** Platforms ARO can't connect to yet, so nobody expects them to work today. */
  const [planned, setPlanned] = useState<PlatformInfo[]>([]);
  useEffect(() => { platforms().then((p) => setPlanned(p.filter((x) => x.status === 'planned'))).catch(() => {}); }, []);
  /** One-tap Connect GitHub (ARO's GitHub App) is set up on the server; url: GitHub's page to choose its repositories. */
  const [app, setApp] = useState<{ ready: boolean; url: string | null }>({ ready: false, url: null });
  useEffect(() => { githubAppInfo().then(setApp).catch(() => {}); }, []);
  /** The paste-a-token form instead of one-tap. */
  const [useToken, setUseToken] = useState(false);
  /** The user went to GitHub in another tab: look again when they come back to this one. */
  const [awaitingGitHub, setAwaitingGitHub] = useState(false);
  const [busy, setBusy] = useState(false);
  /** The connection a new repository is created on (null: the form is closed). */
  const [creatingOn, setCreatingOn] = useState<Connection | null>(null);
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newPrivate, setNewPrivate] = useState(true);

  const load = async () => {
    if (!user) return;
    setError(null);
    const problems: string[] = [];
    let list: Connection[] = [];
    try {
      const github = await getGitHub(user.uid);
      const others = (await sourceConnections()).filter((c) => c.provider !== 'github');
      list = [...(github ? [github] : []), ...others];
    } catch (e) {
      problems.push(errorText(e));
    }
    const found: Repo[] = [];
    for (const c of list) {
      if (c.status === 'needs_reauth') {
        problems.push(c.auth === 'oauth'
          ? `${connectionLabel(c)} needs you to allow ARO again: tap + GitHub.`
          : `${connectionLabel(c)} refused the saved key. Disconnect it and connect again.`);
        continue;
      }
      try {
        found.push(...await connectedRepos(c));
      } catch (e) {
        problems.push(`${connectionLabel(c)}: ${errorText(e)}`);
      }
    }
    setConnections(list);
    setRepos(found);
    setAdding(list.length ? null : 'github');
    if (problems.length) setError(problems.join(' '));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [user]);

  // Back from GitHub: the connection is saved by ARO's server, so load again.
  useEffect(() => {
    if (!awaitingGitHub) return;
    const again = () => { if (document.visibilityState === 'visible') { setAwaitingGitHub(false); setRepos(null); load(); } };
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', again);
    return () => { window.removeEventListener('focus', again); document.removeEventListener('visibilitychange', again); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaitingGitHub]);

  /** Opens GitHub in a new tab (opened first, so the browser doesn't block it), then points it at ARO's sign-in. */
  const connectOneTap = async () => {
    setBusy(true);
    setError(null);
    const tab = window.open('', '_blank');
    try {
      const url = await githubStart();
      if (tab) { tab.opener = null; tab.location.href = url; } else window.location.assign(url);
      setAwaitingGitHub(true);
    } catch (e) {
      tab?.close();
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const chooseRepositories = () => {
    if (!app.url) return;
    window.open(app.url, '_blank', 'noopener,noreferrer');
    setAwaitingGitHub(true);
  };

  const connect = async () => {
    if (!user || !token.trim() || !adding) return;
    setBusy(true);
    setError(null);
    try {
      if (adding === 'github') await connectGitHub(token);
      else if (adding === 'bitbucket') await connectBitbucket(token);
      else await connectGitLab(token, host);
      setToken('');
      setHost('');
      setRepos(null);
      await load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async (c: Connection) => {
    if (!confirm(`Disconnect ${connectionLabel(c)}? ARO deletes the saved key and can no longer read or push to your repositories there; builds on its servers lose access too.`)) return;
    await disconnectGitHub(c.id);
    setRepos(null);
    await load();
  };

  const create = async () => {
    if (!user || !creatingOn) return;
    setBusy(true);
    setError(null);
    try {
      onPick(await createRepoOn(creatingOn, { name: newName, description: newDescription, private: newPrivate }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const list = connections ?? [];
  const manyHosts = list.length > 1;
  /** A working GitHub connection (one that needs allowing again still shows + GitHub). */
  const hasGitHub = list.some((c) => c.provider === 'github' && !(c.auth === 'oauth' && c.status === 'needs_reauth'));
  const oneTap = adding === 'github' && app.ready && !useToken;
  const q = query.toLowerCase();
  const shown = (repos ?? []).filter((r) => !q || repoName(r).toLowerCase().includes(q));
  const row = (selected: boolean) => `flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-surface ${selected ? 'bg-surface' : ''}`;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[rgb(var(--aro-scrim))] sm:items-center" onClick={onClose}>
      <div className="flex max-h-[85vh] w-full max-w-lg flex-col rounded-t-3xl border border-border bg-raised p-4 sm:rounded-3xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Choose a repository">
        <div className="mb-2 flex items-center gap-2">
          <h2 className="flex-1 text-lg font-semibold">Work in</h2>
          <button aria-label="Close" className="rounded-lg p-1 text-text-muted hover:text-text-primary" onClick={onClose}><X size={18} aria-hidden /></button>
        </div>
        {list.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-text-muted">
            {list.map((c) => (
              <span key={c.id} className="flex gap-3">
                <button className="hover:text-text-primary" onClick={() => disconnect(c)}>{connectionLabel(c)} @{c.login} · Disconnect</button>
                {c.auth === 'oauth' && app.url && c.status !== 'needs_reauth' && (
                  <button className="text-accent-text" onClick={chooseRepositories}>Choose repositories</button>
                )}
              </span>
            ))}
            {!hasGitHub && <button className="text-accent-text" onClick={() => setAdding('github')}>+ GitHub</button>}
            <button className="text-accent-text" onClick={() => setAdding('gitlab')}>+ GitLab</button>
            <button className="text-accent-text" onClick={() => setAdding('bitbucket')}>+ Bitbucket</button>
          </div>
        )}
        <button className={row(current === null)} onClick={() => onPick(null)}>
          <FolderX size={18} aria-hidden className="text-text-muted" />
          <span className="flex-1"><span className="block font-semibold">No repository</span><span className="block text-xs text-text-muted">Build with ARO and your tools, without a code host</span></span>
          {current === null && <Check size={18} aria-hidden className="text-accent-text" />}
        </button>
        <div className="my-2 border-t border-border" />
        {connections === undefined && <p className="p-3 text-sm text-text-muted">Loading…</p>}

        {adding && (
          <div className="space-y-3 overflow-y-auto p-2 text-sm">
            <div className="flex gap-2" role="tablist" aria-label="Code host">
              {(['github', 'gitlab', 'bitbucket'] as const).filter((p) => p !== 'github' || !hasGitHub).map((p) => (
                <button key={p} role="tab" aria-selected={adding === p} className={`rounded-full px-3 py-1 ${adding === p ? 'bg-surface font-semibold' : 'text-text-muted'}`} onClick={() => setAdding(p)}>
                  {hostName[p]}
                </button>
              ))}
            </div>
            {oneTap ? (
              <>
                <p className="text-text-secondary">Connect GitHub to let ARO read, fix and push code in your repositories.</p>
                <button className="btn-primary w-full py-3 text-base" disabled={busy} onClick={connectOneTap}>{busy ? 'Opening GitHub…' : 'Connect GitHub'}</button>
                <p className="text-text-secondary">
                  GitHub opens in a new tab. Choose the repositories ARO may work on (or all of them) and tap Install &amp; Authorize, then come back
                  here: nothing to copy or paste, and no workflow file to add.
                </p>
                <p className="text-xs text-text-muted">
                  ARO gets a key that only works on the repositories you chose and renews itself; it stays encrypted on ARO&apos;s server. Remove ARO
                  at any time here or on GitHub (Settings → Applications).
                </p>
                <button className="text-xs text-accent-text underline" onClick={() => setUseToken(true)}>Use a token instead</button>
              </>
            ) : adding === 'github' ? (
              <>
                <p className="text-text-secondary">Connect GitHub to let ARO read, fix and push code in your repositories.</p>
                <ol className="list-decimal space-y-1 pl-5 text-text-secondary">
                  <li>On GitHub, <a className="text-accent-text underline" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">create a fine-grained token</a>.</li>
                  <li>Repository access: the repositories ARO may work on.</li>
                  <li>Permissions: Contents and Pull requests, Read and write.</li>
                  <li>To let ARO create new repositories for you: All repositories, and Administration, Read and write.</li>
                </ol>
                <input className="input w-full" type="password" placeholder="Paste your token (github_pat_…)" value={token} onChange={(e) => setToken(e.target.value)} />
              </>
            ) : adding === 'bitbucket' ? (
              <>
                <p className="text-text-secondary">Connect Bitbucket Cloud. ARO works on its own branch and opens a pull request.</p>
                <ol className="list-decimal space-y-1 pl-5 text-text-secondary">
                  <li>At Atlassian: <a className="text-accent-text underline" href="https://id.atlassian.com/manage-profile/security/api-tokens" target="_blank" rel="noreferrer">API tokens</a> → Create API token with scopes → Bitbucket.</li>
                  <li>Allow reading and writing repositories and pull requests, and reading your account (read-only scopes only let ARO read).</li>
                  <li>Paste it as your Atlassian email, a colon, then the token. A workspace, project or repository access token works too: paste just the token.</li>
                </ol>
                <input className="input w-full" type="password" placeholder="you@example.com:ATATT…" aria-label="Bitbucket token" value={token} onChange={(e) => setToken(e.target.value)} />
              </>
            ) : (
              <>
                <p className="text-text-secondary">Connect GitLab (gitlab.com or your company&apos;s own GitLab). ARO works on its own branch and opens a merge request.</p>
                <ol className="list-decimal space-y-1 pl-5 text-text-secondary">
                  <li>In GitLab: avatar → Preferences → <a className="text-accent-text underline" href="https://gitlab.com/-/user_settings/personal_access_tokens" target="_blank" rel="noreferrer">Access tokens</a> → Add new token.</li>
                  <li>Tick the <b>api</b> scope (read_api only lets ARO read) and set an expiry date.</li>
                  <li>Your own GitLab: make the token there and enter its address below. It must be reachable from the internet.</li>
                </ol>
                <input className="input w-full" placeholder="Address (leave empty for gitlab.com), e.g. gitlab.example.com" aria-label="GitLab address" value={host} onChange={(e) => setHost(e.target.value)} />
                <input className="input w-full" type="password" placeholder="Paste your token (glpat-…)" value={token} onChange={(e) => setToken(e.target.value)} />
              </>
            )}
            <div className="flex gap-2">
              {list.length > 0 && <button className="btn-ghost flex-1" disabled={busy} onClick={() => { setAdding(null); setToken(''); }}>Cancel</button>}
              {!oneTap && <button className="btn-primary flex-1" disabled={busy || !token.trim()} onClick={connect}>{busy ? 'Connecting…' : `Connect ${hostName[adding]}`}</button>}
            </div>
            {!oneTap && <p className="text-xs text-text-muted">ARO checks the token, then keeps it encrypted on its server: it never comes back to this browser. Disconnect here, or revoke the token, at any time.</p>}
            {planned.length > 0 && (
              <p className="text-xs text-text-muted">
                Coming next (ARO can&apos;t connect to these yet): {planned.filter((p) => p.kind === 'source').map((p) => p.label).join(', ')}
                {planned.some((p) => p.kind === 'deploy') ? `; deploy: ${planned.filter((p) => p.kind === 'deploy').map((p) => p.label).join(', ')}` : ''}.
              </p>
            )}
          </div>
        )}

        {!adding && list.length > 0 && !creatingOn && list.filter((c) => c.status !== 'needs_reauth').map((c) => (
          <button key={`new-${c.id}`} className={row(false)} onClick={() => { setCreatingOn(c); setError(null); }}>
            <PlusCircle size={18} aria-hidden className="text-accent-text" />
            <span className="flex-1">
              <span className="block font-semibold">{manyHosts ? `New repository on ${connectionLabel(c)}` : 'New repository'}</span>
              <span className="block text-xs text-text-muted">ARO creates it on your {connectionLabel(c)} and builds your idea from scratch</span>
            </span>
          </button>
        ))}
        {!adding && creatingOn && (
          <form className="space-y-2 rounded-xl border border-border p-3 text-sm" onSubmit={(e) => { e.preventDefault(); create(); }}>
            <p className="font-semibold">New repository on {connectionLabel(creatingOn)}</p>
            <input className="input w-full" autoFocus placeholder="Name, e.g. my-new-app" aria-label="Repository name" value={newName} onChange={(e) => setNewName(e.target.value)} />
            <input className="input w-full" placeholder="Short description (optional)" aria-label="Description" value={newDescription} onChange={(e) => setNewDescription(e.target.value)} />
            <label className="flex items-center gap-2 text-text-secondary">
              <input type="checkbox" checked={newPrivate} onChange={(e) => setNewPrivate(e.target.checked)} />
              Private {newPrivate ? '(only you and people you invite can see it)' : '(anyone on the internet can see it)'}
            </label>
            <p className="text-xs text-text-muted">Next, describe what you want built. ARO writes README.md and PLAN.md first, then builds it step by step.</p>
            <div className="flex gap-2">
              <button type="button" className="btn-ghost flex-1" disabled={busy} onClick={() => setCreatingOn(null)}>Cancel</button>
              <button type="submit" className="btn-primary flex-1" disabled={busy || !newName.trim()}>{busy ? 'Creating…' : 'Create'}</button>
            </div>
          </form>
        )}
        {!adding && list.length > 0 && (
          <>
            <label className="relative mb-2 mt-2 block">
              <Search size={16} aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
              <input className="input w-full pl-9" placeholder="Search repositories" value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {repos === null && <p className="p-3 text-sm text-text-muted">Loading your repositories…</p>}
              {repos && shown.length === 0 && !error && <p className="p-3 text-sm text-text-muted">{repos.length ? `No repositories match "${query}".` : 'No repositories found. Check which repositories your token can reach.'}</p>}
              {shown.map((r) => {
                const selected = current !== null && sameRepo(current, r);
                return (
                  <button key={`${r.provider ?? 'github'}:${r.host ?? ''}:${repoName(r)}`} className={row(selected)} onClick={() => onPick(r)}>
                    {r.private ? <Lock size={16} aria-hidden className="text-text-muted" /> : <Globe size={16} aria-hidden className="text-text-muted" />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{repoName(r)}</span>
                      <span className="block truncate text-xs text-text-muted">
                        {[manyHosts ? platformOf(r) : null, r.canPush ? `branch: ${r.defaultBranch}` : "read-only: your token can't push here"].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    {selected && <Check size={18} aria-hidden className="text-accent-text" />}
                  </button>
                );
              })}
            </div>
          </>
        )}
        {error && <p className="mt-2 text-sm text-error">{error}</p>}
      </div>
    </div>
  );
}
