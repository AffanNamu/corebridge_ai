'use client';

import { AlertTriangle, Send } from 'lucide-react';
import type { Job } from '@/lib/api';

/** One opportunity a "find me grants…" job found (stage 9). Links come only from pages the search returned. */
export interface Opportunity {
  title: string; organisation: string; url: string; deadline: string;
  status: 'open' | 'upcoming' | 'closed' | 'uncertain'; location: string; summary: string; eligibility: string; warning: string;
}

const s = (v: unknown) => (typeof v === 'string' ? v : '');

/** A finished "find opportunities" job's shortlist; empty for any other job. */
export function opportunitiesOf(job: Job): Opportunity[] {
  if (job.engine !== 'research.report' || job.output?.mode !== 'opportunities' || !Array.isArray(job.output?.opportunities)) return [];
  return (job.output.opportunities as Record<string, unknown>[])
    .map((o) => ({
      title: s(o.title), organisation: s(o.organisation), url: s(o.url), deadline: s(o.deadline),
      status: (['open', 'upcoming', 'closed', 'uncertain'] as const).find((x) => x === o.status) ?? 'uncertain',
      location: s(o.location), summary: s(o.summary), eligibility: s(o.eligibility), warning: s(o.warning),
    }))
    .filter((o) => o.title && /^https?:\/\//.test(o.url));
}

/** What Apply sends in chat: ARO answers with a browser task plan for this link, which the user approves. */
export function applyMessage(o: Opportunity, kind: string): string {
  const what = kind === 'funding' ? 'this funding opportunity' : kind === 'job' ? 'this job' : 'this opportunity';
  return `Apply for ${what} using my profile: "${o.title}"${o.organisation ? ` (${o.organisation})` : ''} at ${o.url}`;
}

const LABEL = { open: 'Open', upcoming: 'Opens later', closed: 'Closed', uncertain: 'Status not stated' };
const TONE = { open: 'border-success/60 text-success', upcoming: 'border-warning/60 text-warning', closed: 'border-border text-text-muted', uncertain: 'border-warning/60 text-warning' };

const host = (u: string) => { try { return new URL(u).hostname; } catch { return u; } };

/** The shortlist, each with status, deadline and link; Apply (in chat only) asks ARO to apply. Closed calls have no Apply. */
export function OpportunityList({ job, onApply }: { job: Job; onApply?: (message: string) => void }) {
  const items = opportunitiesOf(job);
  if (!items.length) return null;
  const kind = s(job.output?.kind) || 'any';
  return (
    <div data-testid="opportunities" className="mt-3 space-y-2">
      {items.map((o, i) => (
        <div key={`${o.url}-${i}`} data-testid={`opportunity-${i}`} className="rounded-md border border-border bg-canvas p-3 text-sm">
          <div className="font-semibold text-text-primary">{o.title}</div>
          {o.organisation && <div className="text-text-secondary">{o.organisation}</div>}
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs font-semibold">
            <span className={`rounded-full border px-2 py-0.5 ${TONE[o.status]}`}>{LABEL[o.status]}</span>
            {o.deadline && <span className="rounded-full border border-border px-2 py-0.5 text-text-secondary">Deadline {o.deadline}</span>}
            {o.location && <span className="rounded-full border border-border px-2 py-0.5 text-text-secondary">{o.location}</span>}
          </div>
          {o.summary && <p className="mt-1.5 text-text-secondary">{o.summary}</p>}
          {o.eligibility && <p className="mt-1 text-xs text-text-muted">Who can apply: {o.eligibility}</p>}
          {o.warning && (
            <p className="mt-1.5 flex gap-1.5 text-xs text-warning"><AlertTriangle size={14} aria-hidden className="mt-0.5 shrink-0" />{o.warning}</p>
          )}
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {onApply && o.status !== 'closed' && (
              <button className="btn-primary inline-flex items-center gap-1.5" data-testid={`opportunity-apply-${i}`} onClick={() => onApply(applyMessage(o, kind))}>
                <Send size={14} aria-hidden />Apply
              </button>
            )}
            <a href={o.url} target="_blank" rel="noreferrer noopener" className="text-xs text-accent-text underline">{host(o.url)}</a>
          </div>
        </div>
      ))}
      <p className="text-xs text-text-muted">Check the details on the official page before applying. Nothing here guarantees that you are eligible or will be accepted.</p>
    </div>
  );
}
