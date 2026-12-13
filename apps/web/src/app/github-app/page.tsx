'use client';

// For whoever runs this ARO server (once): creates ARO's GitHub App on GitHub from ARO's manifest, so users get one-tap
// Connect GitHub and @aro without a workflow file. GitHub then shows the app's settings to save as Supabase secrets
// (docs/GITHUB_APP.md). Nothing here is needed by people who use ARO.

import { useEffect, useState } from 'react';
import { functionsUrl } from '@/lib/api';

export default function GitHubAppSetupPage() {
  const [manifest, setManifest] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [org, setOrg] = useState('');
  /** App names are unique on all of GitHub: if "ARO AI" is taken, GitHub says so and another name is needed. */
  const [name, setName] = useState('ARO AI');

  useEffect(() => {
    const t = setTimeout(() => {
      setError(null);
      fetch(`${functionsUrl()}/aro-connect/github/manifest?name=${encodeURIComponent(name.trim() || 'ARO AI')}`)
        .then(async (r) => { if (!r.ok) throw new Error(`The server answered ${r.status}.`); return r.text(); })
        .then(setManifest)
        .catch((e) => setError(e instanceof Error ? e.message : String(e)));
    }, 300);
    return () => clearTimeout(t);
  }, [name]);

  const owner = org.trim().replace(/^@/, '');
  const validOrg = !owner || /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner);
  const action = owner ? `https://github.com/organizations/${encodeURIComponent(owner)}/settings/apps/new` : 'https://github.com/settings/apps/new';

  return (
    <main className="mx-auto max-w-xl space-y-4 px-4 py-10 text-sm">
      <h1 className="text-2xl font-semibold">Set up ARO&apos;s GitHub App</h1>
      <p className="text-text-secondary">
        For the person who runs this ARO server, once. The app lets people connect GitHub with one tap and call <code>@aro</code> in issues and pull
        requests, with no workflow file and no API key in their repositories.
      </p>
      <ol className="list-decimal space-y-1 pl-5 text-text-secondary">
        <li>Sign in to GitHub with the account (or organization owner) that should own the app.</li>
        <li>Press Create below. GitHub shows the app with its name, permissions and webhook filled in: press Create GitHub App.</li>
        <li>GitHub comes back to ARO&apos;s server, which shows the six settings to add as Supabase secrets.</li>
      </ol>
      <label className="block space-y-1">
        <span className="text-text-secondary">App name (unique on GitHub; people see it when they connect)</span>
        <input className="input w-full" value={name} maxLength={34} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="block space-y-1">
        <span className="text-text-secondary">Organization (leave empty for your own account)</span>
        <input className="input w-full" value={org} onChange={(e) => setOrg(e.target.value)} placeholder="my-org" aria-invalid={!validOrg} />
      </label>
      {error && <p className="text-error">Couldn&apos;t load the manifest: {error}</p>}
      <form method="post" action={action}>
        <input type="hidden" name="manifest" value={manifest ?? ''} />
        <button className="btn-primary w-full py-3" disabled={!manifest || !validOrg}>Create the GitHub App on GitHub</button>
      </form>
      <p className="text-xs text-text-muted">
        The settings page GitHub shows afterwards contains the app&apos;s private key and secrets: copy them into Supabase secrets right away and close the page.
      </p>
    </main>
  );
}
