'use client';

import { alert } from '@/lib/pidgin';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ACTIVE, callFn, type Job, type Plan, TERMINAL } from '@/lib/api';
import { browserCountry } from '@/lib/model3d';
import { ChatResult } from './ChatResult';
import { ImagePlanView, isImagePlan } from './ImagePlan';
import { JobStateGlyph } from './Icons';
import { Lock, Sparkles } from 'lucide-react';
import { useTermsGate } from './TermsDialog';
import { BrowserWaitCard } from './BrowserWaitCard';
import { browserLiveOf, browserWaitOf } from '@/lib/browserTask';
import { BrowserLiveView } from './BrowserLiveView';
import { OpportunityList } from './OpportunityList';
import type { ControlOp, UserAction } from './BrowserTakeover';
import type { BrowserFrame } from '@/lib/browserTask';


/** A plan ARO proposed (an ```aro-plan block): approve it, watch it run; finished results show here with Download.
 *  In chat (`inChat`), an image plan shows only the pictures: a placeholder while each is made, then the picture. */
export function PlanCard({ planId, onOpenAsset, onAnswerInChat, inChat = false, kind, onSend, onSettled }: {
  planId: string; onOpenAsset?: (assetId: string) => void; onAnswerInChat?: () => void; inChat?: boolean; kind?: string;
  /** Sends a chat message (Apply on a found opportunity); without it there is no Apply button. */
  onSend?: (text: string) => void;
  /** Called once when every job has ended while this card was watching. */
  onSettled?: (plan: Plan) => void;
}) {
  const [plan, setPlan] = useState<Plan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const started = useRef(Date.now());

  const load = useCallback(async () => {
    try {
      setPlan((await callFn<{ plan: Plan }>('aro-jobs', 'plan_get', { plan_id: planId })).plan);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [planId]);

  useEffect(() => { load(); }, [load]);
  const running = !!plan && plan.jobs.some((j) => !TERMINAL.has(j.state) && j.state !== 'waiting_for_user_approval');
  const ran = useRef(false);
  useEffect(() => {
    if (running) ran.current = true;
    else if (plan && ran.current && plan.jobs.every((j) => TERMINAL.has(j.state))) { ran.current = false; onSettled?.(plan); }
  }, [running, plan, onSettled]);
  const waiting = !!plan && plan.jobs.some((j) => browserWaitOf(j));
  useEffect(() => {
    if (!running) return;
    const slow = Date.now() - started.current > 120_000;
    const t = setTimeout(load, slow ? 8000 : 3000);
    return () => clearTimeout(t);
  }, [running, plan, load]);

  const { gate, dialog } = useTermsGate();
  const act = async (action: 'plan_approve' | 'plan_cancel') => {
    setBusy(true);
    try {
      setPlan((await gate(() => callFn<{ plan: Plan }>('aro-jobs', action, { plan_id: planId, ...(browserCountry() ? { country: browserCountry() } : {}) }))).plan);
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const reply = async (job: Job, r: Record<string, unknown>) => {
    setBusy(true);
    try {
      await callFn('aro-jobs', 'job_reply', { id: job.id, reply: r });
      await load();
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  /** Take control of a browser task's page, hand it back, pause, carry on or stop it. */
  const control = async (job: Job, op: ControlOp) => {
    setBusy(true);
    try {
      if (op === 'cancel') await callFn('aro-jobs', 'job_cancel', { id: job.id });
      else await callFn('aro-jobs', 'browser_control', { id: job.id, op });
      await load();
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const input = async (job: Job, actions: UserAction[]): Promise<BrowserFrame> => {
    const out = await callFn<{ frame: { mime: string; data: string }; url?: string; title?: string }>('aro-jobs', 'browser_input', { id: job.id, actions });
    return { ...out.frame, url: out.url, title: out.title };
  };

  const pictures = inChat && (plan ? isImagePlan(plan) : kind === 'image' && !error);
  if (pictures) {
    return <>{dialog}<ImagePlanView plan={plan} busy={busy} onApprove={() => act('plan_approve')} onCancel={() => act('plan_cancel')} onOpenAsset={onOpenAsset} /></>;
  }
  if (!plan) {
    return <div className="card my-2 p-4 text-sm text-text-secondary">{error ? `Couldn't load the plan: ${error}` : 'Loading the plan…'}</div>;
  }
  const progress = plan.jobs.length ? plan.jobs.reduce((s, j) => s + (j.state === 'completed' ? 1 : j.progress), 0) / plan.jobs.length : 0;
  const headline = plan.state === 'proposed' ? 'Plan · waiting for your approval'
    : plan.jobs.every((j) => j.state === 'cancelled') ? 'Plan · cancelled'
    : running ? `Working in the background · ${Math.round(progress * 100)}%`
    : plan.jobs.some((j) => j.state === 'failed') ? 'Plan · finished with a problem' : 'Plan · done';
  const status = (j: Job) => (j.state === 'failed' ? j.error_message ?? 'Failed' : ACTIVE.has(j.state) && j.stage ? j.stage : j.state === 'completed' ? 'Done' : j.stage || j.state);

  return (
    <div className="my-2 rounded-card border border-accent/40 bg-gradient-to-r from-accent/10 to-surface p-4">
      {dialog}
      <div className="flex items-center gap-2 text-xs font-semibold text-text-secondary">
        <Sparkles size={14} aria-hidden className="text-accent-text" /><span className="flex-1">{headline}</span>
        <span className="text-text-muted">{plan.total_credits === 0 ? 'Free' : `${plan.total_credits} credits`}</span>
      </div>
      <div className="mt-1 font-bold text-text-primary">{plan.title}</div>
      {plan.summary && <p className="mt-1 text-sm text-text-secondary">{plan.summary}</p>}
      {running && <div className="mt-3 h-1.5 overflow-hidden rounded bg-border"><div className="h-full bg-button" style={{ width: `${Math.max(2, progress * 100)}%` }} /></div>}
      <ul className="mt-2 space-y-2">
        {plan.jobs.map((j) => (
          <li key={j.id} className="flex items-start gap-3 text-sm">
            <span className="flex w-5 justify-center pt-0.5"><JobStateGlyph state={j.state} /></span>
            <div className="flex-1">
              <div className="text-text-primary">{j.title}</div>
              {j.state !== 'waiting_for_user_approval'
                ? <div className={j.state === 'failed' ? 'text-error' : 'text-text-muted'}>{status(j)}</div>
                : browserWaitOf(j) && <div className="text-warning">Waiting for you · step {String(j.output?.step ?? '')}</div>}
            </div>
          </li>
        ))}
        {plan.jobs.map((j) => {
          const l = browserLiveOf(j);
          return l ? <li key={`live-${j.id}`}><BrowserLiveView job={j} live={l} busy={busy} onControl={(op) => control(j, op)} onInput={(a) => input(j, a)} /></li> : null;
        })}
        {plan.jobs.map((j) => {
          const w = browserWaitOf(j);
          // The take-over bar answers these.
          return w && w.kind !== 'control' && w.kind !== 'paused' ? <li key={`wait-${w.key}`}><BrowserWaitCard job={j} wait={w} busy={busy} onReply={(r) => reply(j, r)} /></li> : null;
        })}
        {plan.notes.map((n) => <li key={n} className="flex gap-3 text-sm italic text-text-muted"><Lock size={14} aria-hidden className="mt-0.5 w-5 shrink-0" />{n}</li>)}
      </ul>
      {plan.jobs.filter((j) => j.state === 'completed').map((j) => <OpportunityList key={`opps-${j.id}`} job={j} onApply={onSend} />)}
      {plan.jobs.filter((j) => j.state === 'completed' && j.asset_id).map((j) => <ChatResult key={j.id} assetId={j.asset_id!} onOpen={onOpenAsset} />)}
      {plan.state === 'proposed' && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button className="btn-primary" disabled={busy} onClick={() => act('plan_approve')}>▶ Approve</button>
          <button className="btn-ghost" disabled={busy} onClick={() => act('plan_cancel')}>Cancel</button>
          {onAnswerInChat && <button className="btn text-text-secondary" disabled={busy} onClick={async () => { await act('plan_cancel'); onAnswerInChat(); }}>Answer in chat instead</button>}
        </div>
      )}
      {(running || waiting) && <div className="mt-2 text-right"><button className="text-sm text-text-secondary" disabled={busy} onClick={() => act('plan_cancel')}>Cancel</button></div>}
    </div>
  );
}
