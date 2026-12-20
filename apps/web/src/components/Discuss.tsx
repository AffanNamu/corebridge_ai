'use client';

// ARO Discuss (docs/ARO_DISCUSS.md) on the web, like the app: a dialog to paste or import a text and pick an approach,
// the text pinned above the composer with approach chips, ARO's suggested edits as cards the user accepts or rejects,
// and the versions of the text (the original is always kept).

import {
  BookOpenCheck, Check, CircleSlash, Copy, FileUp, GitCompare, Lightbulb, MessagesSquare, MessageSquareQuote,
  PenLine, Quote, Scale, ShieldAlert, Users, X,
} from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { DOCUMENT_ACCEPT, readAttachment } from '@/lib/attachments';
import {
  type Approach, APPROACHES, approachInfo, current, type Discussion, MAX_DISCUSS_CHARS, parseSuggestions, suggestionKey,
  type Suggestion, wordDiff,
} from '@/lib/discuss';

export function ApproachIcon({ a, size = 15 }: { a: Approach; size?: number }) {
  const p = { size, 'aria-hidden': true } as const;
  switch (a) {
    case 'discuss': return <MessagesSquare {...p} />;
    case 'challenge': return <ShieldAlert {...p} />;
    case 'debate': return <Scale {...p} />;
    case 'analyse': return <GitCompare {...p} />;
    case 'develop': return <PenLine {...p} />;
    case 'interpret': return <Users {...p} />;
    case 'verify': return <BookOpenCheck {...p} />;
  }
}

