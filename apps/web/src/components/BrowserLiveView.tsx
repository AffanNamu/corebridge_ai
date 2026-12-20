'use client';

import { useState } from 'react';
import { Ban, Check, ChevronDown, CircleAlert, CircleHelp, Globe, Info, Lock, NotebookPen, ScanSearch, ShieldCheck, User, Zap } from 'lucide-react';
import { ACTIVE, type Job, TERMINAL } from '@/lib/api';
import { addressParts, type BrowserFrame, type BrowserLive, controlOwner } from '@/lib/browserTask';
import { BrowserControlBar, BrowserTakeoverPanel, type ControlOp, type UserAction } from './BrowserTakeover';

/** The ARO Browser: a live view of the page ARO is working on in the browser on the user's computer. With `onControl`,
 *  the buttons to take control, pause, hand back or stop; with `onInput`, the page is yours to use while you have control. */
export function BrowserLiveView({ job, live, onControl, onInput, busy = false }: {
  job: Job; live: BrowserLive; onControl?: (op: ControlOp) => void; onInput?: (actions: UserAction[]) => Promise<BrowserFrame>; busy?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const { secure, host, rest } = addressParts(live.url);
  const active = ACTIVE.has(job.state);
  const finished = TERMINAL.has(job.state);
  const owner = controlOwner(job);
  const badge = !finished && owner === 'user' ? { text: 'You have control', cls: 'text-accent-text bg-accent/15', dot: 'bg-accent' }
    : !finished && owner === 'paused' ? { text: 'Paused', cls: 'text-warning bg-warning/15', dot: 'bg-warning' }
    : job.state === 'completed' ? { text: 'Done', cls: 'text-success bg-success/15', dot: 'bg-success' }
    : job.state === 'failed' ? { text: 'Stopped', cls: 'text-error bg-error/15', dot: 'bg-error' }
    : job.state === 'cancelled' ? { text: 'Cancelled', cls: 'text-text-muted bg-border/60', dot: 'bg-text-muted' }
    : job.state === 'waiting_for_user_approval' ? { text: 'Your turn', cls: 'text-warning bg-warning/15', dot: 'bg-warning' }
    : { text: 'Live', cls: 'text-success bg-success/15', dot: 'bg-success' };
  const last = live.steps.at(-1);
  return (
    <div data-testid="browser-live" className="mt-3 overflow-hidden rounded-[22px] border border-border/80 bg-canvas-alt shadow-card">
      <div className="flex items-center gap-2 px-3 pt-2.5">
        <div className="flex min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-2 rounded-full bg-surface py-1.5 pl-1.5 pr-3">
            <span className="grid size-5 shrink-0 place-items-center rounded-full bg-brand text-on-accent"><Globe size={12} aria-hidden /></span>
            <span className="truncate text-[13px] font-semibold text-text-primary">{live.title || host || 'New page'}</span>
          </div>
        </div>
        <span data-testid="browser-badge" className={`flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-bold ${badge.cls}`}>
          <span className="relative flex size-2">
            {active && <span className={`absolute inline-flex size-full animate-ping rounded-full opacity-70 ${badge.dot}`} />}
            <span className={`relative inline-flex size-2 rounded-full ${badge.dot}`} />
          </span>
          {badge.text}
        </span>
      </div>
      <div className="px-3 pt-2">
        <div data-testid="browser-address" className="flex h-9 items-center gap-2 rounded-full border border-border/60 bg-surface px-3 text-[13px]">
          {secure ? <Lock size={13} aria-label="Secure" className="shrink-0 text-success" /> : <Info size={13} aria-label="Not secure" className="shrink-0 text-text-muted" />}
          <span className="truncate"><span className="font-semibold text-text-primary">{host}</span><span className="text-text-muted">{rest}</span></span>
        </div>
      </div>
      {!finished && owner === 'user' && onInput ? <BrowserTakeoverPanel key={job.id} onInput={onInput} /> : (
      <div className="px-2.5 pt-2.5">
        <div className="relative aspect-[4/3.4] overflow-hidden rounded-2xl sm:aspect-[16/10]">
          {live.hidden ? (
            <Placeholder Icon={ShieldCheck} title="Hidden on sign-in and payment pages" text="What you type there stays on your computer. ARO never types passwords or card numbers." />
          ) : live.frameUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img key={live.frameAt} src={live.frameUrl} alt={`The page ARO is on: ${live.title || host}`} className="absolute inset-0 size-full object-cover object-top animate-[aro-fade_.35s_ease-out]" />
          ) : (
            <Placeholder Icon={ScanSearch} title="Opening the page…" text="The live view appears after ARO reads the page." />
          )}
          {last && !live.hidden && (
            <div data-testid="browser-activity" className="absolute bottom-2.5 left-2.5 right-2.5 flex">
              <div className="flex min-w-0 items-center gap-2 rounded-full border border-border/60 bg-surface/80 py-1.5 pl-1.5 pr-3 shadow-card backdrop-blur-xl">
                <span className="rounded-full bg-brand px-2 py-0.5 text-[10.5px] font-extrabold tracking-wider text-on-accent">ARO</span>
                <span className="truncate text-[13px] font-semibold text-text-primary">{last.what}</span>
              </div>
            </div>
          )}
        </div>
      </div>
      )}
      {!finished && onControl && <BrowserControlBar owner={owner} takeover={live.takeover} busy={busy} onControl={onControl} />}
      <button type="button" disabled={!live.steps.length} onClick={() => setOpen((o) => !o)}
        className="flex w-full items-center gap-3 px-3.5 py-2.5 text-left text-[13px] font-semibold text-text-secondary">
        <span className="flex min-w-0 flex-1 flex-wrap gap-x-3.5 gap-y-1">
          <span className="flex items-center gap-1"><Zap size={14} aria-hidden className="text-text-muted" />Step {live.step}</span>
          {live.fieldsFilled > 0 && <span className="flex items-center gap-1"><NotebookPen size={14} aria-hidden className="text-text-muted" />{live.fieldsFilled} {live.fieldsFilled === 1 ? 'field' : 'fields'} filled</span>}
        </span>
        {live.steps.length > 0 && <span className="flex items-center text-accent-text">{open ? 'Hide steps' : 'Steps'}<ChevronDown size={16} aria-hidden className={open ? 'rotate-180 transition' : 'transition'} /></span>}
      </button>
      {open && (
        <ul className="space-y-1.5 px-3.5 pb-3 text-[13px]">
          {[...live.steps].reverse().slice(0, 12).map((s, i) => <StepRow key={`${i}-${s.what}`} {...s} />)}
        </ul>
      )}
    </div>
  );
}

