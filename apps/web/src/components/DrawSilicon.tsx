'use client';

import { Cpu, Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { type Asset, callFn, type Plan } from '@/lib/api';
import { PlanCard } from './PlanCard';
import { useTermsGate } from './TermsDialog';

/** A digital design that passed all of its tests can be drawn as silicon (docs/CHIP_LAYOUT.md). */
export const canBeDrawn = (a: Pick<Asset, 'meta'>): boolean => {
  const c = a.meta?.checks as Record<string, unknown> | undefined;
  return c?.kind === 'logic' && c.passed === true;
};

/** The step from tested code to a chip layout. The layout is a new item beside the design. Shown only while it is switched on. */
export function DrawSilicon({ asset, onChanged }: { asset: Asset; onChanged?: () => void }) {
  const { gate, dialog } = useTermsGate();
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [plan, setPlan] = useState<string | null>(null);
  useEffect(() => { callFn<{ engines: { id: string }[] }>('aro-jobs', 'engines').then((r) => setOn(r.engines.some((e) => e.id === 'electronics.chip'))).catch(() => {}); }, []);
  const start = async () => {
    setBusy(true);
    setNote(null);
    try {
      const r = await gate(() => callFn<{ plan: Plan }>('aro-jobs', 'job_submit', { engine: 'electronics.chip', title: 'Draw the silicon', input: { from_assets: [asset.id] }, project_id: asset.project_id ?? undefined }));
      setPlan(r.plan.id);
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const done = useCallback(() => onChanged?.(), [onChanged]);
  if (!on) return null;
  return (
    <section className="mt-4 border-t border-border pt-4" aria-label="Chip layout">
      {dialog}
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1 basis-64">
          <div className="font-semibold">Draw it as silicon</div>
          <p className="text-sm text-text-muted">Cells, wires and layers up to the layout file (GDSII), in the open 130 nm process. About a quarter of an hour.</p>
        </div>
        <button type="button" className="btn-primary" disabled={busy || !!plan} onClick={start}>
          {busy ? <Loader2 size={16} aria-hidden className="motion-safe:animate-spin" /> : <Cpu size={16} aria-hidden />}Draw the silicon
        </button>
      </div>
      {note && <p role="alert" className="mt-2 text-sm text-error">{note}</p>}
      {plan && <PlanCard key={plan} planId={plan} onSettled={done} />}
    </section>
  );
}
