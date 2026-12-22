'use client';

import { confirm } from '@/lib/pidgin';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SiteRules } from './SiteRules';
import { type Computer, listComputers, type Pairing, pairStart, removeComputer, serversOf } from '@/lib/bridge';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const BLENDER_STEPS = [
  'Install Blender 3.6 or newer (blender.org) and Node.js 18 or newer (nodejs.org).',
  'Install uv (docs.astral.sh/uv), which runs the Blender tool server.',
  'In Blender: Edit → Preferences → Add-ons → Install, pick addon.py from github.com/ahujasid/blender-mcp, and turn it on.',
  'In Blender’s 3D view, press N, open the BlenderMCP tab and click “Connect to Claude” (it lets ARO Bridge talk to Blender).',
  'Connect your computer (below), then on that computer run: node aro-bridge.mjs add blender',
  'Start the bridge and leave it open while you work: node aro-bridge.mjs',
];

const BROWSER_STEPS = [
  'Install Google Chrome and Node.js 18 or newer.',
  'Connect your computer (below), then on that computer run: node aro-bridge.mjs add browser',
  'Start the bridge: node aro-bridge.mjs. A Chrome window opens when ARO first uses it; you can watch it and take over at any time.',
  'Files ARO may upload: name a file from your ARO Library in your message, or put it in the “ARO Browser Files” folder in your home folder.',
  'To stay signed in to sites between starts, add it with: node aro-bridge.mjs add browser --keep-sign-ins. You sign in yourself in the window; the sign-ins stay on that computer and ARO never receives them. Delete them with: node aro-bridge.mjs forget-sign-ins',
];
const BROWSER_RULES = 'ARO asks before opening a new site, sending a form, uploading a file or ticking a declaration, and never sends a form twice. '
  + 'It never types card, bank or password details and never tries to pass a human check: those are yours to do in the window.';

const DESKTOP_STEPS = [
  'Install and start NVIDIA’s open-source NOCA computer controller on your computer (github.com/NVIDIA/NOCA, controllers folder). It needs a certificate and a token file: follow ARO’s desktop guide (docs/DESKTOP.md).',
  'Connect your computer (below), then on that computer run: node aro-bridge.mjs add desktop --token-file <token file> --ca <server certificate>',
  'To let ARO run terminal commands too, also start NOCA’s terminal controller and add --terminal.',
  'Start the bridge: node aro-bridge.mjs. The token stays in its file on your computer; ARO never receives it.',
];
const DESKTOP_RULES = 'ARO asks before its first click or typing in each app, and before every Enter, closing key and terminal command. '
  + 'It never looks at password managers, and never signs in or types passwords or card numbers: you do those steps yourself.';

