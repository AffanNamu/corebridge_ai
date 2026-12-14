'use client';

// ARO Code's Environment step (the agent's `environment` event, docs/ARO_ENVIRONMENTS.md 3): the sandbox machine, what
// the project needs (read from its files) and the tools installed from ARO's catalogue, each checked against the
// vendor's SHA-256. Same content as the app's EnvironmentCard.

import { AlertCircle, BadgeCheck, CheckCircle2, Cpu, MinusCircle, Wrench } from 'lucide-react';
import type { Step } from '@/lib/code';

type Rec = Record<string, unknown>;

export interface EnvironmentData {
  environment?: Rec;
  needs: Rec[];
  installs: Rec[];
  tools: Rec[];
}

const list = (v: unknown): Rec[] => (Array.isArray(v) ? v.filter((x): x is Rec => !!x && typeof x === 'object') : []);

export function environmentFrom(e: Rec): EnvironmentData {
  return {
    environment: e.environment && typeof e.environment === 'object' ? (e.environment as Rec) : undefined,
    needs: list(e.needs), installs: list(e.installs), tools: list(e.tools),
  };
}

const toolName = (i: Rec) => `${i.name ?? i.id} ${i.version ?? ''}`.trim();

export function environmentSummary(d: EnvironmentData): string {
  if (d.installs.length) {
    const ok = d.installs.filter((i) => i.status !== 'failed').map(toolName);
    const failed = d.installs.filter((i) => i.status === 'failed').map(toolName);
    return [ok.length ? `Installed ${ok.join(', ')}` : '', failed.length ? `Couldn't install ${failed.join(', ')}` : ''].filter(Boolean).join(' · ');
  }
  if (d.environment || d.needs.length) {
    const missing = d.needs.filter((n) => n.status === 'missing').length;
    return d.needs.length
      ? `Checked the environment: ${d.needs.length} need${d.needs.length === 1 ? '' : 's'}${missing ? `, ${missing} not available` : ', all can be met'}`
      : 'Checked the environment';
  }
  return d.tools.length ? `Tools for this session: ${d.tools.map(toolName).join(', ')}` : 'No extra tools for this session';
}

/** The timeline step for one `environment` event. */
export function environmentStep(e: Rec, at: number): Step {
  const d = environmentFrom(e);
  return { kind: 'environment', text: environmentSummary(d), detail: JSON.stringify(e), ok: !d.installs.some((i) => i.status === 'failed'), at };
}

function machineLine(m: Rec): string {
  const gb = Number(m.memory_mb ?? 0) / 1024;
  return [
    String(m.os ?? 'Linux'), String(m.arch ?? ''), `${m.cpus ?? '?'} CPUs`, `${gb.toFixed(gb < 10 ? 1 : 0)} GB memory`,
    `${(Number(m.disk_free_mb ?? 0) / 1024).toFixed(0)} GB free`, m.gpu ? String(m.gpu) : 'no GPU',
  ].filter(Boolean).join(' · ');
}

export function EnvironmentStep({ step }: { step: Step }) {
  let d: EnvironmentData = { needs: [], installs: [], tools: [] };
  try {
    d = environmentFrom(JSON.parse(step.detail ?? '{}'));
  } catch { /* shown as the summary only */ }
  return (
    <div className={`ml-8 rounded-card border bg-surface p-3 text-sm ${step.ok ? 'border-accent/40' : 'border-warning/50'}`}>
      <div className="flex items-center gap-2 font-semibold">
        <Wrench size={16} aria-hidden className={step.ok ? 'text-accent-text' : 'text-warning'} />
        {step.text}
      </div>
      <ul className="mt-2 space-y-1">
        {d.environment && (
          <li className="flex gap-2"><Cpu size={14} aria-hidden className="mt-0.5 shrink-0 text-text-muted" /><span><b>Sandbox</b> <span className="text-text-secondary">{machineLine(d.environment)}</span></span></li>
        )}
        {d.needs.slice(0, 8).map((n, i) => (
          <li key={`n${i}`} className="flex gap-2">
            {n.status === 'missing'
              ? <MinusCircle size={14} aria-hidden className="mt-0.5 shrink-0 text-warning" />
              : <CheckCircle2 size={14} aria-hidden className="mt-0.5 shrink-0 text-success" />}
            <span><b>{String(n.tool)}{n.version ? ` ${n.version}` : ''} · {String(n.from)}</b> <span className="text-text-secondary">{String(n.message ?? '')}</span></span>
          </li>
        ))}
        {d.installs.map((r, i) => {
          const failed = r.status === 'failed';
          const secs = typeof r.seconds === 'number' ? ` · ${r.seconds.toFixed(1)}s` : '';
          return (
            <li key={`i${i}`} className="flex gap-2">
              {failed ? <AlertCircle size={14} aria-hidden className="mt-0.5 shrink-0 text-error" /> : <BadgeCheck size={14} aria-hidden className="mt-0.5 shrink-0 text-success" />}
              <span><b>{toolName(r)}</b> <span className="text-text-secondary">
                {failed ? String(r.error ?? 'failed') : `${r.status === 'present' ? 'Ready' : 'Installed'}, checksum checked${secs}${r.check ? ` · ${r.check}` : ''}`}
              </span></span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
