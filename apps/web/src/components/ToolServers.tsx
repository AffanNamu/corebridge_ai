'use client';

import { AlertTriangle, ArrowLeft, CheckCircle2, ListChecks, LogIn, Plug, Upload, X, XCircle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '@/lib/api';
import {
  addApi, addToolServer, type ApiAuthInput, type ApiAuthOption, type ApiImport, apiSignIn, type ApiSource, authLabel, type CatalogEntry, hostOf,
  importApi, importStoredApi, listToolServers, type NewServer, needsReview, needsSignIn, OP_CLASSES, opClassLabel, opClassRule, probeToolServer,
  removeToolServer, reviewToolServer, signedIn, startToolSignIn, toolCatalog, type ToolOp, type ToolServer, toolServerTools,
} from '@/lib/tools';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const MAX_SERVERS = 10;
/** The largest description file read here (the server checks again). */
const MAX_FILE_BYTES = 8 * 1024 * 1024;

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

type View =
  | { kind: 'list' }
  | { kind: 'add'; preset?: CatalogEntry }
  | { kind: 'server'; server: ToolServer }
  | { kind: 'signin'; entry: CatalogEntry }
  | { kind: 'api'; existing?: ToolServer };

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

  const signIn = async (start: Parameters<typeof startToolSignIn>[0] | (() => Promise<{ url: string; signInHost: string }>)) => {
    setError(null);
    try {
      const host = await openSignIn(typeof start === 'function' ? start : () => startToolSignIn(start));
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
            {view.kind === 'add'
              ? 'Connect a tool'
              : view.kind === 'server'
                ? view.server.name
                : view.kind === 'signin'
                  ? view.entry.label
                  : view.kind === 'api'
                    ? (view.existing?.name ?? 'Connect a web API')
                    : 'Connected tools'}
          </h2>
          <button aria-label="Close" className="rounded-lg p-1 text-text-muted hover:text-text-primary" onClick={onClose}><X size={18} aria-hidden /></button>
        </div>

        {view.kind === 'list' && (
          <>
            <p className="mb-3 text-sm text-text-muted">
              Connect your own tools to ARO with an MCP server, or a web API from its OpenAPI description or GraphQL endpoint: sign in with your account,
              or add a key. You choose which tools ARO may use, and ARO asks before anything that changes, deletes or costs money. Addresses, keys and
              sign-ins are kept encrypted on ARO&apos;s server.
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
                    {[
                      s.host,
                      s.kind === 'api' ? `${s.apiWay === 'graphql' ? 'GraphQL' : 'API'}${s.apiOps !== undefined ? `, ${s.apiOps} operation${s.apiOps === 1 ? '' : 's'}` : ''}` : '',
                      signedIn(s) ? 'signed in' : s.auth === 'header' ? 'key saved' : '',
                      needsSignIn(s) ? 'sign in again' : s.lastError ? 'needs attention' : '',
                    ].filter(Boolean).join('  ·  ')}
                  </span>
                </span>
              </button>
            ))}
            {servers !== undefined && (
              <div className="mt-2 flex flex-wrap gap-2">
                <button
                  disabled={full}
                  className="rounded-full bg-accent px-4 py-1.5 text-sm font-semibold text-on-accent disabled:opacity-60"
                  onClick={() => { setError(null); setView({ kind: 'add' }); }}
                >
                  Connect a tool
                </button>
                <button
                  disabled={full}
                  data-connect-api
                  className="rounded-full border border-border px-4 py-1.5 text-sm font-semibold hover:bg-surface disabled:opacity-60"
                  onClick={() => { setError(null); setView({ kind: 'api' }); }}
                >
                  Connect a web API
                </button>
              </div>
            )}
            {full && <p className="mt-1 text-xs text-text-muted">You can connect up to {MAX_SERVERS} tool servers and APIs. Remove one to add another.</p>}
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

        {view.kind === 'api' && (
          <ApiView
            existing={view.existing}
            onSignIn={(start) => signIn(start)}
            onSaved={async (s) => { setNote(`${view.existing ? 'Saved' : 'Connected'} ${s.name}.`); await load(); setView({ kind: 'list' }); }}
          />
        )}

        {view.kind === 'server' && (
          <ServerView
            key={view.server.id}
            server={view.server}
            onSignIn={() => signIn(view.server.kind === 'api' ? () => apiSignIn(view.server.id) : { id: view.server.id })}
            onChangeOps={() => setView({ kind: 'api', existing: view.server })}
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

function ServerView({ server: first, onSignIn, onChangeOps, onRemoved, onChanged }: {
  server: ToolServer; onSignIn: () => Promise<void>; onChangeOps: () => void; onRemoved: (s: ToolServer) => Promise<void>; onChanged: () => Promise<void>;
}) {
  const [server, setServer] = useState(first);
  const [tools, setTools] = useState<ToolOp[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    toolServerTools(first.id)
      .then((out) => { setServer({ ...first, ...out.server, apiWay: first.apiWay, apiOps: first.apiOps }); setTools(out.tools); setProblem(out.error); })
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
      <p className="text-text-muted">
        {[server.host, server.kind === 'api' ? (server.apiWay === 'graphql' ? 'GraphQL API' : 'web API') : '', signedIn(server) ? 'signed in' : server.auth === 'header' ? 'key saved' : '']
          .filter(Boolean).join('  ·  ')}
      </p>
      {server.kind === 'api' && (
        <button disabled={busy} data-change-ops onClick={onChangeOps} className="inline-flex items-center gap-2 rounded-full border border-border px-4 py-1.5 font-semibold hover:bg-surface disabled:opacity-60">
          <ListChecks size={16} aria-hidden />Change operations
        </button>
      )}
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

function ToolList({ tools, onChange, filter }: { tools: ToolOp[]; onChange: (t: ToolOp[]) => void; filter?: string }) {
  const set = (i: number, patch: Partial<ToolOp>) => onChange(tools.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const q = (filter ?? '').trim().toLowerCase();
  const shown = (t: ToolOp) => !q || `${t.op} ${t.call ?? ''} ${t.description}`.toLowerCase().includes(q);
  return (
    <ul className="divide-y divide-border rounded-xl border border-border">
      {tools.map((t, i) => shown(t) && (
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
          {t.call && <p className="font-mono text-xs text-text-secondary">{t.call}</p>}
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

/**
 * Connect a web API from its OpenAPI description or GraphQL endpoint: read it, pick how ARO signs in, pick the operations
 * ARO may use (at most 64), connect. With `existing`, changes the operations of a connected API.
 */
function ApiView({ existing, onSignIn, onSaved }: {
  existing?: ToolServer;
  onSignIn: (start: () => Promise<{ url: string; signInHost: string }>) => Promise<void>;
  onSaved: (s: ToolServer) => Promise<void>;
}) {
  const [way, setWay] = useState<'openapi' | 'graphql'>(existing?.apiWay === 'graphql' ? 'graphql' : 'openapi');
  const [address, setAddress] = useState('');
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [imp, setImp] = useState<ApiImport | null>(null);
  const [ops, setOps] = useState<ToolOp[]>([]);
  const [name, setName] = useState('');
  const [server, setServer] = useState('');
  const [authId, setAuthId] = useState('none');
  const [keyName, setKeyName] = useState('X-Api-Key');
  const [secret, setSecret] = useState('');
  const [username, setUsername] = useState('');
  const [ownApp, setOwnApp] = useState(false);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const started = useRef(false);

  const options: ApiAuthOption[] = [
    { id: 'none', type: 'none', scopes: [] },
    ...(imp?.auth ?? []),
    ...(['bearer', 'api_key', 'basic'] as const)
      .filter((t) => !(imp?.auth ?? []).some((a) => a.type === t))
      .map((t): ApiAuthOption => ({ id: t, type: t, scopes: [], ...(t === 'api_key' ? { place: 'header' } : {}) })),
  ];
  const auth: ApiAuthOption = options.find((a) => a.id === authId) ?? options[0]!;
  const picked = ops.filter((o) => o.enabled).length;
  const edited = () => { if (!existing) { setImp(null); setOps([]); } setError(null); };

  const source = (): ApiSource =>
    way === 'graphql'
      ? { kind: 'graphql', endpoint: address.trim(), ...(text.trim() ? { text } : {}) }
      : text.trim() ? { kind: 'openapi', text } : { kind: 'openapi', url: address.trim() };

  const authInput = (): ApiAuthInput => ({
    type: auth.type,
    scheme: auth.id,
    ...(auth.type === 'api_key' ? { in: auth.place ?? 'header', name: (auth.name ?? keyName).trim(), value: secret.trim() } : {}),
    ...(auth.type === 'bearer' ? { value: secret.trim() } : {}),
    ...(auth.type === 'basic' ? { username: username.trim(), password: secret } : {}),
    ...(auth.type === 'oauth2' && ownApp ? { client_id: clientId.trim(), ...(clientSecret.trim() ? { client_secret: clientSecret.trim() } : {}) } : {}),
  });

  const read = useCallback(async () => {
    if (!existing) {
      if (way === 'graphql' && !address.trim().startsWith('https://')) return setError('Give the GraphQL endpoint (an https:// address).');
      if (way === 'openapi' && !text.trim() && !address.trim().startsWith('https://')) return setError("Give the description's https:// address, or upload or paste it.");
    }
    setBusy(true);
    setError(null);
    try {
      // A GraphQL endpoint may want the token or key before it shows its schema.
      const a = authInput();
      const introspect = way === 'graphql' && secret.trim() && (a.type === 'bearer' || (a.type === 'api_key' && a.in !== 'query')) ? a : undefined;
      const out = existing ? await importStoredApi(existing.id, text.trim() || undefined) : await importApi(source(), introspect);
      setImp(out);
      setOps(out.ops);
      setServer((s) => (out.servers.includes(s) ? s : (out.servers[0] ?? '')));
      setName((n) => n || out.title.slice(0, 40).trim());
      const usable = out.auth.filter((x) => !x.unsupported);
      const first = usable[0];
      if (!existing && authId === 'none' && first) setAuthId(first.id);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [existing, way, address, text, secret, authId, keyName, username, ownApp, clientId, clientSecret]);

  useEffect(() => {
    if (existing && !started.current) { started.current = true; read(); }
  }, [existing, read]);

  const pickFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) return setError('That file is too large (8 MB at most).');
    setText(await file.text());
    setFileName(file.name);
    edited();
  };

  const save = async () => {
    if (!imp) return;
    if (!picked) return setError('Pick at least one operation.');
    if (picked > imp.maxOps) return setError(`Pick at most ${imp.maxOps} operations.`);
    if (!existing && name.trim().length < 2) return setError('Give the API a short name.');
    setBusy(true);
    setError(null);
    const t = text.trim() ? text : undefined;
    const run = () => existing
      ? addApi({ id: existing.id, ops, ...(t ? { source: way === 'graphql' ? { kind: 'graphql', endpoint: imp.servers[0] ?? '', text: t } : { kind: 'openapi', text: t } } : {}) })
      : addApi({ name: name.trim(), source: source(), baseUrl: server, auth: authInput(), ops });
    try {
      if (!existing && auth.type === 'oauth2') {
        // The tab is opened before saving (browsers block tabs opened later); it lands on the sign-in page.
        await onSignIn(async () => {
          const out = await run();
          if (!out.signIn) throw new Error("ARO saved the API but couldn't start the sign-in. Open it and sign in again.");
          return out.signIn;
        });
        return;
      }
      await onSaved((await run()).server);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const field = 'w-full rounded-xl border border-border bg-surface p-2';
  const kept = <span className="mt-1 block text-xs text-text-muted">Kept encrypted on ARO&apos;s server, never in this browser.</span>;
  return (
    <div className="space-y-3 text-sm">
      {!existing ? (
        <>
          <p className="text-text-secondary">
            Connect an API from its OpenAPI description or its GraphQL endpoint. You pick the operations ARO may use; ARO asks you before anything
            that changes, deletes or costs something.
          </p>
          <div role="radiogroup" aria-label="Kind of API" className="inline-flex rounded-full border border-border p-0.5">
            {(['openapi', 'graphql'] as const).map((w) => (
              <button
                key={w}
                role="radio"
                aria-checked={way === w}
                disabled={busy}
                onClick={() => { setWay(w); setAuthId('none'); edited(); }}
                className={`rounded-full px-3 py-1 font-semibold ${way === w ? 'bg-accent text-on-accent' : 'text-text-secondary'}`}
              >
                {w === 'openapi' ? 'OpenAPI' : 'GraphQL'}
              </button>
            ))}
          </div>
          <label className="block">
            <span className="mb-1 block text-text-muted">{way === 'graphql' ? 'GraphQL endpoint' : 'Description address'}</span>
            <input
              value={address}
              onChange={(e) => { setAddress(e.target.value); edited(); }}
              placeholder={way === 'graphql' ? 'https://api.example.com/graphql' : 'https://api.example.com/openapi.json'}
              spellCheck={false}
              className={field}
            />
            <span className="mt-1 block text-xs text-text-muted">
              {way === 'graphql' ? 'ARO asks it for its schema, unless you give the schema below.' : 'Or upload or paste it below.'}
            </span>
          </label>
        </>
      ) : (
        <p className="text-text-muted">{[existing.host, existing.apiOps !== undefined ? `${existing.apiOps} operation${existing.apiOps === 1 ? '' : 's'} in use` : ''].filter(Boolean).join('  ·  ')}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex cursor-pointer items-center gap-2 rounded-full border border-border px-3 py-1.5 font-semibold hover:bg-surface">
          <Upload size={16} aria-hidden />{way === 'graphql' ? 'Upload schema' : 'Upload file'}
          <input type="file" accept=".json,.yaml,.yml,.graphql,.gql,.txt" className="sr-only" onChange={(e) => pickFile(e.target.files?.[0])} />
        </label>
        {fileName && <span className="text-text-muted">{fileName}</span>}
      </div>
      <details>
        <summary className="cursor-pointer text-text-muted">Paste it instead</summary>
        <textarea
          value={text}
          onChange={(e) => { setText(e.target.value); setFileName(null); edited(); }}
          rows={6}
          spellCheck={false}
          placeholder={way === 'graphql' ? 'Schema (SDL or introspection JSON)' : 'Description (JSON or YAML)'}
          className={`${field} mt-2 font-mono text-xs`}
        />
      </details>
      {error && <p className="text-error">{error}</p>}
      {(!existing || !imp || text.trim()) && (
        <button disabled={busy} onClick={read} className="rounded-full border border-border px-4 py-1.5 font-semibold hover:bg-surface disabled:opacity-60">
          {busy && !imp ? 'Reading…' : imp ? 'Read again' : 'Read'}
        </button>
      )}
      {existing && !imp && busy && <p className="text-text-muted">Reading its description…</p>}
      {imp && (
        <>
          <p className="font-semibold">{imp.title}  ·  {imp.way === 'graphql' ? 'GraphQL' : 'OpenAPI'}</p>
          {imp.warnings.slice(0, 5).map((w) => <p key={w} className="text-xs text-text-muted">{w}</p>)}
          {!existing && (
            <>
              <label className="block">
                <span className="mb-1 block text-text-muted">Name</span>
                <input value={name} onChange={(e) => setName(e.target.value)} className={field} />
              </label>
              {imp.servers.length === 0 ? (
                <p className="text-error">The description lists no https:// address ARO can call.</p>
              ) : (
                <label className="block">
                  <span className="mb-1 block text-text-muted">Address ARO calls</span>
                  <select value={server} onChange={(e) => setServer(e.target.value)} className={field}>
                    {imp.servers.map((x) => <option key={x} value={x}>{x}</option>)}
                  </select>
                </label>
              )}
              <label className="block">
                <span className="mb-1 block text-text-muted">How ARO signs in</span>
                <select value={auth.id} onChange={(e) => setAuthId(e.target.value)} className={field}>
                  {options.map((a) => (
                    <option key={a.id} value={a.id} disabled={!!a.unsupported}>{a.unsupported ? `${authLabel(a)} (not supported)` : authLabel(a)}</option>
                  ))}
                </select>
              </label>
              {imp.auth.filter((a) => a.unsupported).slice(0, 2).map((a) => <p key={a.id} className="text-xs text-text-muted">{a.unsupported}</p>)}
              {auth.description && <p className="line-clamp-3 text-xs text-text-muted">{auth.description}</p>}
              {auth.type === 'api_key' && !auth.name && (
                <label className="block">
                  <span className="mb-1 block text-text-muted">Header name</span>
                  <input value={keyName} onChange={(e) => setKeyName(e.target.value)} spellCheck={false} className={field} />
                </label>
              )}
              {auth.type === 'basic' && (
                <label className="block">
                  <span className="mb-1 block text-text-muted">User name</span>
                  <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" className={field} />
                </label>
              )}
              {(auth.type === 'api_key' || auth.type === 'bearer' || auth.type === 'basic') && (
                <label className="block">
                  <span className="mb-1 block text-text-muted">{auth.type === 'basic' ? 'Password' : auth.type === 'bearer' ? 'Token' : 'Key'}</span>
                  <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" className={field} />
                  {kept}
                </label>
              )}
              {auth.type === 'oauth2' && (
                <div className="space-y-2 rounded-xl bg-surface p-3">
                  <p>
                    After you connect, a new tab opens on the service&apos;s own sign-in page; ARO never sees your password.
                    {auth.scopes.length ? ` It asks for: ${auth.scopes.slice(0, 6).join(', ')}.` : ''}
                  </p>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" className="mt-1" checked={ownApp} onChange={(e) => setOwnApp(e.target.checked)} />
                    <span>
                      <span className="block font-semibold">Use my own app</span>
                      <span className="block text-text-muted">For services that don&apos;t let ARO sign in with its own app. Register an app there first.</span>
                    </span>
                  </label>
                  {ownApp && (
                    <>
                      {imp.redirectUri && <p className="break-all text-xs text-text-muted">Return address to register: {imp.redirectUri}</p>}
                      <label className="block">
                        <span className="mb-1 block text-text-muted">Client ID</span>
                        <input value={clientId} onChange={(e) => setClientId(e.target.value)} spellCheck={false} className={field} />
                      </label>
                      <label className="block">
                        <span className="mb-1 block text-text-muted">Client secret (if the app has one)</span>
                        <input type="password" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} autoComplete="off" className={field} />
                        {kept}
                      </label>
                    </>
                  )}
                </div>
              )}
            </>
          )}
          <p className={`font-semibold ${picked > imp.maxOps ? 'text-error' : ''}`} data-picked>
            Operations: {picked} of {imp.maxOps} picked{imp.total > ops.length ? ` (${ops.length} of ${imp.total} listed)` : ''}
          </p>
          <p className="text-xs text-text-muted">
            ARO rated each operation from its method and what it does. Tick the ones ARO may use.
            {ops.length > imp.maxOps ? ` Nothing is ticked yet: the API has more than ${imp.maxOps}, so pick the ones you need.` : ''}
          </p>
          {ops.length > 8 && <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Search operations" className={field} />}
          <ToolList tools={ops} onChange={setOps} filter={filter} />
          <button
            disabled={busy || (!existing && imp.servers.length === 0)}
            onClick={save}
            className="inline-flex items-center gap-2 rounded-full bg-accent px-4 py-1.5 font-semibold text-on-accent disabled:opacity-60"
          >
            {!existing && auth.type === 'oauth2' && <LogIn size={16} aria-hidden />}
            {busy ? 'Saving…' : existing ? 'Save' : auth.type === 'oauth2' ? 'Connect and sign in' : 'Connect'}
          </button>
        </>
      )}
    </div>
  );
}
