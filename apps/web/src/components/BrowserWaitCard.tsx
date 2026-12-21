'use client';

import { useState } from 'react';
import { Contact, Hand, HelpCircle, MailCheck, Monitor, Paperclip, Send, ShieldCheck } from 'lucide-react';
import type { Job } from '@/lib/api';
import type { BrowserEmail, BrowserWait } from '@/lib/browserTask';

/** The card under a waiting browser task. The server's code decides what needs the user; this shows it and sends the
 *  answer with the card's key (an old card can't answer a newer question). */
export function BrowserWaitCard({ job, wait, busy, onReply }: {
  job: Job; wait: BrowserWait; busy: boolean; onReply: (reply: Record<string, unknown>) => void;
}) {
  const [answer, setAnswer] = useState('');
  const [ticked, setTicked] = useState<string[]>(wait.parts);
  const accent = wait.kind === 'approval' || wait.kind === 'profile' || wait.kind === 'email';
  const head = {
    approval: { Icon: ShieldCheck, title: 'ARO asks before it does this' },
    question: { Icon: HelpCircle, title: 'ARO needs a detail from you' },
    computer: { Icon: Monitor, title: 'Your computer is not answering' },
    user: { Icon: Hand, title: 'Your turn, in the browser on your computer' },
    control: { Icon: Hand, title: 'You have control' },
    paused: { Icon: Hand, title: 'Paused' },
    profile: { Icon: Contact, title: 'Use your profile?' },
    email: { Icon: MailCheck, title: 'Send this email?' },
  }[wait.kind];
  const url = typeof job.output?.url === 'string' ? job.output.url : '';
  return (
    <div data-testid="browser-wait" className={`ml-8 mt-1 rounded-card border bg-surface p-3 text-sm ${accent ? 'border-accent/60' : 'border-warning/60'}`}>
      <div className="flex items-center gap-2 font-semibold text-text-primary">
        <head.Icon size={16} aria-hidden className={accent ? 'text-accent-text' : 'text-warning'} />{head.title}
      </div>
      <p className="mt-1 text-text-secondary">{wait.text}</p>
      {wait.kind === 'email' && wait.email ? <EmailPreview email={wait.email} /> : wait.kind === 'profile' && wait.parts.length === wait.details.length ? (
        <>
          <ul className="mt-2 space-y-1">
            {wait.parts.map((part, i) => (
              <li key={part}>
                <label className="flex cursor-pointer items-center gap-2 text-text-primary">
                  <input
                    type="checkbox"
                    data-testid={`profile-part-${part}`}
                    className="h-4 w-4 accent-accent"
                    checked={ticked.includes(part)}
                    disabled={busy}
                    onChange={(e) => setTicked((t) => (e.target.checked ? [...t, part] : t.filter((p) => p !== part)))}
                  />
                  <span className="truncate">{wait.details[i]}</span>
                </label>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-text-muted">Only what you tick is used, for this task only. Card, bank and password details are never kept in your profile.</p>
        </>
      ) : wait.details.length > 0
        ? <ul className="mt-1 space-y-0.5 text-xs text-text-muted">{wait.details.slice(0, 14).map((d) => <li key={d}>{d}</li>)}</ul>
        : url && <div className="mt-1 truncate text-xs text-text-muted">{url}</div>}
      {wait.kind === 'question' && (
        <textarea className="input mt-2 w-full" rows={2} placeholder="Your answer" value={answer} onChange={(e) => setAnswer(e.target.value)} />
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {wait.kind === 'email' ? (
          <>
            <button className="btn-primary inline-flex items-center gap-1.5" data-testid="email-send" disabled={busy || !wait.email}
              onClick={() => onReply({ approve: true, key: wait.key })}><Send size={14} aria-hidden />Send</button>
            <button className="btn-ghost" data-testid="email-skip" disabled={busy} onClick={() => onReply({ approve: false, key: wait.key })}>Don&apos;t send</button>
          </>
        ) : wait.kind === 'profile' ? (
          <>
            <button className="btn-primary" data-testid="profile-use" disabled={busy || ticked.length === 0}
              onClick={() => onReply({ approve: true, parts: wait.parts.filter((p) => ticked.includes(p)), key: wait.key })}>Use these details</button>
            <button className="btn-ghost" data-testid="profile-skip" disabled={busy} onClick={() => onReply({ approve: false, key: wait.key })}>Don&apos;t use my profile</button>
          </>
        ) : wait.kind === 'approval' ? (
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

/** The whole email, exactly as it would be sent: who it's from and to, the subject, every word, and the attachments. */
function EmailPreview({ email }: { email: BrowserEmail }) {
  const rows: [string, string][] = [
    ['From', email.from],
    ['To', email.to.join(', ')],
    ...(email.cc.length > 0 ? [['Cc', email.cc.join(', ')] as [string, string]] : []),
    ['Subject', email.subject],
  ];
  return (
    <div data-testid="email-preview" className="mt-2 rounded-md border border-border bg-canvas p-3">
      <dl className="grid grid-cols-[4.5rem_1fr] gap-x-2 gap-y-1">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-xs text-text-muted">{k}</dt>
            <dd className="break-words text-text-primary">{v}</dd>
          </div>
        ))}
      </dl>
      <hr className="my-2 border-border" />
      <div className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words text-text-secondary">{email.text}</div>
      {email.files.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {email.files.map((f) => (
            <span key={f} className="inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-1 text-xs text-text-primary">
              <Paperclip size={12} aria-hidden className="text-text-muted" />{f}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
