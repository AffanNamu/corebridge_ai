'use client';

import {
  AlignLeft, BadgeCheck, Bookmark, Box, Brain, Calculator, CheckCircle2, ChevronDown, ChevronRight, Eye, FileSearch, FileText,
  FolderOpen, GitCommitHorizontal, Globe, HelpCircle, Image as ImageIcon, Link2, ListChecks, Loader2, type LucideIcon, Pencil,
  Puzzle, Search, Terminal, Trash2, XCircle, Zap,
} from 'lucide-react';
import { useEffect, useState } from 'react';
import { liveText, siteOf, stepDuration, type WorkStep } from '@/lib/steps';

const ICONS: Record<string, LucideIcon> = {
  search: Globe, read: FileText, docs: FolderOpen, memory: Bookmark, help: HelpCircle, compute: Calculator, verify: BadgeCheck,
  review: FileSearch, continue: AlignLeft, plan: ListChecks, think: Brain, tools: Puzzle, connect: Link2, vision: Eye,
  // ARO Code tools (lib/steps.ts toolIconKind)
  find: Search, file: FileText, edit: Pencil, delete: Trash2, run: Terminal, git: GitCommitHorizontal, model: Box, image: ImageIcon, tool: Puzzle,
};

export const stepIcon = (kind: string): LucideIcon => ICONS[kind] ?? Zap;

export function Spinner({ size = 14 }: { size?: number }) {
  return <Loader2 size={size} aria-hidden className="shrink-0 animate-spin text-accent-text" />;
}

/** Re-renders every second while `on`, for live timers. */
export function useTick(on: boolean) {
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [on]);
}

/**
 * What ARO did while answering, above the answer: one line per step with its icon, a spinner while it runs and how long
 * it took. While ARO works with nothing written yet it is a live log ending in "Thinking… 12s"; once the answer starts it
 * folds into one line ("3 steps · 4s") that opens on click.
 */
export function WorkSteps({ steps, working, waiting, startedAt }: { steps: WorkStep[]; working: boolean; waiting: boolean; startedAt: number }) {
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const [openItems, setOpenItems] = useState<Set<string>>(new Set());
  useTick(working);

  const running = steps.some((s) => s.state === 'running');
  const showThinking = working && waiting && !running;
  if (!steps.length && !showThinking) return null;

  const open = expanded ?? waiting;
  const elapsed = Date.now() - startedAt;
  const total = steps.reduce((sum, s) => sum + (s.ms ?? 0), 0);
  const current = [...steps].reverse().find((s) => s.state === 'running') ?? steps[steps.length - 1];
  const busy = working && (running || showThinking);
  const toggleItems = (id: string) => setOpenItems((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  return (
    <div className="mb-2 text-sm" aria-label="Steps ARO took">
      {!(waiting && expanded === null) && (
        <button type="button" onClick={() => setExpanded(!open)} className="flex items-center gap-2 rounded-md py-1 text-text-secondary hover:text-text-primary" aria-expanded={open}>
          {busy ? <Spinner /> : <CheckCircle2 size={14} aria-hidden className="text-text-muted" />}
          <span className="truncate font-medium">
            {busy
              ? `${current?.title ?? 'Thinking…'} · ${stepDuration(elapsed)}`
              : `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}${total > 0 ? ` · ${stepDuration(total)}` : ''}`}
          </span>
          {open ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
        </button>
      )}
      {open && (
        <ol className="mt-1">
          {steps.map((s, i) => {
            const Icon = stepIcon(s.kind);
            const last = i === steps.length - 1 && !showThinking;
            const hasItems = !!s.items?.length;
            const itemsOpen = openItems.has(s.id);
            return (
              <li key={s.id} className="relative flex gap-3 pb-2">
                {!last && <span aria-hidden className="absolute left-[7px] top-5 bottom-0 w-px bg-border" />}
                <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
                  {s.state === 'running' ? <Spinner /> : s.state === 'error' ? <XCircle size={15} aria-hidden className="text-error" /> : <Icon size={15} aria-hidden className="text-text-muted" />}
                </span>
                <div className="min-w-0 flex-1">
                  <button type="button" disabled={!hasItems} onClick={() => toggleItems(s.id)} className="flex w-full items-start gap-2 text-left disabled:cursor-default">
                    <span className={`flex-1 ${s.state === 'error' ? 'text-error' : 'text-text-secondary'}`}>{s.title}</span>
                    {s.state !== 'running' && !!s.ms && <span className="shrink-0 text-xs tabular-nums text-text-muted">{stepDuration(s.ms)}</span>}
                    {hasItems && (itemsOpen ? <ChevronDown size={14} aria-hidden className="mt-0.5 text-text-muted" /> : <ChevronRight size={14} aria-hidden className="mt-0.5 text-text-muted" />)}
                  </button>
                  {s.detail && <p className="truncate text-xs text-text-muted">{s.detail}</p>}
                  {itemsOpen && (
                    <ul className="mt-1 space-y-1">
                      {s.items!.map((it, k) => (
                        <li key={k} className="flex items-center gap-1.5 text-xs">
                          {it.url
                            ? <><Link2 size={12} aria-hidden className="text-text-muted" /><a href={it.url} target="_blank" rel="noreferrer" className="truncate text-accent-text hover:underline">{it.title} · {siteOf(it.url)}</a></>
                            : <span className="truncate text-text-secondary">• {it.title}</span>}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </li>
            );
          })}
          {showThinking && (
            <li className="flex gap-3 pb-1">
              <span className="mt-0.5 flex h-4 w-4 items-center justify-center"><Spinner /></span>
              <span className="flex-1 italic text-text-muted">{liveText('Thinking…', elapsed)}</span>
              <span className="text-xs tabular-nums text-text-muted">{stepDuration(elapsed)}</span>
            </li>
          )}
        </ol>
      )}
    </div>
  );
}
