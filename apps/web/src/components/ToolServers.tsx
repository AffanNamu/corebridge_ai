'use client';

import { AlertTriangle, ArrowLeft, CheckCircle2, LogIn, Plug, X, XCircle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '@/lib/api';
import {
  addToolServer, type CatalogEntry, hostOf, listToolServers, type NewServer, needsReview, needsSignIn, OP_CLASSES, opClassLabel, opClassRule,
  probeToolServer, removeToolServer, reviewToolServer, signedIn, startToolSignIn, toolCatalog, type ToolOp, type ToolServer, toolServerTools,
} from '@/lib/tools';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const MAX_SERVERS = 10;

/**
 * Opens the sign-in page in a new tab. The tab is opened before the server answers (browsers block tabs opened later),
 * and it can't reach this page.
 */
async function openSignIn(start: () => Promise<{ url: string; signInHost: string }>): Promise<string> {
  const tab = window.open('about:blank', '_blank');
  try {
    const out = await start();
    if (tab) {
      tab.opener = null;
      tab.location.href = out.url;
    } else {
      window.location.assign(out.url);
    }
    return out.signInHost;
  } catch (e) {
    tab?.close();
    throw e;
  }
}

/** Next to Services: the user's own MCP servers (Notion, Linear, Sentry, a database, their own API…). */
export function ToolsButton({ disabled }: { disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-2 rounded-full border border-border bg-surface px-3 py-1.5 text-sm font-semibold text-text-primary hover:bg-raised disabled:opacity-60"
        title="Connect your own tools (MCP servers): sign in or add a key, and choose what ARO may use"
      >
        <Plug size={16} aria-hidden className="shrink-0 text-accent-text" />
        <span>Tools</span>
      </button>
      {open && <ToolsDialog onClose={() => setOpen(false)} />}
    </>
  );
}

type View = { kind: 'list' } | { kind: 'add'; preset?: CatalogEntry } | { kind: 'server'; server: ToolServer } | { kind: 'signin'; entry: CatalogEntry };

/** `startWith`: a popular tool server's id (from a Connect button in a chat) opens its sign-in or form straight away. */
export function ToolsDialog({ onClose, startWith }: { onClose: () => void; startWith?: string }) {
  const [view, setView] = useState<View>({ kind: 'list' });
  const [servers, setServers] = useState<ToolServer[] | undefined>(undefined);
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const waiting = useRef(false);

  const load = useCallback(async () => {
    try {
      setServers(await listToolServers());
    } catch (e) {
      setServers((s) => s ?? []);
      setError(errorText(e));
    }
  }, []);

  useEffect(() => {
    load();
    toolCatalog().then((all) => {
      setCatalog(all);
      const e = startWith ? all.find((x) => x.id === startWith) : undefined;
      if (e) setView(e.auth === 'oauth' ? { kind: 'signin', entry: e } : { kind: 'add', preset: e });
    }).catch(() => setCatalog([]));
  }, [load, startWith]);

  // Back from the sign-in tab: the server shows up once the sign-in finished.
  useEffect(() => {
    const back = () => {
      if (!waiting.current || document.visibilityState !== 'visible') return;
      load();
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [load]);

  const signIn = async (start: Parameters<typeof startToolSignIn>[0]) => {
    setError(null);
    try {
      const host = await openSignIn(() => startToolSignIn(start));
      waiting.current = true;
      setNote(`Finish signing in on ${host} in the new tab, then come back here. The server shows up in this list, with its tools waiting for your review.`);
      setView({ kind: 'list' });
    } catch (e) {
      setError(errorText(e));
    }
  };

  const full = (servers?.length ?? 0) >= MAX_SERVERS;
  const hosts = new Set((servers ?? []).map((s) => s.host));
  const popular = catalog.filter((e) => !hosts.has(hostOf(e.url)));

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[rgb(var(--aro-scrim))] sm:items-center" onClick={onClose}>
      <div
        className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-y-auto rounded-t-3xl border border-border bg-raised p-4 sm:rounded-3xl"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-label="Connected tools"
      >
        <div className="mb-1 flex items-center gap-2">
          {view.kind !== 'list' && (
            <button aria-label="Back" className="rounded-lg p-1 text-text-muted hover:text-text-primary" onClick={() => { setView({ kind: 'list' }); setError(null); }}>
              <ArrowLeft size={18} aria-hidden />
            </button>
          )}
          <h2 className="flex-1 text-lg font-semibold">
            {view.kind === 'add' ? 'Connect a tool' : view.kind === 'server' ? view.server.name : view.kind === 'signin' ? view.entry.label : 'Connected tools'}
          </h2>
          <button aria-label="Close" className="rounded-lg p-1 text-text-muted hover:text-text-primary" onClick={onClose}><X size={18} aria-hidden /></button>
        </div>

        {view.kind === 'list' && (
          <>
            <p className="mb-3 text-sm text-text-muted">
              Connect your own tools to ARO with an MCP server: sign in with your account, or add a key. You choose which tools ARO may use, and ARO asks
              before anything that changes, deletes or costs money. Addresses, keys and sign-ins are kept encrypted on ARO&apos;s server.
            </p>
            {note && <p className="mb-3 rounded-xl bg-surface px-3 py-2 text-sm" role="status">{note}</p>}
            {error && <p className="mb-3 text-sm text-error">{error}</p>}
            {servers === undefined && <p className="text-sm text-text-muted">Loading…</p>}
            {servers?.map((s) => (
              <button key={s.id} className="flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-sm hover:bg-surface" onClick={() => { setError(null); setView({ kind: 'server', server: s }); }}>
                {needsSignIn(s) || s.lastError ? <XCircle size={16} aria-hidden className="shrink-0 text-error" /> : <CheckCircle2 size={16} aria-hidden className="shrink-0 text-success" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{s.name}</span>
                  <span className="block truncate text-text-muted">
                    {[s.host, signedIn(s) ? 'signed in' : s.auth === 'header' ? 'key saved' : '', needsSignIn(s) ? 'sign in again' : s.lastError ? 'needs attention' : ''].filter(Boolean).join('  ·  ')}
                  </span>
                </span>
              </button>
            ))}
            {servers !== undefined && (
              <button
                disabled={full}
                className="mt-2 self-start rounded-full bg-accent px-4 py-1.5 text-sm font-semibold text-on-accent disabled:opacity-60"
                onClick={() => { setError(null); setView({ kind: 'add' }); }}
              >
                Connect a tool
              </button>
            )}
            {full && <p className="mt-1 text-xs text-text-muted">You can connect up to {MAX_SERVERS} tool servers. Remove one to add another.</p>}
            {popular.length > 0 && (
              <section className="mt-4 border-t border-border pt-3">
                <h3 className="mb-2 font-semibold">Popular tools</h3>
                <div className="grid gap-2 sm:grid-cols-2">
                  {popular.map((e) => (
                    <button
                      key={e.id}
                      data-catalog={e.id}
                      disabled={full}
                      className="rounded-xl border border-border bg-surface p-3 text-left text-sm hover:bg-raised disabled:opacity-60"
                      onClick={() => { setError(null); setView(e.auth === 'oauth' ? { kind: 'signin', entry: e } : { kind: 'add', preset: e }); }}
                    >
                      <span className="block font-semibold">{e.label}</span>
                      <span className="block text-text-muted">{[e.what, e.auth === 'oauth' ? 'Sign in with your account' : 'No account needed'].filter(Boolean).join('  ·  ')}</span>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </>
        )}

        {view.kind === 'signin' && <SignInView entry={view.entry} error={error} onSignIn={(readOnly) => signIn({ catalog: view.entry.id, readOnly })} />}

        {view.kind === 'add' && (
          <AddView
            preset={view.preset}
            onSignIn={(server) => signIn({ server })}
            onSaved={async (s) => { setNote(`Connected ${s.name}.`); await load(); setView({ kind: 'list' }); }}
          />
        )}

        {view.kind === 'server' && (
          <ServerView
            server={view.server}
            onSignIn={() => signIn({ id: view.server.id })}
            onRemoved={async (s) => { setNote(`Removed ${s.name}.`); await load(); setView({ kind: 'list' }); }}
            onChanged={load}
          />
        )}
      </div>
    </div>
  );
}

function SignInView({ entry, error, onSignIn }: { entry: CatalogEntry; error: string | null; onSignIn: (readOnly: boolean) => Promise<void> }) {
  const [readOnly, setReadOnly] = useState(true);
  const [busy, setBusy] = useState(false);
  return (
    <div className="space-y-3 text-sm">
      <p className="text-text-secondary">{entry.what}</p>
      <p className="text-text-secondary">
        A new tab opens on {hostOf(entry.url)}. Sign in there and allow ARO. You can withdraw it there, or remove the server here, at any time.
      </p>
      {entry.note && <p className="rounded-xl bg-surface px-3 py-2">{entry.note}</p>}
      {entry.hasReadOnly && (
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />
          <span>
            <span className="block font-semibold">Read only</span>
            <span className="block text-text-muted">Ask {entry.label} only for access to read. Turn this off if ARO should also make changes (it still asks you first).</span>
          </span>
        </label>
      )}
      {error && <p className="text-error">{error}</p>}
      <button
        disabled={busy}
        className="inline-flex items-center gap-2 rounded-full bg-accent px-4 py-1.5 font-semibold text-on-accent disabled:opacity-60"
        onClick={async () => { setBusy(true); try { await onSignIn(entry.hasReadOnly && readOnly); } finally { setBusy(false); } }}
      >
        <LogIn size={16} aria-hidden />
        {busy ? 'Opening…' : 'Sign in'}
      </button>
    </div>
  );
}

function AddView({ preset, onSignIn, onSaved }: { preset?: CatalogEntry; onSignIn: (s: NewServer) => Promise<void>; onSaved: (s: ToolServer) => Promise<void> }) {
  const [name, setName] = useState(preset?.name ?? '');
  const [url, setUrl] = useState(preset?.url ?? '');
  const [header, setHeader] = useState('');
  const [token, setToken] = useState('');
  const [tools, setTools] = useState<ToolOp[] | null>(null);
  const [needsLogin, setNeedsLogin] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const server = (): NewServer => ({ name, url, headerName: header, token });
  const problem = !name.trim() ? 'Give it a name.' : !/^https:\/\/[^\s/]+/.test(url.trim()) ? 'The address must start with https://' : null;
  const edited = () => { setTools(null); setNeedsLogin(false); setError(null); };

  const check = async () => {
    if (problem) return setError(problem);
    setBusy(true);
    setError(null);
    try {
      const out = await probeToolServer(server());
      setTools(out.tools);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'sign_in') setNeedsLogin(true);
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!tools) return;
    setBusy(true);
    setError(null);
    try {
      await onSaved((await addToolServer(server(), tools)).server);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 text-sm">
      {preset?.what && <p className="text-text-secondary">{preset.what}</p>}
      <label className="block">
        <span className="mb-1 block text-text-muted">Name</span>
        <input value={name} onChange={(e) => { setName(e.target.value); edited(); }} placeholder="Notion" className="w-full rounded-xl border border-border bg-surface p-2" />
      </label>
      <label className="block">
        <span className="mb-1 block text-text-muted">MCP server address</span>
        <input value={url} onChange={(e) => { setUrl(e.target.value); edited(); }} placeholder="https://…/mcp" spellCheck={false} className="w-full rounded-xl border border-border bg-surface p-2" />
      </label>
      {preset?.auth !== 'none' && (
        <>
          <label className="block">
            <span className="mb-1 block text-text-muted">Key header (optional)</span>
            <input value={header} onChange={(e) => { setHeader(e.target.value); edited(); }} placeholder="Authorization" spellCheck={false} className="w-full rounded-xl border border-border bg-surface p-2" />
          </label>
          <label className="block">
            <span className="mb-1 block text-text-muted">Key (optional)</span>
            <input type="password" value={token} onChange={(e) => { setToken(e.target.value); edited(); }} autoComplete="off" className="w-full rounded-xl border border-border bg-surface p-2" />
            <span className="mt-1 block text-xs text-text-muted">Kept encrypted on ARO&apos;s server, never in this browser.</span>
          </label>
        </>
      )}
      {error && <p className="text-error">{error}</p>}
      {needsLogin && (
        <div className="rounded-xl bg-surface p-3">
          <p className="mb-2">This server lets you sign in with your account instead of a key.</p>
          <button
            disabled={busy}
            className="inline-flex items-center gap-2 rounded-full bg-accent px-4 py-1.5 font-semibold text-on-accent disabled:opacity-60"
            onClick={async () => { setBusy(true); try { await onSignIn(server()); } finally { setBusy(false); } }}
          >
            <LogIn size={16} aria-hidden />Sign in
          </button>
        </div>
      )}
      {!tools && !needsLogin && (
        <button disabled={busy} onClick={check} className="rounded-full border border-border px-4 py-1.5 font-semibold hover:bg-surface disabled:opacity-60">{busy ? 'Checking…' : 'Check'}</button>
      )}
      {tools && (
        <>
          <ToolList tools={tools} onChange={setTools} />
          <button disabled={busy} onClick={save} className="rounded-full bg-accent px-4 py-1.5 font-semibold text-on-accent disabled:opacity-60">{busy ? 'Saving…' : 'Save'}</button>
        </>
      )}
    </div>
  );
}

function ServerView({ server: first, onSignIn, onRemoved, onChanged }: {
  server: ToolServer; onSignIn: () => Promise<void>; onRemoved: (s: ToolServer) => Promise<void>; onChanged: () => Promise<void>;
}) {
  const [server, setServer] = useState(first);
  const [tools, setTools] = useState<ToolOp[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    toolServerTools(first.id)
      .then((out) => { setServer(out.server); setTools(out.tools); setProblem(out.error); })
      .catch((e) => { setTools([]); setError(errorText(e)); });
  }, [first.id]);

  const save = async () => {
    if (!tools) return;
    setBusy(true);
    setError(null);
    try {
      setTools(await reviewToolServer(server.id, tools));
      setSaved(true);
      await onChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    const text = signedIn(server)
      ? `Remove ${server.name}? ARO withdraws its sign-in and can no longer use it.`
      : `Remove ${server.name}? ARO deletes its address${server.auth === 'header' ? ' and key' : ''} and can no longer use it.`;
    if (!confirm(text)) return;
    setBusy(true);
    try {
      await removeToolServer(server.id);
      await onRemoved(server);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  const waiting = tools?.filter(needsReview).length ?? 0;
  return (
    <div className="space-y-3 text-sm">
      <p className="text-text-muted">{[server.host, signedIn(server) ? 'signed in' : server.auth === 'header' ? 'key saved' : ''].filter(Boolean).join('  ·  ')}</p>
      {needsSignIn(server) && (
        <div className="rounded-xl bg-surface p-3">
          <p className="mb-2">ARO can&apos;t use {server.name} until you sign in again. Your choices for its tools are kept.</p>
          <button disabled={busy} className="inline-flex items-center gap-2 rounded-full bg-accent px-4 py-1.5 font-semibold text-on-accent disabled:opacity-60" onClick={onSignIn}>
            <LogIn size={16} aria-hidden />Sign in again
          </button>
        </div>
      )}
      {problem && !needsSignIn(server) && <p className="text-error">{problem}</p>}
      {tools === null && <p className="text-text-muted">Reading its tools…</p>}
      {tools && waiting > 0 && <p className="rounded-xl bg-surface px-3 py-2">{waiting === 1 ? '1 tool is' : `${waiting} tools are`} new or changed. ARO doesn&apos;t use them until you save.</p>}
      {tools && tools.length > 0 && <ToolList tools={tools} onChange={(t) => { setTools(t); setSaved(false); }} />}
      {error && <p className="text-error">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        {tools && tools.length > 0 && (
          <button disabled={busy} onClick={save} className="rounded-full bg-accent px-4 py-1.5 font-semibold text-on-accent disabled:opacity-60">{busy ? 'Saving…' : 'Save choices'}</button>
        )}
        {saved && <span className="text-success" role="status">Saved.</span>}
        <button disabled={busy} onClick={remove} className="ml-auto text-error hover:underline disabled:opacity-60">Remove</button>
      </div>
    </div>
  );
}

function ToolList({ tools, onChange }: { tools: ToolOp[]; onChange: (t: ToolOp[]) => void }) {
  const set = (i: number, patch: Partial<ToolOp>) => onChange(tools.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  return (
    <ul className="divide-y divide-border rounded-xl border border-border">
      {tools.map((t, i) => (
        <li key={t.op} className="space-y-1 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex min-w-0 flex-1 items-center gap-2">
              <input type="checkbox" checked={t.enabled} onChange={(e) => set(i, { enabled: e.target.checked })} aria-label={`Let ARO use ${t.title ?? t.op}`} />
              <span className="truncate font-semibold">{t.title ?? t.op}</span>
              {t.state !== 'approved' && <span className="rounded-full bg-accent/15 px-2 text-xs text-accent-text">{t.state === 'changed' ? 'changed' : 'new'}</span>}
            </label>
            <select
              value={t.cls}
              disabled={!t.enabled}
              onChange={(e) => set(i, { cls: e.target.value })}
              aria-label={`What ${t.title ?? t.op} does`}
              className="rounded-lg border border-border bg-surface px-2 py-1 text-xs"
            >
              {OP_CLASSES.map((c) => <option key={c} value={c}>{opClassLabel(c)}</option>)}
            </select>
          </div>
          {t.description && <p className="line-clamp-3 text-text-secondary">{t.description}</p>}
          <p className="text-xs text-text-muted">
            {t.enabled ? opClassRule(t.cls) : 'Not used'}
            {t.cls !== t.aroCls && t.enabled ? `  ·  ARO's rules say: ${opClassLabel(t.aroCls)}` : ''}
          </p>
          {t.flag && <p className="flex items-start gap-1 text-xs text-error"><AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />Its description looks aimed at ARO: {t.flag}. Leave it off unless you trust this server.</p>}
        </li>
      ))}
    </ul>
  );
}