function Chip({ on, onClick, children, label }: { on: boolean; onClick: () => void; children: ReactNode; label?: string }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={on} aria-label={label}
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm ${on ? 'border-accent bg-accent/10 text-accent-text' : 'border-border text-text-secondary hover:bg-raised'}`}>
      {children}
    </button>
  );
}

function Dialog({ label, onClose, children, wide }: { label: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[rgb(var(--aro-scrim))] sm:items-center" onClick={onClose}>
      <div className={`flex max-h-[90vh] w-full ${wide ? 'max-w-2xl' : 'max-w-xl'} flex-col overflow-y-auto rounded-t-3xl border border-border bg-raised p-5 sm:rounded-3xl`}
        onClick={(e) => e.stopPropagation()} role="dialog" aria-label={label}>
        {children}
      </div>
    </div>
  );
}

const fmt = (n: number) => (n < 1000 ? `${n}` : `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`);

/** Paste, type or import a text and pick how ARO approaches it. */
export function DiscussDialog({ initialText = '', onStart, onClose }: { initialText?: string; onStart: (text: string, a: Approach) => void; onClose: () => void }) {
  const [text, setText] = useState(initialText);
  const [approach, setApproach] = useState<Approach>('discuss');
  const [reading, setReading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const length = text.trim().length;

  const importFile = async (file: File) => {
    setError(null);
    setReading(file.name);
    const got = await readAttachment(file, MAX_DISCUSS_CHARS);
    setReading(null);
    if ('error' in got) setError(got.error);
    else if ('image' in got) setError(`"${file.name}" is a picture. Discuss works with text.`);
    else if (!got.file.text.trim()) setError(`"${file.name}" has no text ARO can read.`);
    else {
      setText(got.file.text.slice(0, MAX_DISCUSS_CHARS));
      if (got.file.truncated) setError(`That file is long: ARO discusses its first ${MAX_DISCUSS_CHARS / 1000}k characters.`);
    }
  };

  return (
    <Dialog label="Discuss your text" onClose={onClose}>
      <div className="flex items-start gap-2">
        <div className="flex-1">
          <h2 className="text-xl font-semibold">Discuss your text</h2>
          <p className="mt-1 text-sm text-text-secondary">Your words stay yours: ARO comments and suggests, and you decide what changes.</p>
        </div>
        <button type="button" aria-label="Close" className="rounded-lg p-1 text-text-muted hover:text-text-primary" onClick={onClose}><X size={18} aria-hidden /></button>
      </div>
      <textarea data-testid="discuss-text" value={text} maxLength={MAX_DISCUSS_CHARS} onChange={(e) => setText(e.target.value)} rows={8}
        placeholder="Paste or type a thought, an argument, a message or a draft…"
        className="mt-4 w-full resize-y rounded-2xl border border-border bg-surface px-4 py-3 outline-none focus:border-accent" />
      <div className="mt-2 flex items-center gap-2 text-sm">
        <input ref={picker} type="file" hidden accept={DOCUMENT_ACCEPT} onChange={(e) => { const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = ''; }} />
        <button type="button" className="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 text-accent-text hover:bg-surface" disabled={!!reading} onClick={() => picker.current?.click()}>
          <FileUp size={16} aria-hidden />{reading ? 'Reading…' : 'Import file'}
        </button>
        <span className="ml-auto text-xs text-text-muted">{length ? `${fmt(length)} characters` : ''}</span>
      </div>
      {error && <p className="mt-1 text-xs text-error" role="alert">{error}</p>}
      <p className="mt-4 font-medium">How should ARO approach it?</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {APPROACHES.map((a) => (
          <Chip key={a.id} on={approach === a.id} onClick={() => setApproach(a.id)}><ApproachIcon a={a.id} />{a.label}</Chip>
        ))}
      </div>
      <p className="mt-2 text-sm text-text-secondary">{approachInfo(approach).hint}</p>
      <button type="button" className="btn-primary mt-5 inline-flex w-full items-center justify-center gap-2" disabled={!length}
        onClick={() => onStart(text, approach)}>
        <ApproachIcon a={approach} size={16} />Start · {approachInfo(approach).label}
      </button>
    </Dialog>
  );
}

/** The text pinned above the composer, with the approach chips. */
export function DiscussionBar({ discussion, busy, onApproach, onOpen, onCorrect, onEnd }: {
  discussion: Discussion; busy?: boolean; onApproach: (a: Approach) => void; onOpen: () => void; onCorrect: () => void; onEnd: () => void;
}) {
  const v = current(discussion);
  return (
    <div className="mx-auto mb-2 max-w-3xl" data-testid="discussion-bar">
      <div className="flex items-center gap-2 rounded-2xl border border-accent/30 bg-surface px-3 py-2">
        <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={onOpen} data-testid="discussion-card" title="Show the full text and its versions">
          <Quote size={20} aria-hidden className="shrink-0 text-accent-text" />
          <span className="min-w-0">
            <span className="block text-[11px] font-bold tracking-wide text-accent-text">{v.n === 1 ? 'Your text' : `Your text · version ${v.n}, edited by you`}</span>
            <span className="block truncate text-sm">{discussion.title}</span>
          </span>
        </button>
        <button type="button" className="rounded-lg p-1.5 text-text-muted hover:bg-raised hover:text-text-primary" title="Correct how ARO read it" aria-label="Correct how ARO read it" onClick={onCorrect}>
          <MessageSquareQuote size={18} aria-hidden />
        </button>
        <button type="button" className="rounded-lg p-1.5 text-text-muted hover:bg-raised hover:text-text-primary" title="End the discussion" aria-label="End the discussion" onClick={onEnd}>
          <X size={18} aria-hidden />
        </button>
      </div>
      <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
        {APPROACHES.map((a) => (
          <Chip key={a.id} on={discussion.approach === a.id} onClick={() => { if (!busy) onApproach(a.id); }}><ApproachIcon a={a.id} />{a.label}</Chip>
        ))}
      </div>
    </div>
  );
}

/** "You misread part of my text": the user says what they mean. */
export function CorrectDialog({ onSend, onClose }: { onSend: (note: string) => void; onClose: () => void }) {
  const [note, setNote] = useState('');
  return (
    <Dialog label="Correct how ARO read it" onClose={onClose}>
      <h2 className="text-lg font-semibold">What did ARO get wrong?</h2>
      <p className="mt-1 text-sm text-text-secondary">ARO keeps this in mind for the rest of the discussion.</p>
      <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={500} autoFocus
        placeholder="What I mean is…" className="mt-3 w-full rounded-2xl border border-border bg-surface px-4 py-3 outline-none focus:border-accent" />
      <div className="mt-3 flex justify-end gap-2">
        <button type="button" className="btn-ghost" onClick={onClose}>Cancel</button>
        <button type="button" className="btn-primary" disabled={!note.trim()} onClick={() => onSend(note.trim())}>Send</button>
      </div>
    </Dialog>
  );
}

/** The full text with its versions: read, compare with the previous one, copy, or go back to an earlier one. */
export function VersionsDialog({ discussion, onRestore, onClose }: { discussion: Discussion; onRestore: (n: number) => void; onClose: () => void }) {
  const last = discussion.versions.length - 1;
  const [idx, setIdx] = useState(last);
  const [changes, setChanges] = useState(true);
  const [copied, setCopied] = useState(false);
  const i = Math.min(idx, last);
  const v = discussion.versions[i]!;
  const prev = i > 0 ? discussion.versions[i - 1]! : null;
  const copy = async () => {
    try { await navigator.clipboard.writeText(v.text); setCopied(true); setTimeout(() => setCopied(false), 1200); } catch { /* blocked */ }
  };
  return (
    <Dialog label="Your text and its versions" onClose={onClose} wide>
      <div className="flex items-start gap-2">
        <h2 className="flex-1 text-lg font-semibold">{discussion.title}</h2>
        <button type="button" aria-label="Close" className="rounded-lg p-1 text-text-muted hover:text-text-primary" onClick={onClose}><X size={18} aria-hidden /></button>
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        {discussion.versions.map((x, j) => (
          <Chip key={`${x.n}-${j}`} on={j === i} onClick={() => setIdx(j)}>{x.n === 1 ? 'Original' : `Version ${x.n}`}</Chip>
        ))}
      </div>
      <p className="mt-2 text-xs text-text-muted">{v.by === 'user-approved' ? 'Made from edits you accepted.' : 'Your text as you brought it.'}</p>
      {prev && (
        <label className="mt-3 flex items-center gap-2 text-sm text-text-secondary">
          <input type="checkbox" checked={changes} onChange={(e) => setChanges(e.target.checked)} className="accent-[rgb(var(--aro-accent))]" />
          Show changes from {prev.n === 1 ? 'the original' : `version ${prev.n}`}
        </label>
      )}
      <div className="mt-3 whitespace-pre-wrap rounded-2xl border border-border bg-surface p-4 leading-relaxed" data-testid="version-text">
        {prev && changes
          ? wordDiff(prev.text, v.text).map(([t, k], j) => (
            k < 0 ? <del key={j} className="text-error">{t}</del> : k > 0 ? <ins key={j} className="rounded bg-accent/15 no-underline">{t}</ins> : <span key={j}>{t}</span>
          ))
          : v.text}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <button type="button" className="btn-ghost inline-flex items-center gap-2" onClick={copy}>{copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}{copied ? 'Copied' : 'Copy my text'}</button>
        {i !== last && <button type="button" className="btn-primary" onClick={() => { onRestore(i); onClose(); }}>Use this version</button>}
      </div>
    </Dialog>
  );
}

/** ARO's suggested edits in an answer, as cards with Accept and Reject. */
export function SuggestionCards({ answer, discussion, onAccept, onReject }: {
  answer: string; discussion: Discussion | null; onAccept: (s: Suggestion) => void; onReject: (s: Suggestion) => void;
}) {
  const list = parseSuggestions(answer, discussion?.versions.map((v) => v.text));
  if (!list.length) return null;
  const text = discussion ? current(discussion).text : '';
  return (
    <div className="mt-3" data-testid="suggestion-cards">
      <p className="mb-2 flex items-center gap-1.5 text-xs font-bold text-text-secondary"><Lightbulb size={14} aria-hidden />Suggested edits · you decide</p>
      <div className="space-y-2">
        {list.map((s) => {
          const key = suggestionKey(s);
          const decision = discussion?.decisions[key];
          return (
            <div key={key} className={`rounded-2xl border bg-surface p-3 ${decision === 'accepted' ? 'border-accent/50' : 'border-border'}`}>
              <p className="text-[11px] font-semibold text-text-muted">Your words</p>
              <p className={`text-text-secondary ${decision === 'accepted' ? 'line-through' : ''}`}>{s.original}</p>
              <p className="mt-2 text-[11px] font-semibold text-accent-text">Suggested</p>
              <p>{s.suggested}</p>
              {s.why && <p className="mt-1 text-xs italic text-text-muted">Why: {s.why}</p>}
              <div className="mt-2 text-xs">
                {decision ? (
                  <span className="inline-flex items-center gap-1.5 text-text-secondary">
                    {decision === 'accepted' ? <Check size={14} aria-hidden className="text-accent-text" /> : <CircleSlash size={14} aria-hidden />}
                    {decision === 'accepted' ? 'Accepted · now in your text' : 'Rejected · your words kept'}
                  </span>
                ) : !discussion ? (
                  <span className="text-text-muted">Open the discussion to accept or reject edits.</span>
                ) : !text.includes(s.original) ? (
                  <span className="text-text-muted">Your text no longer has these words.</span>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className="btn-primary inline-flex items-center gap-1.5 py-1.5 text-sm" data-testid={`accept-${key}`} onClick={() => onAccept(s)}>
                      <Check size={15} aria-hidden />Accept
                    </button>
                    <button type="button" className="btn-ghost py-1.5 text-sm" data-testid={`reject-${key}`} onClick={() => onReject(s)}>Reject</button>
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
