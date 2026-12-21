'use client';

import { Clock, X } from 'lucide-react';

/** Messages sent while ARO was still working, numbered in the order ARO takes them (docs/MESSAGE_QUEUE.md). The next
 *  one starts by itself when the work is finished. After a stop or an error, or while ARO waits for an answer, they keep
 *  waiting and "Send next now" goes on (onSendNext; leave it out while ARO works). */
export function MessageQueue({ messages, onRemove, onSendNext }: { messages: string[]; onRemove: (index: number) => void; onSendNext?: () => void }) {
  if (!messages.length) return null;
  return (
    <div data-testid="message-queue" className="mx-auto mb-2 max-w-3xl rounded-card border border-border bg-surface py-2 pl-3 pr-1 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <Clock size={16} aria-hidden className="text-accent-text" />
        <span className="font-semibold">Waiting · {messages.length}</span>
        {onSendNext
          ? <button type="button" className="font-semibold text-accent-text hover:underline" onClick={onSendNext}>Send next now</button>
          : <span className="text-xs text-text-muted">ARO takes them in this order</span>}
      </div>
      <ol className="mt-1 max-h-36 overflow-y-auto">
        {messages.map((m, i) => (
          <li key={`${i}-${m.slice(0, 40)}`} className="flex items-center gap-2">
            <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-accent/10 text-xs font-bold text-accent-text">{i + 1}</span>
            <span className="min-w-0 flex-1 truncate">{m.replace(/\s+/g, ' ')}</span>
            <button type="button" aria-label={`Remove message ${i + 1}`} title="Remove" className="shrink-0 p-2 text-text-muted hover:text-text-primary" onClick={() => onRemove(i)}><X size={16} aria-hidden /></button>
          </li>
        ))}
      </ol>
    </div>
  );
}
