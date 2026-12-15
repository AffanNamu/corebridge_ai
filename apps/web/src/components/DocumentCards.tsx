'use client';

import { FileText, Loader2, X } from 'lucide-react';
import { splitDocuments, type TextAttachment } from '@/lib/attachments';

export const wordCount = (text: string) => {
  const n = text.split(/\s+/).filter(Boolean).length;
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k words` : `${n} ${n === 1 ? 'word' : 'words'}`;
};

/** A document attached to the next message, with its size and a remove button. */
export function DocumentChip({ doc, onRemove }: { doc: TextAttachment; onRemove: () => void }) {
  return (
    <span className="inline-flex max-w-full items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm">
      <FileText size={16} aria-hidden className="shrink-0 text-accent-text" />
      <span className="min-w-0">
        <span className="block truncate font-medium">{doc.name}</span>
        <span className="block text-xs text-text-muted">{wordCount(doc.text)}{doc.truncated ? ' · first part only' : ''}</span>
      </span>
      <button type="button" className="text-text-muted hover:text-text-primary" aria-label={`Remove ${doc.name}`} onClick={onRemove}><X size={14} aria-hidden /></button>
    </span>
  );
}

/** A document still being read on the server. */
export function ReadingChip({ name }: { name: string }) {
  return (
    <span className="inline-flex items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text-muted">
      <Loader2 size={16} aria-hidden className="animate-spin" />Reading {name}…
    </span>
  );
}

/** The user's message: what they typed, and a card per attached document (not its whole text). */
export function UserBubble({ content }: { content: string }) {
  const { text, documents } = splitDocuments(content);
  return (
    <div className="flex flex-col items-end gap-2">
      {documents.map((d, i) => (
        <div key={`${d.name}-${i}`} className="flex max-w-[85%] items-center gap-3 rounded-2xl border border-border bg-surface px-4 py-3" data-testid="document-card">
          <FileText size={20} aria-hidden className="shrink-0 text-accent-text" />
          <span className="min-w-0">
            <span className="block truncate font-medium">{d.name}</span>
            <span className="block text-xs text-text-muted">Document · {wordCount(d.text)}</span>
          </span>
        </div>
      ))}
      {text && <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl bg-button px-4 py-3 text-on-accent">{text}</div>}
    </div>
  );
}
