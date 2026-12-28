'use client';

import { ArrowRight } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Step } from '@/lib/code';
import { handOff } from '@/lib/open_repo';
import { parseStudioHint, setStudioPrefill, studioInfo } from '@/lib/studio_hint';
import { RepoDialog } from './RepoPicker';

/** A "studio" event: work another Studio makes, with the whole request ARO wrote for it. Null for a Studio this page doesn't know. */
export function handoverStep(e: Record<string, unknown>, at: number): Step | null {
  const task = typeof e.task === 'string' ? e.task.trim() : '';
  if (!task || typeof e.label !== 'string' || (e.studio !== 'chat' && !parseStudioHint(e))) return null;
  return { kind: 'studio', text: e.label, detail: String(e.studio), output: task, ok: true, at };
}

/** The request, whole, and one button that takes it there. Nothing starts before the click. */
export function HandoverCard({ step }: { step: Step }) {
  const router = useRouter();
  const [choosing, setChoosing] = useState(false);
  const task = step.output ?? '';
  const open = () => {
    if (step.detail === 'code') { setChoosing(true); return; }
    setStudioPrefill(task);
    router.push(step.detail === 'chat' ? '/chat/?handover=1' : studioInfo({ studio: step.detail ?? '', label: step.text }).href);
  };
  return (
    <div data-testid="handover-card" className="rounded-card border border-accent/50 bg-surface p-4">
      <p className="text-xs text-text-secondary">ARO wrote this request for you</p>
      <p dir="auto" translate="no" className="mt-1 max-h-56 overflow-y-auto whitespace-pre-wrap">{task}</p>
      <button className="btn-primary mt-3 inline-flex items-center gap-2 text-sm" onClick={open}><ArrowRight size={16} aria-hidden />{step.text}</button>
      {choosing && (
        <RepoDialog current={null} onClose={() => setChoosing(false)} onPick={(r) => {
          setChoosing(false);
          if (r) router.push(handOff({ repo: r, task, carriedFrom: 'chat' }));
        }} />
      )}
    </div>
  );
}
