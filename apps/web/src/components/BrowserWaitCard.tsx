'use client';

import { useState } from 'react';
import { Hand, HelpCircle, Monitor, ShieldCheck } from 'lucide-react';
import type { Job } from '@/lib/api';
import type { BrowserWait } from '@/lib/browserTask';

/** The card under a waiting browser task. The server's code decides what needs the user; this shows it and sends the
 *  answer with the card's key (an old card can't answer a newer question). */
export function BrowserWaitCard({ job, wait, busy, onReply }: {
  job: Job; wait: BrowserWait; busy: boolean; onReply: (reply: Record<string, unknown>) => void;
}) {
  const [answer, setAnswer] = useState('');
  const head = {
    approval: { Icon: ShieldCheck, title: 'ARO asks before it does this' },
    question: { Icon: HelpCircle, title: 'ARO needs a detail from you' },
    computer: { Icon: Monitor, title: 'Your computer is not answering' },
    user: { Icon: Hand, title: 'Your turn, in the browser on your computer' },
    control: { Icon: Hand, title: 'You have control' },
    paused: { Icon: Hand, title: 'Paused' },
  }[wait.kind];
  const url = typeof job.output?.url === 'string' ? job.output.url : '';
  return (
    <div data-testid="browser-wait" className={`ml-8 mt-1 rounded-card border bg-surface p-3 text-sm ${wait.kind === 'approval' ? 'border-accent/60' : 'border-warning/60'}`}>
      <div className="flex items-center gap-2 font-semibold text-text-primary">
        <head.Icon size={16} aria-hidden className={wait.kind === 'approval' ? 'text-accent-text' : 'text-warning'} />{head.title}
      </div>
      <p className="mt-1 text-text-secondary">{wait.text}</p>
      {wait.details.length > 0
        ? <ul className="mt-1 space-y-0.5 text-xs text-text-muted">{wait.details.slice(0, 14).map((d) => <li key={d}>{d}</li>)}</ul>
        : url && <div className="mt-1 truncate text-xs text-text-muted">{url}</div>}
      {wait.kind === 'question' && (
        <textarea className="input mt-2 w-full" rows={2} placeholder="Your answer" value={answer} onChange={(e) => setAnswer(e.target.value)} />
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {wait.kind === 'approval' ? (
          <>
            <button className="btn-primary" disabled={busy} onClick={() => onReply({ approve: true, key: wait.key })}>Allow</button>
            <button className="btn-ghost" disabled={busy} onClick={() => onReply({ approve: false, key: wait.key })}>No</button>
          </>
        ) : wait.kind === 'question' ? (
          <button className="btn-primary" disabled={busy || !answer.trim()} onClick={() => onReply({ answer: answer.trim(), key: wait.key })}>Send</button>
        ) : (
          <button className="btn-primary" disabled={busy} onClick={() => onReply({ resume: true, key: wait.key })}>
            {wait.kind === 'computer' ? 'Try again' : "▶ I've done it, carry on"}
          </button>
        )}
      </div>
    </div>
  );
}