/** "Create with tools": the user's computers (ARO Bridge), connecting one, and the Blender setup. */
export function ComputersCard() {
  const [computers, setComputers] = useState<Computer[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [windows, setWindows] = useState(() => typeof navigator !== 'undefined' && /Win/.test(navigator.platform));
  const [connected, setConnected] = useState<string | null>(null);
  const before = useRef<Set<string>>(new Set());

  const load = useCallback(async () => {
    try {
      const list = await listComputers();
      setComputers(list);
      setError(null);
      return list;
    } catch (e) {
      setComputers([]);
      setError(message(e));
      return [];
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // While a code is shown, look for the new computer every 3 seconds.
  useEffect(() => {
    if (!pairing) return;
    const timer = setInterval(async () => {
      const fresh = (await load()).find((c) => !before.current.has(c.id));
      if (fresh) {
        setConnected(fresh.name);
        setPairing(null);
      }
    }, 3_000);
    return () => clearInterval(timer);
  }, [pairing, load]);

  const connect = async () => {
    setError(null);
    setConnected(null);
    try {
      before.current = new Set((computers ?? []).map((c) => c.id));
      setPairing(await pairStart());
    } catch (e) {
      setError(message(e));
    }
  };

  const remove = async (c: Computer) => {
    if (!confirm(`Remove ${c.name}? ARO stops using the tools on it.`)) return;
    await removeComputer(c.id).catch((e) => setError(message(e)));
    await load();
  };

  const command = pairing ? (windows ? pairing.commands.windows : pairing.commands.mac_linux) : '';
  return (
    <section className="card mt-4 p-5" aria-labelledby="create-with-tools">
      <h2 id="create-with-tools" className="text-xl font-semibold">Create with tools</h2>
      <p className="mt-1 text-sm text-text-secondary">
        ARO uses your tools to make things: 3D scenes and models in Blender on your computer, and anything else your connected tools can do.
        No GitHub needed, and ARO asks before any step that changes something. Workspaces run in the ARO AI app (Code Studio → Create with tools).
      </p>

      <h3 className="mt-5 font-semibold">Your computers</h3>
      {!computers && <p className="text-sm text-text-muted">Loading…</p>}
      {computers?.length === 0 && <p className="text-sm text-text-muted">No computer connected yet.</p>}
      <ul className="mt-2 space-y-2">
        {computers?.map((c) => (
          <li key={c.id} className="flex items-center gap-3 text-sm">
            <span className={`inline-block h-2.5 w-2.5 rounded-full ${c.online ? 'bg-success' : 'bg-text-muted'}`} aria-hidden />
            <span className="font-medium">{c.name}</span>
            <span className="flex-1 text-text-muted">
              {c.online ? (serversOf(c) ? `Online · ${serversOf(c)}` : 'Online · no tools added yet') : 'Offline · start it with: node aro-bridge.mjs'}
            </span>
            <button className="btn-ghost text-error" onClick={() => remove(c)}>Remove</button>
          </li>
        ))}
      </ul>
      {error && <p className="mt-2 text-sm text-error" role="alert">{error}</p>}
      {connected && <p className="mt-2 text-sm text-success">{connected} is connected. Next, on it: node aro-bridge.mjs add blender, then node aro-bridge.mjs</p>}

      {!pairing && <button className="btn-primary mt-3" onClick={connect}>Connect your computer</button>}
      {pairing && (
        <div className="mt-3 rounded-lg border border-border p-4">
          <p className="text-sm text-text-secondary">
            ARO Bridge is one small file (no installs) that lets ARO use tools on your computer. It only connects out to ARO and only runs the tools you add. Needs Node.js 18 or newer.
          </p>
          <p className="mt-3 text-center font-mono text-3xl font-extrabold tracking-widest">{pairing.code}</p>
          <p className="text-center text-xs text-text-muted">Works once, for 10 minutes</p>
          <div className="mt-3 flex gap-2 text-sm">
            <button className={windows ? 'btn-ghost' : 'btn-primary'} onClick={() => setWindows(false)}>Mac or Linux</button>
            <button className={windows ? 'btn-primary' : 'btn-ghost'} onClick={() => setWindows(true)}>Windows</button>
          </div>
          <p className="mt-3 text-sm text-text-secondary">On that computer, open a terminal{windows ? ' (PowerShell)' : ''} and run:</p>
          <pre className="mt-1 overflow-x-auto whitespace-pre-wrap break-all rounded bg-soft p-3 text-xs">{command}</pre>
          <div className="mt-2 flex items-center gap-3">
            <button className="btn-ghost text-sm" onClick={() => navigator.clipboard?.writeText(command)}>Copy</button>
            <span className="text-sm text-text-muted">Waiting for your computer…</span>
          </div>
        </div>
      )}

      <details className="mt-5">
        <summary className="cursor-pointer font-semibold">Blender (3D): set up</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-text-secondary">
          {BLENDER_STEPS.map((s) => <li key={s}>{s}</li>)}
        </ol>
        <p className="mt-2 text-xs text-text-muted">ARO asks before running anything in Blender. ARO never models people or characters.</p>
      </details>
      <details className="mt-3">
        <summary className="cursor-pointer font-semibold">A browser on your computer</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-text-secondary">
          {BROWSER_STEPS.map((s) => <li key={s}>{s}</li>)}
        </ol>
        <p className="mt-2 text-xs text-text-muted">{BROWSER_RULES}</p>
        <SiteRules />
      </details>
      <details className="mt-3">
        <summary className="cursor-pointer font-semibold">Apps on your computer (preview)</summary>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-text-secondary">
          {DESKTOP_STEPS.map((s) => <li key={s}>{s}</li>)}
        </ol>
        <p className="mt-2 text-xs text-text-muted">{DESKTOP_RULES}</p>
      </details>
      <details className="mt-3">
        <summary className="cursor-pointer font-semibold">Other programs on your computer</summary>
        <p className="mt-2 text-sm text-text-secondary">Any MCP server that runs on your computer works through ARO Bridge. Add it on that computer:</p>
        <pre className="mt-1 overflow-x-auto rounded bg-soft p-3 text-xs">node aro-bridge.mjs add &lt;name&gt; -- &lt;command&gt; [args...]</pre>
      </details>
    </section>
  );
}
