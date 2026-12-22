'use client';

import { confirm } from '@/lib/pidgin';
import { AlertTriangle, ArrowLeft, CheckCircle2, Copy, ListChecks, LogIn, Plug, Plus, Trash2, Upload, X, XCircle } from 'lucide-react';
import { MoreMenu } from './HistoryView';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '@/lib/api';
import {
  addApi, addToolServer, type ApiAuthInput, type ApiAuthOption, type ApiImport, apiSignIn, type ApiSource, authLabel, bridgeAddCommand, bridgeStatusLabel,
  callProblem, callRequest, type CatalogEntry, connectorTemplates, type ConnectorTemplate, CUSTOM_METHODS, type CustomCall, FIELD_TYPES, hasBody, hostOf,
  importApi, importStoredApi, SERVICE_NAME, listToolServers, type AwsSetup, awsSetup, type OfficialConnector, officialConnectors, setSpendLimit,
  type SpendStatus, spendStatus, usd, type ActivityHold, activityHolds, resumeActivity, HOLD_WHAT, type NewServer, needsReview, needsSignIn, OP_CLASSES, opClassLabel, opClassRule, probeToolServer,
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
  | { kind: 'api'; existing?: ToolServer }
  | { kind: 'custom'; existing?: ToolServer }
  | { kind: 'official'; connector: OfficialConnector; existing?: ToolServer };

/** What kind of API a connection is, for lists. */
const apiLabel = (s: ToolServer) =>
  s.apiWay === 'custom' ? (s.apiVia === 'bridge' ? 'custom, through ARO Bridge' : 'custom API') : s.apiWay === 'graphql' ? 'GraphQL API'
    : s.apiWay === 'official' ? 'official connector' : 'web API';

/** `startWith`: a popular tool server's id (from a Connect button in a chat) opens its sign-in or form straight away. */
export function ToolsDialog({ onClose, startWith }: { onClose: () => void; startWith?: string }) {
  const [view, setView] = useState<View>({ kind: 'list' });
  const [servers, setServers] = useState<ToolServer[] | undefined>(undefined);
  const [catalog, setCatalog] = useState<CatalogEntry[]>([]);
  const [official, setOfficial] = useState<OfficialConnector[]>([]);
  const [spend, setSpend] = useState<SpendStatus | null>(null);
  const [holds, setHolds] = useState<ActivityHold[]>([]);
  const [capText, setCapText] = useState<string | null>(null);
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
    officialConnectors().then(setOfficial).catch(() => setOfficial([]));
    spendStatus().then(setSpend).catch(() => setSpend(null));
    activityHolds().then(setHolds).catch(() => setHolds([]));
  }, [load, startWith]);

  const resume = async (cls: string) => {
    setError(null);
    try {
      setHolds(await resumeActivity(cls));
    } catch (e) {
      setError(errorText(e));
    }
  };

  const saveCap = async (cap: number | null) => {
    setError(null);
    try {
      setSpend(await setSpendLimit(cap));
      setCapText(null);
    } catch (e) {
      setError(errorText(e));
    }
  };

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
                    : view.kind === 'custom'
                      ? (view.existing?.name ?? 'Custom API')
                      : view.kind === 'official'
                        ? (view.existing?.name ?? `Connect ${view.connector.title}`)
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
            {holds.map((h) => {
              const what = HOLD_WHAT[h.cls] ?? h.cls;
              const until = new Date(h.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
              return (
                <div key={h.cls} data-activity-hold={h.cls} role="status" className="mb-3 rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">
                  <p className="font-semibold">{what} actions paused until {until}</p>
                  <p className="mt-1 text-text-secondary">
                    ARO was asked for {h.calls} {what.toLowerCase()} actions in {h.minutes} minutes, which is unusual, so it paused them. If that was you,
                    resume them. If not, check what&apos;s connected below.
                  </p>
                  <button className="mt-2 text-accent-text" onClick={() => resume(h.cls)}>Resume</button>
                </div>
              );
            })}
            {servers === undefined && <p className="text-sm text-text-muted">Loading…</p>}
            {servers?.map((s) => (
              <button key={s.id} className="flex w-full items-center gap-2 rounded-xl px-2 py-2 text-left text-sm hover:bg-surface" onClick={() => { setError(null); setView({ kind: 'server', server: s }); }}>
                {needsSignIn(s) || s.lastError ? <XCircle size={16} aria-hidden className="shrink-0 text-error" /> : <CheckCircle2 size={16} aria-hidden className="shrink-0 text-success" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-semibold">{s.name}</span>
                  <span className="block truncate text-text-muted">
                    {[
                      s.host,
                      s.kind === 'api'
                        ? `${s.apiWay === 'custom' ? (s.apiVia === 'bridge' ? 'through ARO Bridge' : 'custom API') : s.apiWay === 'graphql' ? 'GraphQL' : s.apiWay === 'official' ? 'official' : 'API'}${
                          s.apiOps !== undefined ? `, ${s.apiOps} ${s.apiWay === 'custom' ? 'call' : 'operation'}${s.apiOps === 1 ? '' : 's'}` : ''}`
                        : '',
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
                <button
                  disabled={full}
                  data-connect-custom
                  className="rounded-full border border-border px-4 py-1.5 text-sm font-semibold hover:bg-surface disabled:opacity-60"
                  onClick={() => { setError(null); setView({ kind: 'custom' }); }}
                >
                  Custom API or self-hosted tool
                </button>
              </div>
            )}
            {full && <p className="mt-1 text-xs text-text-muted">You can connect up to {MAX_SERVERS} tool servers and APIs. Remove one to add another.</p>}
            {servers !== undefined && official.some((c) => !servers.some((s) => s.apiOfficial === c.id)) && (
              <section className="mt-4 border-t border-border pt-3">
                <h3 className="mb-2 font-semibold">Official connectors</h3>
                <div className="grid gap-2 sm:grid-cols-2">
                  {official.filter((c) => !servers.some((s) => s.apiOfficial === c.id)).map((c) => (
                    <button
                      key={c.id}
                      data-official={c.id}
                      disabled={full}
                      className="rounded-xl border border-border bg-surface p-3 text-left text-sm hover:bg-raised disabled:opacity-60"
                      onClick={() => { setError(null); setView({ kind: 'official', connector: c }); }}
                    >
                      <span className="block font-semibold">{c.title}</span>
                      <span className="block text-text-muted">
                        {[
                          c.auth === 'aws_role' ? 'Through a role you create in AWS' : c.auth === 'oauth2' ? `Sign in with ${c.signInHost || c.title}` : 'With your API key',
                          c.ops.some((o) => o.priced) ? 'shows prices first' : '',
                          c.auth === 'oauth2' ? 'sends only emails you approve' : '',
                        ].filter(Boolean).join('  ·  ')}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}
            <section className="mt-4 border-t border-border pt-3 text-sm" data-spend-limit>
              <h3 className="mb-1 font-semibold">Daily spending limit</h3>
              <p className="text-text-muted">
                {spend === null
                  ? 'For calls that cost money, like starting a GPU pod.'
                  : spend.cap === null
                    ? `No limit set. ${usd(spend.spentToday)} spent through ARO today.`
                    : `${usd(spend.spentToday)} of ${usd(spend.cap)} spent through ARO today.`}
                {' '}ARO won&apos;t run a paid call that would pass the limit, and with a limit set it won&apos;t run one it can&apos;t price. Days are counted in UTC.
              </p>
              {capText === null ? (
                <div className="mt-2 flex gap-3">
                  <button className="text-accent-text" onClick={() => setCapText(spend?.cap != null ? spend.cap.toFixed(2) : '')}>{spend?.cap != null ? 'Change limit' : 'Set a limit'}</button>
                  {spend?.cap != null && <button className="text-text-muted hover:text-text-primary" onClick={() => saveCap(null)}>Remove limit</button>}
                </div>
              ) : (
                <form
                  className="mt-2 flex items-center gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const v = Number(capText.trim().replace(',', '.'));
                    if (!capText.trim() || !Number.isFinite(v) || v < 0 || v > 100000) return setError('Enter an amount in US dollars, like 10.');
                    saveCap(v);
                  }}
                >
                  <span className="text-text-muted">$</span>
                  <input className="input w-28" inputMode="decimal" aria-label="US dollars per day" value={capText} onChange={(e) => setCapText(e.target.value)} autoFocus />
                  <span className="text-text-muted">per day</span>
                  <button type="submit" className="btn-primary px-3 py-1">Save</button>
                  <button type="button" className="btn-ghost px-3 py-1" onClick={() => setCapText(null)}>Cancel</button>
                </form>
              )}
            </section>
            {popular.length > 0 && (
              <section className="mt-4 border-t border-border pt-3">
                <h3 className="mb-2 font-semibold">Popular tools</h3>
                <div className="grid gap-2 sm:grid-cols-2">
                  {popular.map((e) => (
                    <button
                      key={e.id}
                      data-catalog={e.id}
                      disabled={full || e.check === 'changed'}
                      className="rounded-xl border border-border bg-surface p-3 text-left text-sm hover:bg-raised disabled:opacity-60"
                      onClick={() => { setError(null); setView(e.auth === 'oauth' ? { kind: 'signin', entry: e } : { kind: 'add', preset: e }); }}
                    >
                      <span className="block font-semibold">{e.label}</span>
                      {e.check === 'changed' ? (
                        <span className="block text-warning">On hold: ARO&apos;s daily check found that it changed where it sends sign-ins. ARO is looking into it.</span>
                      ) : (
                        <span className="block text-text-muted">
                          {[e.what, e.auth === 'oauth' ? 'Sign in with your account' : 'No account needed', e.check === 'unreachable' ? "Didn't answer ARO's last check" : '']
                            .filter(Boolean).join('  ·  ')}
                        </span>
                      )}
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

        {view.kind === 'custom' && (
          <CustomView
            existing={view.existing}
            onSaved={async (s) => { setNote(`${view.existing ? 'Saved' : 'Connected'} ${s.name}.`); await load(); setView({ kind: 'list' }); }}
          />
        )}

        {view.kind === 'official' && (
          <OfficialView
            connector={view.connector}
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
            onChangeOps={() => {
              const c = view.server.apiWay === 'official' ? official.find((o) => o.id === view.server.apiOfficial) : undefined;
              if (view.server.apiWay === 'official' && !c) return setError("Couldn't load this connector's operations. Try again.");
              setView(c ? { kind: 'official', connector: c, existing: view.server } : { kind: view.server.apiWay === 'custom' ? 'custom' : 'api', existing: view.server });
            }}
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
      .then((out) => {
        setServer({ ...first, ...out.server, apiWay: first.apiWay, apiOps: first.apiOps, apiVia: first.apiVia, apiService: first.apiService });
        setTools(out.tools);
        setProblem(out.error);
      })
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
        {[server.host, server.kind === 'api' ? apiLabel(server) : '', signedIn(server) ? 'signed in' : server.auth === 'header' ? 'key saved' : '']
          .filter(Boolean).join('  ·  ')}
      </p>
      {server.kind === 'api' && (
        <button disabled={busy} data-change-ops onClick={onChangeOps} className="inline-flex items-center gap-2 rounded-full border border-border px-4 py-1.5 font-semibold hover:bg-surface disabled:opacity-60">
          <ListChecks size={16} aria-hidden />{server.apiWay === 'custom' ? 'Edit calls' : 'Change operations'}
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
        <span className="ml-auto"><MoreMenu label={`More for ${server.name}`} disabled={busy} items={[{ label: 'Remove', icon: Trash2, danger: true, onClick: () => void remove() }]} /></span>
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

const emptyCall = (): CustomCall => ({ name: '', description: '', method: 'GET', path: '/', query: [], body: [], bodyAny: false, cls: '' });

/**
 * A custom connector: calls the user writes, or a template for a self-hosted tool. From ARO's cloud for a public https
 * address, or through ARO Bridge on the user's computer for anything else (that computer keeps the address and the
 * key). The user picks what each call does; ARO shows its own rating where it differs. With `existing`, edits one.
 */
function CustomView({ existing, onSaved }: { existing?: ToolServer; onSaved: (s: ToolServer) => Promise<void> }) {
  const [templates, setTemplates] = useState<ConnectorTemplate[]>([]);
  const [template, setTemplate] = useState<string | undefined>(undefined);
  const [help, setHelp] = useState('');
  const [name, setName] = useState('');
  const [via, setVia] = useState<'cloud' | 'bridge'>('cloud');
  const [address, setAddress] = useState('');
  const [service, setService] = useState('');
  const [localAddress, setLocalAddress] = useState('');
  const [authType, setAuthType] = useState('none');
  const [keyName, setKeyName] = useState('X-Api-Key');
  const [prefix, setPrefix] = useState('');
  const [secret, setSecret] = useState('');
  const [username, setUsername] = useState('');
  const [calls, setCalls] = useState<CustomCall[]>([]);
  const [editing, setEditing] = useState<{ index: number | null; call: CustomCall } | null>(null);
  const [imp, setImp] = useState<ApiImport | null>(null);
  const [checkedFor, setCheckedFor] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = 'w-full rounded-xl border border-border bg-surface p-2';
  const word = prefix.trim() ? `${prefix.trim()} ` : '';

  const source = (): ApiSource => ({
    kind: 'custom',
    via,
    ...(via === 'bridge' ? { service: service.trim() } : { base_url: address.trim() }),
    ...(template ? { template } : {}),
    calls: calls.map(callRequest),
  });
  const fingerprint = JSON.stringify(source());
  const checked = imp !== null && checkedFor === fingerprint;

  useEffect(() => {
    if (!existing) {
      connectorTemplates().then(setTemplates).catch(() => setTemplates([]));
      return;
    }
    setBusy(true);
    importStoredApi(existing.id)
      .then((out) => {
        const c = out.custom;
        setImp(out);
        if (c) {
          setVia(c.via);
          setService(c.service ?? '');
          setAddress(c.baseUrl ?? '');
          setTemplate(c.template);
          setCalls(c.calls);
          setCheckedFor(JSON.stringify({
            kind: 'custom', via: c.via, ...(c.via === 'bridge' ? { service: c.service ?? '' } : { base_url: c.baseUrl ?? '' }),
            ...(c.template ? { template: c.template } : {}), calls: c.calls.map(callRequest),
          }));
        }
      })
      .catch((e) => setError(errorText(e)))
      .finally(() => setBusy(false));
  }, [existing?.id]);

  const applyTemplate = (t: ConnectorTemplate) => {
    setTemplate(t.id);
    setHelp(t.auth.help);
    setName(t.label.slice(0, 40));
    setVia('bridge');
    setService(t.id);
    setLocalAddress(t.address);
    setAuthType(t.auth.type);
    setKeyName(t.auth.name ?? 'X-Api-Key');
    setPrefix((t.auth.prefix ?? '').trim());
    setCalls(t.calls);
    setImp(null);
    setError(null);
  };

  const problem = (): string | null => {
    if (!calls.length) return 'Add at least one call.';
    for (const c of calls) {
      const p = callProblem(c);
      if (p) return p;
    }
    if (via === 'bridge' && !SERVICE_NAME.test(service.trim())) return 'Give the service a short name (lowercase letters, digits, - or _), the same as in ARO Bridge.';
    if (via === 'cloud' && !address.trim().startsWith('https://')) return 'ARO\'s cloud only calls public https:// addresses. For a local or private one, choose "On my computer".';
    return null;
  };

  const check = async () => {
    const p = problem();
    if (p) return setError(p);
    setBusy(true);
    setError(null);
    try {
      setImp(await importApi(source()));
      setCheckedFor(fingerprint);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  /** The key for a cloud connector, sent once and kept encrypted on ARO's server. Editing: kept unless a new one is typed. */
  const authInput = (): ApiAuthInput | undefined => {
    if (via === 'bridge') return undefined;
    if (existing && !secret.trim()) return undefined;
    if (authType === 'bearer') return { type: 'bearer', value: secret.trim() };
    if (authType === 'api_key') return { type: 'api_key', in: 'header', name: keyName.trim(), ...(word ? { prefix: word } : {}), value: secret.trim() };
    if (authType === 'basic') return { type: 'basic', username: username.trim(), password: secret };
    return { type: 'none' };
  };

  const connect = async () => {
    if (!imp) return;
    if (!existing && name.trim().length < 2) return setError('Give it a short name.');
    if (!existing && via === 'cloud' && authType !== 'none' && !secret.trim()) return setError(authType === 'basic' ? 'Enter the password.' : 'Enter the key.');
    setBusy(true);
    setError(null);
    try {
      const auth = authInput();
      const out = await addApi({
        ...(existing ? { id: existing.id } : { name: name.trim() }),
        source: source(),
        ...(auth ? { auth } : {}),
        ops: imp.ops.map((o) => ({ ...o, enabled: true })),
      });
      await onSaved(out.server);
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  };

  if (editing) {
    return (
      <CallEditor
        call={editing.call}
        taken={calls.filter((_, i) => i !== editing.index).map((c) => c.name)}
        onDone={(c) => { setCalls(editing.index === null ? [...calls, c] : calls.map((x, i) => (i === editing.index ? c : x))); setEditing(null); }}
        onCancel={() => setEditing(null)}
      />
    );
  }

  const aroCls = new Map((imp?.ops ?? []).map((o) => [o.op, o.aroCls]));
  const command = bridgeAddCommand(service, localAddress, authType === 'basic' ? 'none' : authType, keyName, word);
  return (
    <div className="space-y-3 text-sm">
      {!existing && (
        <>
          <p className="text-text-muted">
            Describe the calls ARO may make to an API, or start from a self-hosted tool. You pick what each call does; ARO asks you before anything that
            changes, deletes or costs something.
          </p>
          {templates.length > 0 && (
            <div>
              <h3 className="mb-1 font-semibold">Self-hosted tools</h3>
              <div className="flex flex-wrap gap-2">
                {templates.map((t) => (
                  <button
                    key={t.id}
                    data-template={t.id}
                    title={t.what}
                    disabled={busy}
                    onClick={() => applyTemplate(t)}
                    className={`rounded-full border px-3 py-1 ${template === t.id ? 'border-accent bg-surface font-semibold' : 'border-border hover:bg-surface'}`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>
          )}
          <label className="block">
            <span className="mb-1 block text-text-muted">Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} className={field} />
          </label>
          <div className="flex gap-2" role="radiogroup" aria-label="Where it runs">
            {(['cloud', 'bridge'] as const).map((v) => (
              <button
                key={v}
                role="radio"
                aria-checked={via === v}
                disabled={busy}
                onClick={() => { setVia(v); if (v === 'bridge' && authType === 'basic') setAuthType('none'); }}
                className={`rounded-full border px-4 py-1.5 ${via === v ? 'border-accent bg-surface font-semibold' : 'border-border hover:bg-surface'}`}
              >
                {v === 'cloud' ? 'On the internet' : 'On my computer'}
              </button>
            ))}
          </div>
          <p className="text-xs text-text-muted">
            {via === 'cloud'
              ? "ARO's cloud calls a public https:// address."
              : 'For something on your network (a home server, a NAS, localhost): ARO Bridge on your computer makes the calls.'}
          </p>
        </>
      )}
      {existing && <p className="text-text-muted">{[existing.host, apiLabel(existing)].join('  ·  ')}</p>}
      {via === 'cloud' ? (
        <label className="block">
          <span className="mb-1 block text-text-muted">Address</span>
          <input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="https://api.example.com" spellCheck={false} className={field} />
        </label>
      ) : (
        <>
          <label className="block">
            <span className="mb-1 block text-text-muted">Service name in ARO Bridge</span>
            <input value={service} onChange={(e) => setService(e.target.value)} placeholder="homeassistant" spellCheck={false} className={field} />
          </label>
          <label className="block">
            <span className="mb-1 block text-text-muted">Its address on your network (only used in the command below)</span>
            <input value={localAddress} onChange={(e) => setLocalAddress(e.target.value)} spellCheck={false} className={field} />
          </label>
        </>
      )}
      <label className="block">
        <span className="mb-1 block text-text-muted">Key</span>
        <select value={authType} onChange={(e) => setAuthType(e.target.value)} className={field}>
          <option value="none">No key</option>
          <option value="bearer">Token (Authorization: Bearer)</option>
          <option value="api_key">Key in a header</option>
          {via === 'cloud' && <option value="basic">User name and password</option>}
        </select>
      </label>
      {authType === 'api_key' && (
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-text-muted">Header name</span>
            <input value={keyName} onChange={(e) => setKeyName(e.target.value)} spellCheck={false} className={field} />
          </label>
          <label className="block">
            <span className="mb-1 block text-text-muted">Word before the key (if any)</span>
            <input value={prefix} onChange={(e) => setPrefix(e.target.value)} placeholder="for example token" spellCheck={false} className={field} />
          </label>
        </div>
      )}
      {via === 'cloud' && authType === 'basic' && (
        <label className="block">
          <span className="mb-1 block text-text-muted">User name</span>
          <input value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" className={field} />
        </label>
      )}
      {via === 'cloud' && authType !== 'none' && (
        <label className="block">
          <span className="mb-1 block text-text-muted">{authType === 'bearer' ? 'Token' : authType === 'basic' ? 'Password' : 'Key'}</span>
          <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" className={field} />
          <span className="mt-1 block text-xs text-text-muted">
            {existing && existing.auth === 'header' ? 'A key is saved. Leave this empty to keep it.' : "Kept encrypted on ARO's server, never in this browser."}
          </span>
        </label>
      )}
      {help && <p className="text-xs text-text-muted">{help}</p>}
      {via === 'bridge' && (
        <div className="space-y-2 rounded-xl bg-surface p-3">
          <p>
            On the computer that can reach it, run this in the ARO Bridge folder. ARO Bridge asks for the key there and keeps it, with the address, on
            that computer; ARO never sees either. Then restart ARO Bridge.
          </p>
          <div className="flex items-start gap-2">
            <code className="flex-1 break-all text-xs" data-bridge-command>{command}</code>
            <button aria-label="Copy" className="rounded-lg p-1 text-text-muted hover:text-text-primary" onClick={() => navigator.clipboard?.writeText(command)}>
              <Copy size={16} aria-hidden />
            </button>
          </div>
          {checked && imp?.bridge && (
            <p className={imp.bridge.found && imp.bridge.online ? '' : 'text-error'} data-bridge-status>{bridgeStatusLabel(imp.bridge)}</p>
          )}
        </div>
      )}
      <div className="flex items-center">
        <h3 className="flex-1 font-semibold">Calls ({calls.length})</h3>
        <button
          disabled={busy || calls.length >= 64}
          onClick={() => setEditing({ index: null, call: emptyCall() })}
          className="inline-flex items-center gap-1 rounded-full px-3 py-1 font-semibold hover:bg-surface disabled:opacity-60"
        >
          <Plus size={16} aria-hidden />Add a call
        </button>
      </div>
      {calls.length === 0 && <p className="text-text-muted">No calls yet.</p>}
      {calls.map((c, i) => {
        const aro = checked ? aroCls.get(c.name) : undefined;
        return (
          <div key={`${c.name}-${i}`} className="flex items-start gap-2 rounded-xl bg-surface p-2">
            <button className="min-w-0 flex-1 text-left" onClick={() => setEditing({ index: i, call: c })} disabled={busy}>
              <span className="block font-mono text-xs">{c.method} {c.path}</span>
              <span className={`block text-xs ${c.cls ? 'text-text-muted' : 'text-error'}`}>{c.name}  ·  {c.cls ? opClassLabel(c.cls) : 'pick what it does'}</span>
              {aro && aro !== c.cls && <span className="block text-xs text-error">ARO rates it: {opClassLabel(aro)}</span>}
            </button>
            <button aria-label={`Remove ${c.name}`} disabled={busy} className="rounded-lg p-1 text-text-muted hover:text-text-primary" onClick={() => setCalls(calls.filter((_, j) => j !== i))}>
              <X size={16} aria-hidden />
            </button>
          </div>
        );
      })}
      {error && <p className="text-error">{error}</p>}
      {checked && <p className="text-xs text-text-muted">Checked. ARO uses the class you picked for each call; where its own rating differs, it is shown above.</p>}
      <div className="flex flex-wrap gap-2">
        <button disabled={busy || !calls.length} onClick={check} data-custom-check className="rounded-full border border-border px-4 py-1.5 font-semibold hover:bg-surface disabled:opacity-60">
          {busy && !checked ? 'Checking…' : checked ? 'Check again' : 'Check'}
        </button>
        <button disabled={busy || !checked} onClick={connect} data-custom-connect className="rounded-full bg-accent px-4 py-1.5 font-semibold text-on-accent disabled:opacity-60">
          {busy && checked ? 'Saving…' : existing ? 'Save' : 'Connect'}
        </button>
      </div>
    </div>
  );
}

/** One call: name, method, path, query parameters, body fields (or any JSON), and what it does. */
function CallEditor({ call: first, taken, onDone, onCancel }: { call: CustomCall; taken: string[]; onDone: (c: CustomCall) => void; onCancel: () => void }) {
  const [c, setC] = useState<CustomCall>(first);
  const [error, setError] = useState<string | null>(null);
  const field = 'w-full rounded-xl border border-border bg-surface p-2';
  const set = (patch: Partial<CustomCall>) => setC((x) => ({ ...x, ...patch }));

  const done = () => {
    const out = callRequest(c);
    const p = callProblem(out);
    if (p) return setError(p);
    if (taken.some((n) => n.toLowerCase() === out.name.toLowerCase())) return setError(`Another call is called ${out.name}.`);
    const inPath = new Set([...out.path.matchAll(/\{([A-Za-z_][A-Za-z0-9_]{0,47})\}/g)].map((m) => m[1]));
    if (out.query.some((q) => inPath.has(q.name))) return setError('A query parameter has the same name as a value in the path.');
    onDone(out);
  };

  const fields = (kind: 'query' | 'body') => {
    const rows = c[kind];
    const update = (i: number, patch: Partial<CustomCall['query'][number]>) => set({ [kind]: rows.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
    return (
      <div className="space-y-1">
        {rows.map((r, i) => (
          <div key={i} className="flex items-center gap-2">
            <input aria-label="Name" value={r.name} onChange={(e) => update(i, { name: e.target.value })} placeholder="Name" spellCheck={false} className={`${field} flex-1`} />
            <select aria-label="Type" value={r.type} onChange={(e) => update(i, { type: e.target.value })} className="rounded-xl border border-border bg-surface p-2">
              {FIELD_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={r.required} onChange={(e) => update(i, { required: e.target.checked })} />required</label>
            <button aria-label="Remove" className="rounded-lg p-1 text-text-muted hover:text-text-primary" onClick={() => set({ [kind]: rows.filter((_, j) => j !== i) })}>
              <X size={14} aria-hidden />
            </button>
          </div>
        ))}
        <button
          disabled={rows.length >= 30}
          onClick={() => set({ [kind]: [...rows, { name: '', type: 'string', required: false }] })}
          className="inline-flex items-center gap-1 text-sm font-semibold hover:underline disabled:opacity-60"
        >
          <Plus size={14} aria-hidden />{kind === 'query' ? 'Add a query parameter' : 'Add a body field'}
        </button>
      </div>
    );
  };

  return (
    <div className="space-y-3 text-sm">
      <label className="block">
        <span className="mb-1 block text-text-muted">Name (letters, digits and _)</span>
        <input value={c.name} onChange={(e) => set({ name: e.target.value })} placeholder="get_state" spellCheck={false} className={field} />
      </label>
      <label className="block">
        <span className="mb-1 block text-text-muted">What it does (ARO reads this to know when to use it)</span>
        <textarea value={c.description} onChange={(e) => set({ description: e.target.value })} rows={2} className={field} />
      </label>
      <div className="flex gap-2">
        <select aria-label="Method" value={c.method} onChange={(e) => set({ method: e.target.value })} className="rounded-xl border border-border bg-surface p-2">
          {CUSTOM_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
        <input aria-label="Path" value={c.path} onChange={(e) => set({ path: e.target.value })} placeholder="/api/states/{entity_id}" spellCheck={false} className={`${field} flex-1 font-mono`} />
      </div>
      <p className="text-xs text-text-muted">Write a value in the path as {'{name}'}; ARO fills it in.</p>
      <h3 className="font-semibold">Query parameters</h3>
      {fields('query')}
      {hasBody(c.method) && (
        <>
          <h3 className="font-semibold">JSON body</h3>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={c.bodyAny} onChange={(e) => set({ bodyAny: e.target.checked })} />
            <span>Any JSON object <span className="block text-xs text-text-muted">When the body has no fixed fields. ARO can then check less about it.</span></span>
          </label>
          {!c.bodyAny && fields('body')}
        </>
      )}
      <label className="block">
        <span className="mb-1 block text-text-muted">What it does</span>
        <select value={c.cls} onChange={(e) => set({ cls: e.target.value })} className={field}>
          <option value="" disabled>Pick one</option>
          {OP_CLASSES.map((x) => <option key={x} value={x}>{opClassLabel(x)}  ·  {opClassRule(x)}</option>)}
        </select>
        <span className="mt-1 block text-xs text-text-muted">ARO follows your pick. After Check, it shows its own rating where it differs.</span>
      </label>
      {error && <p className="text-error">{error}</p>}
      <div className="flex gap-2">
        <button onClick={done} className="rounded-full bg-accent px-4 py-1.5 font-semibold text-on-accent">Done</button>
        <button onClick={onCancel} className="rounded-full border border-border px-4 py-1.5 font-semibold hover:bg-surface">Cancel</button>
      </div>
    </div>
  );
}

/**
 * An official connector: RunPod with an API key, AWS through a role the user creates for ARO (External ID and policies to
 * copy), Gmail and Outlook by signing in (ARO's own app, or one the user registers). The operations and their classes come from ARO; the user can switch them off or make them stricter, never looser.
 */
function OfficialView({ connector: c, existing, onSaved, onSignIn }: {
  connector: OfficialConnector; existing?: ToolServer; onSaved: (s: ToolServer) => Promise<void>;
  onSignIn: (start: () => Promise<{ url: string; signInHost: string }>) => Promise<void>;
}) {
  const byRole = c.auth === 'aws_role';
  const bySignIn = c.auth === 'oauth2';
  const [ownApp, setOwnApp] = useState(false);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const useOwnApp = bySignIn && (ownApp || !c.aroApp);
  const host = c.signInHost || c.title;
  const [ops, setOps] = useState<ToolOp[] | null>(null);
  const [aws, setAws] = useState<AwsSetup | null>(null);
  const [awsProblem, setAwsProblem] = useState<string | null>(null);
  const [key, setKey] = useState('');
  const [roleArn, setRoleArn] = useState('');
  const [region, setRegion] = useState('us-east-1');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    (existing ? importStoredApi(existing.id) : importApi({ kind: 'official', provider: c.id }))
      .then((imp) => setOps(imp.ops))
      .catch((e) => { setOps([]); setError(errorText(e)); });
    if (byRole) awsSetup().then(setAws).catch((e) => setAwsProblem(errorText(e)));
  }, [c.id, byRole, existing]);

  const copy = async (label: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(label);
    } catch {
      setCopied(null);
    }
  };

  const save = async () => {
    if (!ops) return;
    if (useOwnApp && !existing && !clientId.trim()) return setError("Enter your app's client ID.");
    if (!byRole && !bySignIn && !existing && !key.trim()) return setError(`Paste your ${c.title} API key.`);
    if (byRole && !existing && !roleArn.trim()) return setError("Paste the role's ARN.");
    if (!ops.some((o) => o.enabled)) return setError('Switch on at least one operation.');
    setBusy(true);
    setError(null);
    const signInAuth: ApiAuthInput | undefined = bySignIn && (!existing || (useOwnApp && clientId.trim()))
      ? {
          type: 'oauth2',
          ...(useOwnApp ? { client_id: clientId.trim() } : {}),
          ...(useOwnApp && clientSecret.trim() ? { client_secret: clientSecret.trim() } : {}),
        }
      : undefined;
    const run = () => addApi({
      ...(existing ? { id: existing.id } : { name: c.title }),
      source: { kind: 'official', provider: c.id },
      ...(signInAuth ? { auth: signInAuth } : !byRole && !bySignIn && key.trim() ? { auth: { type: 'bearer', value: key.trim() } as ApiAuthInput } : {}),
      ...(byRole && roleArn.trim() ? { aws: { role_arn: roleArn.trim(), region: region.trim() } } : {}),
      ops,
    });
    try {
      if (signInAuth) {
        // The tab is opened before saving (browsers block tabs opened later); it lands on the sign-in page.
        await onSignIn(async () => {
          const out = await run();
          setClientSecret('');
          if (!out.signIn) throw new Error(`ARO saved ${c.title} but couldn't start the sign-in. Open it and sign in again.`);
          return out.signIn;
        });
        return;
      }
      const out = await run();
      setKey('');
      await onSaved(out.server);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const policy = (label: string, text: string, id: string) => (
    <details className="rounded-xl border border-border bg-surface p-2" data-policy={id}>
      <summary className="flex cursor-pointer items-center gap-2">
        <span className="flex-1">{label}</span>
        <button type="button" className="inline-flex items-center gap-1 text-xs text-accent-text" onClick={(e) => { e.preventDefault(); copy(label, text); }}>
          <Copy size={13} aria-hidden />{copied === label ? 'Copied' : 'Copy'}
        </button>
      </summary>
      <pre className="mt-2 overflow-x-auto whitespace-pre text-xs text-text-secondary">{text}</pre>
    </details>
  );

  return (
    <div className="space-y-3 text-sm">
      <p className="text-text-secondary">{c.description}</p>
      {bySignIn ? (
        <p className="text-xs text-text-muted">
          In chats ARO can read your address and save drafts; nothing is sent. An application task can send an email only after you read the whole
          email on its approval card and tap Send, once per email.
        </p>
      ) : (
        <p className="text-xs text-text-muted">
          ARO shows the price on the approval card before anything that costs money, never retries a paid call by itself, and keeps to your daily
          spending limit.
        </p>
      )}
      {bySignIn ? (
        <>
          {c.keyHelp && <p className="text-text-secondary">{c.keyHelp}</p>}
          {!c.aroApp ? (
            <p className="text-warning" data-no-aro-app>
              ARO&apos;s own {c.title} sign-in isn&apos;t set up yet. You can connect with an app you register yourself with {host}: enter its client
              ID and secret below.
            </p>
          ) : (
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" className="h-4 w-4 accent-accent" data-own-app checked={ownApp} onChange={(e) => setOwnApp(e.target.checked)} />
              <span>Use my own app <span className="text-xs text-text-muted">(for organisations that register their own)</span></span>
            </label>
          )}
          {useOwnApp && (
            <>
              <input className="input w-full" aria-label="Client ID" placeholder={existing ? 'Client ID (leave empty to keep it)' : 'Client ID'} value={clientId} onChange={(e) => setClientId(e.target.value)} />
              <input className="input w-full" type="password" aria-label="Client secret" placeholder="Client secret" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />
            </>
          )}
          <p className="text-xs text-text-muted">You sign in on {host} in a new tab. ARO keeps the sign-in encrypted on its server.</p>
        </>
      ) : byRole ? (
        aws ? (
          <>
            <p className="text-text-secondary">
              ARO reaches your AWS account through a role you create for it. You decide what the role may do, and you can delete it at any time. ARO
              never sees your own AWS keys.
            </p>
            <ol className="list-decimal space-y-1 pl-5 text-text-secondary">{aws.steps.map((step) => <li key={step}>{step}</li>)}</ol>
            <div className="flex items-center gap-2 rounded-xl border border-border bg-surface p-2" data-external-id>
              <span className="flex-1"><span className="block text-xs text-text-muted">Your External ID</span><span className="font-mono">{aws.externalId}</span></span>
              <button type="button" className="inline-flex items-center gap-1 text-xs text-accent-text" onClick={() => copy('External ID', aws.externalId)}>
                <Copy size={13} aria-hidden />{copied === 'External ID' ? 'Copied' : 'Copy'}
              </button>
            </div>
            {policy('Trust policy', aws.trustPolicy, 'trust')}
            {policy('Read-only policy (start here)', aws.readPolicy, 'read')}
            {policy('Start/stop policy (optional)', aws.writePolicy, 'write')}
            <input className="input w-full" aria-label="Role ARN" placeholder={existing ? 'Role ARN (leave empty to keep it)' : 'arn:aws:iam::123456789012:role/aro-ai'} value={roleArn} onChange={(e) => setRoleArn(e.target.value)} />
            <input className="input w-full" aria-label="Region" placeholder="us-east-1" value={region} onChange={(e) => setRegion(e.target.value)} />
            <p className="text-xs text-text-muted">ARO tries the role once before saving it.</p>
          </>
        ) : (
          <p className={awsProblem ? 'text-warning' : 'text-text-muted'}>{awsProblem ?? 'Loading…'}</p>
        )
      ) : (
        <>
          {c.keyHelp && <p className="text-text-secondary">{c.keyHelp}</p>}
          <input className="input w-full" type="password" aria-label={`${c.title} API key`} placeholder={existing ? 'New API key (leave empty to keep it)' : `${c.title} API key`} value={key} onChange={(e) => setKey(e.target.value)} />
          <p className="text-xs text-text-muted">The key is kept encrypted on ARO&apos;s server; it never comes back to this browser.</p>
        </>
      )}
      <h3 className="font-semibold">Operations</h3>
      {ops === null ? <p className="text-text-muted">Loading…</p> : <ToolList tools={ops} onChange={setOps} />}
      {error && <p className="text-error">{error}</p>}
      <button className="btn-primary w-full" data-official-connect disabled={busy || !ops || (byRole && !aws)} onClick={save}>
        {busy ? 'Saving…' : existing ? 'Save' : bySignIn ? `Sign in with ${c.title}` : `Connect ${c.title}`}
      </button>
    </div>
  );
}
