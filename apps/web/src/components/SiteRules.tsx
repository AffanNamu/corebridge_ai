'use client';

import { Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { MoreMenu } from './HistoryView';
import { listSites, removeSite, setSite, SITE_RULE_LABEL, SITE_RULE_MEANING, SITE_RULES, type SiteList, type SiteRule } from '@/lib/bridge';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The site list for the browser ARO uses, on the user's computer or in ARO's cloud. */
export function SiteRules() {
  const [list, setList] = useState<SiteList | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [host, setHost] = useState('');
  const [rule, setRule] = useState<SiteRule>('block');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setList(await listSites());
      setLoadError(null);
    } catch (e) {
      setLoadError(message(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await action();
      await load();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    if (!host.trim()) return setError('Type a website address, like example.com.');
    void run(async () => {
      await setSite(host.trim(), rule);
      setHost('');
    });
  };

  const reason = list?.aro.find((s) => s.reason)?.reason;
  return (
    <div className="mt-3 rounded-lg border border-border p-4">
      <h4 className="font-semibold">Site rules</h4>
      <p className="mt-1 text-sm text-text-secondary">
        Rules for the browser ARO uses, on your computer or in ARO&apos;s cloud. A rule covers the site and its subdomains, and when two
        rules match, the stricter one wins. Sites without a rule: ARO asks before opening them.
      </p>
      <form className="mt-3 space-y-2" onSubmit={add}>
        <label htmlFor="site-host" className="text-sm font-medium">Website</label>
        <input id="site-host" className="input" placeholder="example.com" autoComplete="off" spellCheck={false} value={host}
          disabled={busy} onChange={(e) => setHost(e.target.value)} />
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Rule">
          {SITE_RULES.map((r) => (
            <button key={r} type="button" role="radio" aria-checked={rule === r} disabled={busy} onClick={() => setRule(r)}
              className={`rounded-full border px-3 py-1 text-sm ${rule === r ? 'border-accent bg-accent/15 text-accent-text' : 'border-border text-text-secondary'}`}>
              {SITE_RULE_LABEL[r]}
            </button>
          ))}
        </div>
        <p className="text-sm text-text-secondary">{SITE_RULE_MEANING[rule]}</p>
        <button className="btn-primary" type="submit" disabled={busy}>Add rule</button>
      </form>
      {error && <p className="mt-2 text-sm text-error" role="alert">{error}</p>}
      {!list && !loadError && <p className="mt-3 text-sm text-text-muted">Loading…</p>}
      {loadError && <p className="mt-3 text-sm text-error">{loadError} <button className="btn-ghost" onClick={() => void load()}>Try again</button></p>}
      {list && (
        <>
          <div className="mt-4 flex items-baseline justify-between">
            <h5 className="font-semibold">Your rules</h5>
            <span className="text-xs text-text-muted">{list.mine.length} of {list.max}</span>
          </div>
          {list.mine.length === 0 && <p className="text-sm text-text-muted">No rules yet.</p>}
          <ul className="mt-1 space-y-2">
            {list.mine.map((s) => (
              <li key={s.host} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="min-w-0 flex-1 break-all font-medium" title={SITE_RULE_MEANING[s.rule]}>{s.host}</span>
                <select className="input w-auto py-1 text-sm" aria-label={`Rule for ${s.host}`} value={s.rule} disabled={busy}
                  onChange={(e) => void run(() => setSite(s.host, e.target.value as SiteRule))}>
                  {SITE_RULES.map((r) => <option key={r} value={r}>{SITE_RULE_LABEL[r]}</option>)}
                </select>
                <MoreMenu label={`More for ${s.host}`} disabled={busy} items={[{ label: 'Remove', icon: Trash2, danger: true, onClick: () => void run(() => removeSite(s.host)) }]} />
              </li>
            ))}
          </ul>
          <details className="mt-4">
            <summary className="cursor-pointer font-semibold">ARO&apos;s list ({list.aro.length} sites)</summary>
            <p className="mt-1 text-sm text-text-secondary">{reason} You can make these stricter, not looser.</p>
            <ul className="mt-2 flex flex-wrap gap-2">
              {list.aro.map((s) => (
                <li key={s.host} className="rounded-full bg-soft px-3 py-1 text-xs">{s.host} · {SITE_RULE_LABEL[s.rule]}</li>
              ))}
            </ul>
          </details>
        </>
      )}
    </div>
  );
}
