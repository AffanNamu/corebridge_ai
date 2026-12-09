'use client';

import { CheckCircle2, ChevronDown, Circle, CircleDot, ListChecks, MinusCircle } from 'lucide-react';

export interface PlanStep { title: string; status: string; files?: string[]; risk?: string }
export interface Plan {
  goal: string;
  steps: PlanStep[];
  complexity?: string;
  requirements?: string[];
  testing?: string;
  risks?: { risk: string; level?: string; mitigation: string }[];
  successCriteria?: string[];
}

/** The plan from ARO's state (or a `plan` event); null when there is none. */
export function planFrom(raw: unknown): Plan | null {
  if (!raw || typeof raw !== 'object') return null;
  const p = raw as Record<string, unknown>;
  const strings = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
  const steps = (Array.isArray(p.steps) ? p.steps : [])
    .filter((s): s is Record<string, unknown> => !!s && typeof s === 'object')
    .map((s) => ({ title: String(s.title ?? ''), status: String(s.status ?? 'pending'), files: strings(s.files), risk: typeof s.risk === 'string' ? s.risk : undefined }))
    .filter((s) => s.title);
  if (!steps.length) return null;
  return {
    goal: String(p.goal ?? ''),
    steps,
    complexity: typeof p.complexity === 'string' ? p.complexity : undefined,
    requirements: strings(p.requirements),
    testing: typeof p.testing === 'string' ? p.testing : undefined,
    risks: (Array.isArray(p.risks) ? p.risks : [])
      .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
      .map((r) => ({ risk: String(r.risk ?? ''), level: typeof r.level === 'string' ? r.level : undefined, mitigation: String(r.mitigation ?? '') })),
    successCriteria: strings(p.successCriteria),
  };
}

function StepIcon({ status }: { status: string }) {
  if (status === 'done') return <CheckCircle2 size={16} aria-label="Done" className="mt-0.5 shrink-0 text-success" />;
  if (status === 'in_progress') return <CircleDot size={16} aria-label="In progress" className="mt-0.5 shrink-0 animate-pulse text-accent-text" />;
  if (status === 'skipped') return <MinusCircle size={16} aria-label="Skipped" className="mt-0.5 shrink-0 text-text-muted" />;
  return <Circle size={16} aria-label="To do" className="mt-0.5 shrink-0 text-text-muted" />;
}

/** ARO's plan as a card above the chat: goal, size, steps with status icons, and the details for larger plans. */
export function AgentPlanCard({ plan, open }: { plan: Plan; open?: boolean }) {
  const done = plan.steps.filter((s) => s.status === 'done').length;
  const extras: [string, string[]][] = [
    ['Requirements', plan.requirements ?? []],
    ['Risks', (plan.risks ?? []).map((r) => `${r.level ? `${r.level.toUpperCase()}: ` : ''}${r.risk} → ${r.mitigation}`)],
    ['Testing', plan.testing ? [plan.testing] : []],
    ['Done when', plan.successCriteria ?? []],
  ];
  return (
    <details key={String(open)} open={open} className="group rounded-card border border-accent/30 bg-surface">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-3">
        <ListChecks size={18} aria-hidden className="shrink-0 text-accent-text" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">Plan · {done}/{plan.steps.length} done{plan.complexity ? ` · ${plan.complexity}` : ''}</span>
          <span className="block truncate text-xs text-text-muted">{plan.goal}</span>
        </span>
        <ChevronDown size={16} aria-hidden className="shrink-0 text-text-muted transition-transform group-open:rotate-180" />
      </summary>
      <div className="space-y-2 px-4 pb-4">
        <ol className="space-y-1.5">
          {plan.steps.map((s, i) => (
            <li key={i} className="flex gap-2 text-sm">
              <StepIcon status={s.status} />
              <span className="min-w-0 flex-1">
                <span className={s.status === 'done' ? 'text-text-muted' : s.status === 'skipped' ? 'text-text-muted line-through' : ''}>{s.title}</span>
                {!!s.files?.length && <span className="block truncate font-mono text-xs text-text-muted">{s.files.join(', ')}</span>}
              </span>
              {(s.risk === 'high' || s.risk === 'medium') && (
                <span className={`shrink-0 self-start rounded-full px-2 py-0.5 text-xs font-semibold ${s.risk === 'high' ? 'bg-error/15 text-error' : 'bg-warning/15 text-warning'}`}>{s.risk} risk</span>
              )}
            </li>
          ))}
        </ol>
        {extras.filter(([, items]) => items.length).map(([title, items]) => (
          <div key={title}>
            <div className="text-xs font-semibold text-text-secondary">{title}</div>
            <ul className="list-disc pl-5 text-xs">{items.map((x) => <li key={x}>{x}</li>)}</ul>
          </div>
        ))}
      </div>
    </details>
  );
}