function Placeholder({ Icon, title, text }: { Icon: typeof Globe; title: string; text: string }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-gradient-to-br from-accent/10 to-accent-alt/10 p-5 text-center">
      <span className="mb-1 grid size-11 place-items-center rounded-full bg-accent/15 text-accent-text"><Icon size={22} aria-hidden /></span>
      <div className="text-sm font-bold text-text-primary">{title}</div>
      <div className="max-w-xs text-[13px] text-text-secondary">{text}</div>
    </div>
  );
}

function StepRow({ what, result }: { what: string; result: string }) {
  const [Icon, cls, label] = ({
    done: [Check, 'text-success', ''],
    by_you: [User, 'text-accent-text', 'by you'],
    declined: [Ban, 'text-text-muted', 'you said no'],
    refused: [Ban, 'text-text-muted', 'not allowed'],
    unknown: [CircleHelp, 'text-warning', 'not sure it happened'],
  } as Record<string, [typeof Check, string, string]>)[result] ?? [CircleAlert, 'text-error', 'failed'];
  return (
    <li className="flex items-start gap-2">
      <Icon size={15} aria-hidden className={`mt-0.5 shrink-0 ${cls}`} />
      <span className="flex-1 text-text-primary">{what}</span>
      {label && <span className={`text-xs ${cls}`}>{label}</span>}
    </li>
  );
}
