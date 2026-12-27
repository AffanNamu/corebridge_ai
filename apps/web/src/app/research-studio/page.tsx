'use client';

import { alert } from '@/lib/pidgin';
import { takeStudioPrefill } from '@/lib/studio_hint';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { AssetDialog, AssetRow } from '@/components/AssetDialog';
import { PlanCard } from '@/components/PlanCard';
import { Shell } from '@/components/Shell';
import { type Asset, callFn, type Plan } from '@/lib/api';
import { RequireAuth } from '@/lib/auth';
import { Globe, Images, Lightbulb } from 'lucide-react';
import { StudioGlyph } from '@/components/Icons';

export default function ResearchStudioPage() {
  const [question, setQuestion] = useState('');
  // What the user already asked for in the chat (docs/STUDIO_HINTS.md).
  useEffect(() => { const t = takeStudioPrefill(); if (t) setQuestion(t); }, []);
  const [planId, setPlanId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reports, setReports] = useState<Asset[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const [idea, setIdea] = useState('');
  const [ideaPlanId, setIdeaPlanId] = useState<string | null>(null);
  const load = useCallback(() => Promise.all(['Research:', 'Idea check:'].map((query) =>
    callFn<{ assets: Asset[] }>('aro-assets', 'asset_list', { kind: 'document', query, limit: 50 }).then((r) => r.assets).catch(() => [] as Asset[])))
    .then(([a, b]) => setReports([...(a ?? []), ...(b ?? [])].sort((x, y) => y.updated_at.localeCompare(x.updated_at)))), []);
  useEffect(() => { load(); }, [load]);
  const start = async () => {
    if (question.trim().length < 5) return alert('Say what the report should be about.');
    setBusy(true);
    try {
      const r = await callFn<{ plan: Plan }>('aro-jobs', 'job_submit', { engine: 'research.report', title: 'Research and write the report', input: { question: question.trim(), mode: 'deep' } });
      setPlanId(r.plan.id);
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const checkIdea = async () => {
    if (idea.trim().length < 5) return alert('Describe your idea in a few words.');
    setBusy(true);
    try {
      const r = await callFn<{ plan: Plan }>('aro-jobs', 'job_submit', { engine: 'research.report', title: 'Check the idea', input: { question: idea.trim(), mode: 'idea' } });
      setIdeaPlanId(r.plan.id);
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <RequireAuth>
      <Shell>
        <div className="mx-auto max-w-3xl p-6">
          <h1 className="flex items-center gap-3 text-3xl font-bold"><StudioGlyph id="research" size={30} />Research Studio</h1>
          <p className="mt-1 text-text-secondary">Analyze, research and write.</p>
          <div className="mt-5 studio-panel">
            <h2 className="text-lg font-bold">Deep research report</h2>
            <p className="mt-1 text-sm text-text-secondary">ARO searches the web, reads the best sources, searches again for what is still missing, then writes a report with citations, checks its key claims and says what it could not find. It takes several minutes and runs in the background. Free.</p>
            <textarea className="input mt-3 min-h-[90px]" maxLength={2000} placeholder="What should the report be about?" value={question} onChange={(e) => setQuestion(e.target.value)} />
            <div className="mt-3 text-right"><button className="btn-primary" disabled={busy} onClick={start}>▶ Start report</button></div>
            {planId && <PlanCard key={planId} planId={planId} onOpenAsset={(id) => { setOpen(id); load(); }} />}
          </div>
          <div className="card mt-4 p-5">
            <h2 className="flex items-center gap-2 text-lg font-bold"><Lightbulb size={18} aria-hidden className="text-accent-text" />Should I build this?</h2>
            <p className="mt-1 text-sm text-text-secondary">Describe an app, product or business idea. ARO researches the problem, who has it, what already exists and the risks, then gives a verdict (GO, CHECK FIRST or STOP) with sources and cheap experiments to run first. Free.</p>
            <textarea className="input mt-3 min-h-[70px]" maxLength={2000} placeholder='e.g. "A delivery app for small shops in Jalingo, paid per order"' value={idea} onChange={(e) => setIdea(e.target.value)} />
            <div className="mt-3 text-right"><button className="btn-ghost" disabled={busy} onClick={checkIdea}>Check my idea</button></div>
            {ideaPlanId && <PlanCard key={ideaPlanId} planId={ideaPlanId} onOpenAsset={(id) => { setOpen(id); load(); }} />}
          </div>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <Link href="/chat/" className="card p-4 hover:border-accent/60"><Globe size={22} aria-hidden className="text-accent-text" /><div className="font-semibold">Quick answer with sources</div><div className="text-sm text-text-muted">Turn on Web and Verify in chat</div></Link>
            <Link href="/library/" className="card p-4 hover:border-accent/60"><Images size={22} aria-hidden className="text-accent-text" /><div className="font-semibold">Your Library</div><div className="text-sm text-text-muted">Every report is saved there too</div></Link>
          </div>
          <h2 className="mb-3 mt-8 text-xl font-semibold">Your reports and idea checks</h2>
          {reports.length === 0 ? <p className="text-text-muted">No reports yet. Start one above.</p> : <div className="space-y-3">{reports.map((a) => <AssetRow key={a.id} asset={a} onClick={() => setOpen(a.id)} />)}</div>}
        </div>
        {open && <AssetDialog assetId={open} onClose={() => setOpen(null)} onChanged={load} />}
      </Shell>
    </RequireAuth>
  );
}
