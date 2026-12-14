'use client';

import { CheckCircle2, ExternalLink, Link2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { githubStart, sourceConnections, serviceConnections, type Step } from '@/lib/code';
import { listToolServers } from '@/lib/tools';
import { ToolsDialog } from './ToolServers';

/** What a "connect" event carries (check_connection: an account ARO needs isn't connected). */
export interface ConnectInfo {
  provider: string; label: string; status: 'missing' | 'needs_reauth'; reason?: string; oneTap: boolean;
  /** provider 'mcp': a popular tool server (its catalogue id, host, and whether it signs in). */
  catalog?: string; host?: string; auth?: string;
}

export function connectStep(e: Record<string, unknown>, at: number): Step {
  const info: ConnectInfo = {
    provider: String(e.provider ?? ''), label: String(e.label ?? e.provider ?? 'an account'),
    status: e.status === 'needs_reauth' ? 'needs_reauth' : 'missing', oneTap: e.oneTap === true,
    ...(typeof e.reason === 'string' && e.reason ? { reason: e.reason } : {}),
    ...(typeof e.catalog === 'string' ? { catalog: e.catalog } : {}),
    ...(typeof e.host === 'string' ? { host: e.host } : {}),
    ...(typeof e.auth === 'string' ? { auth: e.auth } : {}),
  };
  return { kind: 'connect', text: info.label, detail: info.provider, input: JSON.stringify(info), ok: true, at };
}

function infoOf(step: Step): ConnectInfo | null {
  try { return step.input ? JSON.parse(step.input) as ConnectInfo : null; } catch { return null; }
}

/**
 * ARO needs an account that isn't connected: one button. GitHub with ARO's GitHub App opens GitHub in a new tab
 * (choose repositories, Install & Authorize); other platforms open their form here (onOpenForm). When the user
 * comes back to this tab, the card checks again and shows the account once it is connected.
 */
export function ConnectCard({ step, onOpenForm }: { step: Step; onOpenForm: (provider: string) => void }) {
  const info = infoOf(step);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [connectedAs, setConnectedAs] = useState<string | null>(null);
  const [tools, setTools] = useState(false);

  const provider = info?.provider ?? '';
  useEffect(() => {
    if (!provider) return;
    let stopped = false;
    const check = async () => {
      try {
        if (provider === 'mcp') {
          const ok = (await listToolServers()).find((s) => s.host === info?.host && s.status === 'ok');
          if (ok && !stopped) setConnectedAs(ok.name);
          return;
        }
        const all = provider === 'supabase' || provider === 'firebase' ? await serviceConnections() : await sourceConnections();
        const ok = all.find((c) => c.provider === provider && c.status === 'ok');
        if (ok && !stopped) setConnectedAs(ok.login);
      } catch { /* offline or signed out: the button stays */ }
    };
    check();
    const again = () => { if (document.visibilityState === 'visible') check(); };
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', again);
    return () => { stopped = true; window.removeEventListener('focus', again); document.removeEventListener('visibilitychange', again); };
  }, [provider, info?.host]);

  if (!info) return null;
  const oneTap = info.provider === 'github' && info.oneTap;

  const connect = async () => {
    if (info.provider === 'mcp') { setTools(true); return; }
    if (!oneTap) { onOpenForm(info.provider); return; }
    setBusy(true);
    setError(null);
    const tab = window.open('', '_blank');
    try {
      const url = await githubStart();
      if (tab) { tab.opener = null; tab.location.href = url; } else window.location.assign(url);
    } catch (e) {
      tab?.close();
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const source = info.provider === 'github' || info.provider === 'gitlab' || info.provider === 'bitbucket';
  const server = info.provider === 'mcp';
  return (
    <div className={`ml-8 rounded-2xl border bg-surface p-4 text-sm ${connectedAs ? 'border-success' : 'border-accent/50'}`}>
      <p className="flex items-center gap-2 font-semibold">
        {connectedAs ? <CheckCircle2 size={18} aria-hidden className="text-success" /> : <Link2 size={18} aria-hidden className="text-accent-text" />}
        {connectedAs
          ? (server ? `${info.label} connected as "${connectedAs}"` : `${info.label} connected as @${connectedAs}`)
          : info.status === 'needs_reauth' ? (server ? `Sign in to ${info.label} again` : `Connect ${info.label} again`) : `Connect ${info.label}`}
      </p>
      <p className="mt-1 text-text-secondary">
        {connectedAs
          ? (source ? 'Pick a repository in "Work in" at the top, or tell ARO to go on.' : 'Tell ARO to go on.')
          : [
            info.reason ? `ARO needs your ${info.label} account ${info.reason}.` : '',
            server
              ? (info.auth === 'oauth'
                ? `Sign in to ${info.label} in a new tab and choose which of its tools ARO may use. ARO asks before anything that changes things.`
                : 'No account needed. Choose which of its tools ARO may use.')
              : oneTap
              ? 'GitHub opens in a new tab: choose the repositories ARO may use and tap Install & Authorize, then come back. Nothing to copy or paste.'
              : info.status === 'needs_reauth' ? `${info.label} stopped accepting ARO's key. Connect it again.` : `Opens the form where you connect ${info.label}.`,
          ].filter(Boolean).join(' ')}
      </p>
      {error && <p className="mt-1 text-error">{error}</p>}
      {!connectedAs && (
        <button className="btn-primary mt-3 inline-flex items-center gap-2" disabled={busy} onClick={connect}>
          <ExternalLink size={16} aria-hidden />{busy ? 'Opening…' : `Connect ${info.label}`}
        </button>
      )}
      {tools && <ToolsDialog startWith={info.catalog} onClose={() => setTools(false)} />}
    </div>
  );
}
