'use client';

import { useCallback, useEffect, useState } from 'react';
import { Check } from 'lucide-react';
import { AssetDialog } from '@/components/AssetDialog';
import { CircuitPictures } from '@/components/electronics/CircuitPictures';
import { StudioGlyph } from '@/components/Icons';
import { PlanCard } from '@/components/PlanCard';
import { Shell } from '@/components/Shell';
import { type Asset, callFn, type Plan } from '@/lib/api';
import { RequireAuth } from '@/lib/auth';
import { DESIGN_KINDS, type DesignKind, MAX_BRIEF, type Seen } from '@/lib/electronics';
import { electronicsSummary, hasThumbnail } from '@/lib/office';
import { alert } from '@/lib/pidgin';
import { takeStudioPrefill } from '@/lib/studio_hint';

export default function ElectronicsStudioPage() {
  const [kind, setKind] = useState<DesignKind>('circuit');
  const [brief, setBrief] = useState('');
  const [planId, setPlanId] = useState<string | null>(null);
  const [seen, setSeen] = useState<Seen | null>(null);
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  /** null: not known yet. */
  const [ready, setReady] = useState<boolean | null>(null);
  const [designs, setDesigns] = useState<Asset[] | null>(null);
  const [sheets, setSheets] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(null);
  const of = DESIGN_KINDS[kind];

  const load = useCallback(() => callFn<{ assets: Asset[] }>('aro-assets', 'asset_list', { kind: 'text', limit: 100 }).then((r) => {
    const mine = r.assets.filter((a) => electronicsSummary(a));
    setDesigns(mine);
    const ids = mine.filter(hasThumbnail).map((a) => a.id).slice(0, 50);
    if (ids.length) callFn<{ posters: Record<string, string> }>('aro-assets', 'poster_urls', { ids }).then((p) => setSheets(p.posters)).catch(() => {});
  }).catch(() => setDesigns([])), []);
  useEffect(() => {
    const t = takeStudioPrefill();
    if (t) setBrief(t);
    load();
    callFn<{ engines: { id: string }[] }>('aro-jobs', 'engines').then((r) => setReady(r.engines.some((e) => e.id === 'electronics.design'))).catch(() => {});
  }, [load]);

  const start = async () => {
    const text = brief.trim();
    if (text.length < 10) return alert('Say in a sentence or two what it should do.');
    setBusy(true);
    try {
      const r = await callFn<{ plan: Plan }>('aro-jobs', 'job_submit', { engine: 'electronics.design', title: kind === 'logic' ? 'Design and test the chip' : 'Design and test the circuit', input: { brief: text, kind, ...(seen ? { seen } : {}) } });
      setPlanId(r.plan.id);
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <RequireAuth>
      <Shell>
        <div className="mx-auto max-w-5xl p-6">
          <h1 className="flex items-center gap-3 text-3xl font-bold"><StudioGlyph id="electronics" size={30} />Electronics Studio</h1>
          <p className="mt-1 text-text-secondary">Circuits and chips, tested with real engineering tools.</p>

          <div className="mt-5 grid gap-4 lg:grid-cols-[1.6fr_1fr]">
            <section className="studio-panel" aria-label="New design">
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Kind of design">
                {(Object.keys(DESIGN_KINDS) as DesignKind[]).map((k) => (
                  <button key={k} type="button" role="radio" aria-checked={kind === k} className={kind === k ? 'chip-on' : 'chip'} onClick={() => setKind(k)}>{DESIGN_KINDS[k].label}</button>
                ))}
              </div>
              <textarea className="input mt-3 min-h-[130px]" maxLength={MAX_BRIEF} aria-label="Brief" placeholder={of.hint} value={brief} onChange={(e) => setBrief(e.target.value)} />
              <CircuitPictures
                words={brief} seen={seen} onSeen={setSeen} onBusy={setReading} onWords={(t) => setBrief((b) => [b.trim(), t].filter(Boolean).join('\n').slice(0, MAX_BRIEF))}
                onRead={(r) => { if (r.design) setKind(r.design); if (r.brief) setBrief((b) => b.trim() || r.brief); }}
              />
              <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                <span className="text-text-muted">Examples:</span>
                {of.examples.map(([name, text]) => <button key={name} type="button" className="text-accent-text underline-offset-2 hover:underline" onClick={() => setBrief(text)}>{name}</button>)}
              </div>
              <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-text-muted">{ready === false ? 'Not switched on yet. ARO already answers electronics questions in the chat.' : 'Runs in the background. A larger design takes longer.'}</p>
                <button className="btn-primary" disabled={busy || reading || ready === false} onClick={start}>Design and test</button>
              </div>
              {planId && <PlanCard key={planId} planId={planId} onOpenAsset={(id) => { setOpen(id); load(); }} />}
            </section>

            <section className="card p-5">
              <h2 className="font-semibold">What is tested</h2>
              <ul className="mt-3 space-y-3">
                {of.checks.map(([what, how]) => (
                  <li key={what} className="flex gap-2.5 text-sm">
                    <Check size={16} aria-hidden className="mt-0.5 shrink-0 text-accent-text" />
                    <span><span className="font-medium">{what}</span><span className="block text-text-secondary">{how}</span></span>
                  </li>
                ))}
              </ul>
              <p className="mt-4 border-t border-border pt-3 text-sm text-text-muted">Tested in software, never built. Have an engineer review it before you make it.</p>
            </section>
          </div>

          <h2 className="mb-3 mt-8 text-xl font-semibold">Your designs</h2>
          {designs === null ? <p className="text-text-muted">Loading…</p> : designs.length === 0 ? <p className="text-text-muted">No designs yet. Start one above.</p> : (
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {designs.map((a) => (
                <button key={a.id} type="button" onClick={() => setOpen(a.id)} className="card overflow-hidden text-start hover:border-accent/60">
                  <span className="flex aspect-[3/2] items-center justify-center border-b border-border bg-white">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {sheets[a.id] ? <img src={sheets[a.id]} alt="" className="h-full w-full object-contain" /> : <StudioGlyph id="electronics" size={32} />}
                  </span>
                  <span className="block p-3"><span className="block truncate font-medium">{a.title}</span><span className="mt-0.5 block text-sm text-text-muted">{electronicsSummary(a)}</span></span>
                </button>
              ))}
            </div>
          )}
        </div>
        {open && <AssetDialog assetId={open} onClose={() => setOpen(null)} onChanged={load} />}
      </Shell>
    </RequireAuth>
  );
}
