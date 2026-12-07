'use client';

import { Check, ChevronDown, FolderGit2, FolderX, Globe, Lock, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useAuth } from '@/lib/auth';
import { connectGitHub, disconnectGitHub, getGitHub, listRepos, type Repo, repoName } from '@/lib/code';

/** The repository a code chat works in, at the top of the chat like the model picker. Choosing another one (or none)
 *  calls onChange; while ARO works it is disabled. */
export function RepoPicker({ repo, onChange, disabled }: { repo: Repo | null; onChange: (repo: Repo | null) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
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

function RepoDialog({ current, onClose, onPick }: { current: Repo | null; onClose: () => void; onPick: (r: Repo | null) => void }) {
  const { user } = useAuth();
  const [login, setLogin] = useState<string | null | undefined>(undefined); // undefined: loading; null: not connected
  const [repos, setRepos] = useState<Repo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);

  const load = async () => {
    if (!user) return;
    setError(null);
    try {
      const gh = await getGitHub(user.uid);
      setLogin(gh ? gh.login : null);
      setRepos(gh ? await listRepos(gh.token) : []);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setRepos([]);
    }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [user]);

  const connect = async () => {
    if (!user || !token.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await connectGitHub(user.uid, token);
      setToken('');
      setRepos(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const q = query.toLowerCase();
  const shown = (repos ?? []).filter((r) => !q || repoName(r).toLowerCase().includes(q));
  const row = (selected: boolean) => `flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left hover:bg-surface ${selected ? 'bg-surface' : ''}`;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[rgb(var(--aro-scrim))] sm:items-center" onClick={onClose}>
      <div className="flex max-h-[80vh] w-full max-w-lg flex-col rounded-t-3xl border border-border bg-raised p-4 sm:rounded-3xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Choose a repository">
        <div className="mb-2 flex items-center gap-2">
          <h2 className="flex-1 text-lg font-semibold">Work in</h2>
          {login && <button className="text-xs text-text-muted hover:text-text-primary" onClick={async () => { if (user && confirm('Disconnect GitHub? ARO will no longer read or push to your repositories.')) { await disconnectGitHub(user.uid); await load(); } }}>@{login} · Disconnect</button>}
          <button aria-label="Close" className="rounded-lg p-1 text-text-muted hover:text-text-primary" onClick={onClose}><X size={18} aria-hidden /></button>
        </div>
        <button className={row(current === null)} onClick={() => onPick(null)}>
          <FolderX size={18} aria-hidden className="text-text-muted" />
          <span className="flex-1"><span className="block font-semibold">No repository</span><span className="block text-xs text-text-muted">Build with ARO and your tools, without GitHub</span></span>
          {current === null && <Check size={18} aria-hidden className="text-accent-text" />}
        </button>
        <div className="my-2 border-t border-border" />
        {login === undefined && <p className="p-3 text-sm text-text-muted">Loading…</p>}
        {login === null && (
          <div className="space-y-3 p-2 text-sm">
            <p className="text-text-secondary">Connect GitHub to let ARO read, fix and push code in your repositories.</p>
            <ol className="list-decimal space-y-1 pl-5 text-text-secondary">
              <li>On GitHub, <a className="text-accent-text underline" href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noreferrer">create a fine-grained token</a>.</li>
              <li>Repository access: the repositories ARO may work on.</li>
              <li>Permissions: Contents and Pull requests, Read and write.</li>
            </ol>
            <input className="input w-full" type="password" placeholder="Paste your token (github_pat_…)" value={token} onChange={(e) => setToken(e.target.value)} />
            <button className="btn-primary w-full" disabled={busy || !token.trim()} onClick={connect}>{busy ? 'Connecting…' : 'Connect GitHub'}</button>
            <p className="text-xs text-text-muted">The token is kept in your private profile and only sent to GitHub through ARO&apos;s agent. Revoke it on GitHub at any time.</p>
          </div>
        )}
        {login && (
          <>
            <label className="relative mb-2 block">
              <Search size={16} aria-hidden className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
              <input className="input w-full pl-9" placeholder="Search repositories" value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {repos === null && <p className="p-3 text-sm text-text-muted">Loading your repositories…</p>}
              {repos && shown.length === 0 && !error && <p className="p-3 text-sm text-text-muted">{repos.length ? `No repositories match "${query}".` : 'No repositories found. Check which repositories your token can reach.'}</p>}
              {shown.map((r) => (
                <button key={repoName(r)} className={row(current !== null && repoName(current) === repoName(r))} onClick={() => onPick(r)}>
                  {r.private ? <Lock size={16} aria-hidden className="text-text-muted" /> : <Globe size={16} aria-hidden className="text-text-muted" />}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-semibold">{repoName(r)}</span>
                    <span className="block truncate text-xs text-text-muted">{r.canPush ? `branch: ${r.defaultBranch}` : "read-only: your token can't push here"}</span>
                  </span>
                  {current !== null && repoName(current) === repoName(r) && <Check size={18} aria-hidden className="text-accent-text" />}
                </button>
              ))}
            </div>
          </>
        )}
        {error && <p className="mt-2 text-sm text-error">{error}</p>}
      </div>
    </div>
  );
}
