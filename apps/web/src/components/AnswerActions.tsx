'use client';

import { Check, Copy, MessagesSquare, ThumbsDown, ThumbsUp } from 'lucide-react';
import { useState } from 'react';
import { ReadAloud } from './ReadAloud';

/** Under one of ARO's answers: copy, read aloud and 👍 / 👎 (tap the same one again to clear it). */
export function AnswerActions({ text, rating, onRate, onDiscuss }: {
  text: string; rating?: number | null; onRate?: (rating: number | null) => void;
  /** "Discuss this": talk through this answer's text with ARO (docs/ARO_DISCUSS.md). */
  onDiscuss?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch { /* clipboard blocked: nothing to do */ }
  };
  const btn = 'inline-flex h-7 w-7 items-center justify-center rounded-lg hover:bg-raised hover:text-text-primary';
  const tone = (on: boolean) => (on ? 'text-accent-text' : 'text-text-muted');
  return (
    <div className="mt-1 flex items-center gap-0.5" data-testid="answer-actions">
      <button type="button" className={`${btn} ${tone(false)}`} onClick={copy} aria-label={copied ? 'Copied' : 'Copy'} title={copied ? 'Copied' : 'Copy'}>
        {copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
      </button>
      <ReadAloud text={text} />
      {onDiscuss && (
        <button type="button" className={`${btn} ${tone(false)}`} onClick={onDiscuss} aria-label="Discuss this" title="Discuss this">
          <MessagesSquare size={15} aria-hidden />
        </button>
      )}
      {onRate && (
        <>
          <button type="button" className={`${btn} ${tone(rating === 1)}`} aria-pressed={rating === 1} aria-label="Good answer" title="Good answer"
            onClick={() => onRate(rating === 1 ? null : 1)}><ThumbsUp size={15} aria-hidden fill={rating === 1 ? 'currentColor' : 'none'} /></button>
          <button type="button" className={`${btn} ${tone(rating === -1)}`} aria-pressed={rating === -1} aria-label="Bad answer" title="Bad answer"
            onClick={() => onRate(rating === -1 ? null : -1)}><ThumbsDown size={15} aria-hidden fill={rating === -1 ? 'currentColor' : 'none'} /></button>
        </>
      )}
    </div>
  );
}
