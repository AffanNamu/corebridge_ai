'use client';

import { confirm } from '@/lib/pidgin';
import { CheckCircle2, Database, ExternalLink, X, XCircle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { type Connection, connectService, disconnectGitHub, serviceConnections, testConnection } from '@/lib/code';

type ServiceId = 'supabase' | 'firebase';

const GUIDES: { id: ServiceId; title: string; intro: string; steps: string[]; page: string; pageLabel: string; field: string; hint: string; multiline?: boolean }[] = [
  {
    id: 'supabase',
    title: 'Supabase',
    intro: 'ARO reads your database and, after you approve the exact SQL, changes it: tables, columns, row level security policies, functions. '
      + 'It can also change auth settings (never secrets). Each change is tried first in a transaction that is rolled back.',
    steps: [
      'Open supabase.com → your avatar → Account → Access tokens.',
      'Generate a new token, name it ARO, and copy it (sbp_…).',
      'Paste it below. It covers the projects your account can open. Revoke it there at any time.',
    ],
    page: 'https://supabase.com/dashboard/account/tokens',
    pageLabel: 'Open Supabase access tokens',
    field: 'Access token',
    hint: 'sbp_…',
  },
  {
    id: 'firebase',
    title: 'Firebase',
    intro: 'ARO reads and publishes your Firestore and Storage security rules. Firebase compiles them first, you see the changes next to what is live '
      + 'and approve, and the previous rules are kept so ARO can roll back.',
    steps: [
      'Open the Firebase console → your project → Project settings (gear) → Service accounts.',
      'Press "Generate new private key" and download the file.',
      'Open the file, copy everything in it, and paste it below. One key is one project.',
      'For less access: in Google Cloud → IAM → Service accounts, make one with only the "Firebase Rules Admin" role and use its key instead.',
    ],
    page: 'https://console.firebase.google.com/',
    pageLabel: 'Open the Firebase console',
    field: 'Service account key (the whole JSON file)',
    hint: '{ "type": "service_account", … }',
    multiline: true,
  },
];

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Next to the repository picker: the user's services, where ARO applies database changes and security rules. */
export function ServicesButton({ disabled, open: openProp, onOpenChange }: {
  disabled?: boolean;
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
        className="inline-flex items-center gap-2 rounded-full border border-border bg-surface px-3 py-1.5 text-sm font-semibold text-text-primary hover:bg-raised disabled:opacity-60"
        title="Supabase and Firebase: let ARO apply SQL and security rules, with your approval"
      >
        <Database size={16} aria-hidden className="shrink-0 text-accent-text" />
        <span>Services</span>
      </button>
      {open && <ServicesDialog onClose={() => setOpen(false)} />}
    </>
  );
}

function ServicesDialog({ onClose }: { onClose: () => void }) {
  const [connections, setConnections] = useState<Connection[] | undefined>(undefined);
  const [adding, setAdding] = useState<ServiceId | null>(null);
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const load = async () => {
    try {
      setConnections(await serviceConnections());
    } catch (e) {
      setConnections([]);
      setError(errorText(e));
    }
  };
  useEffect(() => { load(); }, []);

  const connect = async () => {
    if (!adding) return;
    if (!secret.trim()) return setError(`Paste the ${adding === 'firebase' ? 'key file' : 'token'}.`);
    setBusy(true);
    setError(null);
    try {
      const c = await connectService(adding, secret);
      setSecret('');
      setAdding(null);
      setNote(`Connected ${c.login}. Ask ARO in a code chat, for example "add a todos table with row level security".`);
      await load();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const check = async (c: Connection) => {
    setError(null);
    try {
      setNote((await testConnection(c.id)) ? `${c.login}: the key still works.` : `${c.login}: the key was refused. Disconnect, then connect again.`);
      await load();
    } catch (e) {
      setError(errorText(e));
    }
  };

  const disconnect = async (c: Connection) => {
    if (!confirm(`Disconnect ${c.login}? ARO deletes the saved key and can no longer read or change it.`)) return;
    await disconnectGitHub(c.id);
    await load();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[rgb(var(--aro-scrim))] sm:items-center" onClick={onClose}>
      <div className="flex max-h-[85vh] w-full max-w-lg flex-col overflow-y-auto rounded-t-3xl border border-border bg-raised p-4 sm:rounded-3xl" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Your services">
        <div className="mb-1 flex items-center gap-2">
          <h2 className="flex-1 text-lg font-semibold">Your services</h2>
          <button aria-label="Close" className="rounded-lg p-1 text-text-muted hover:text-text-primary" onClick={onClose}><X size={18} aria-hidden /></button>
        </div>
        <p className="mb-3 text-sm text-text-muted">Let ARO apply database changes and security rules for you, not only write them into the code. Nothing is changed without your yes.</p>
        {note && <p className="mb-3 rounded-xl bg-surface px-3 py-2 text-sm">{note}</p>}
        {connections === undefined && <p className="text-sm text-text-muted">Loading…</p>}
        {connections !== undefined && GUIDES.map((g) => {
          const mine = connections.filter((c) => c.provider === g.id);
          return (
            <section key={g.id} className="mb-4 border-t border-border pt-3">
              <h3 className="mb-1 font-semibold">{g.title}</h3>
              {mine.map((c) => (
                <div key={c.id} className="flex items-center gap-2 py-1 text-sm">
                  {c.status === 'needs_reauth' ? <XCircle size={16} aria-hidden className="text-error" /> : <CheckCircle2 size={16} aria-hidden className="text-success" />}
                  <span className="min-w-0 flex-1 truncate">{c.status === 'needs_reauth' ? `Key refused · ${c.login}` : `Connected · ${c.login}`}</span>
                  <button className="text-text-muted hover:text-text-primary" onClick={() => check(c)}>Check</button>
                  <button className="text-error hover:underline" onClick={() => disconnect(c)}>Disconnect</button>
                </div>
              ))}
              {adding !== g.id ? (
                <button className="mt-1 rounded-full border border-border px-3 py-1 text-sm hover:bg-surface" onClick={() => { setAdding(g.id); setSecret(''); setError(null); }}>
                  {mine.length ? `Connect another ${g.title} ${g.id === 'firebase' ? 'project' : 'account'}` : `Connect ${g.title}`}
                </button>
              ) : (
                <div className="space-y-2 text-sm">
                  <p className="text-text-secondary">{g.intro}</p>
                  <ol className="list-decimal space-y-1 pl-5 text-text-secondary">{g.steps.map((s) => <li key={s}>{s}</li>)}</ol>
                  <a className="inline-flex items-center gap-1 text-accent-text" href={g.page} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden />{g.pageLabel}</a>
                  <label className="block">
                    <span className="mb-1 block text-text-muted">{g.field}</span>
                    {g.multiline
                      ? <textarea value={secret} onChange={(e) => setSecret(e.target.value)} rows={6} spellCheck={false} autoComplete="off" placeholder={g.hint} className="w-full rounded-xl border border-border bg-surface p-2 font-mono text-xs" />
                      : <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} autoComplete="off" placeholder={g.hint} className="w-full rounded-xl border border-border bg-surface p-2" />}
                  </label>
                  {error && <p className="text-error">{error}</p>}
                  <div className="flex gap-2">
                    <button disabled={busy} onClick={connect} className="rounded-full bg-accent px-4 py-1.5 font-semibold text-on-accent disabled:opacity-60">{busy ? 'Checking…' : `Connect ${g.title}`}</button>
                    <button disabled={busy} onClick={() => { setAdding(null); setError(null); }} className="rounded-full px-3 py-1.5 text-text-muted hover:text-text-primary">Cancel</button>
                  </div>
                  <p className="text-xs text-text-muted">ARO checks the key with {g.title}, then keeps it encrypted on its server; it never comes back to this browser.</p>
                </div>
              )}
            </section>
          );
        })}
        {error && !adding && <p className="text-sm text-error">{error}</p>}
      </div>
    </div>
  );
}
