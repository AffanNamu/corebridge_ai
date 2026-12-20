'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { X } from 'lucide-react';
import { acceptTerms, ADULT_DOC, getTerms, type LegalDoc, withTerms } from '@/lib/terms';

/** A legal document's text: Markdown for terms, plain text for a licence. */
export function LegalText({ doc }: { doc: LegalDoc }) {
  return doc.format === 'markdown'
    ? <div className="prose-aro"><ReactMarkdown remarkPlugins={[remarkGfm]}>{doc.body}</ReactMarkdown></div>
    : <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed text-text-primary">{doc.body}</pre>;
}

/**
 * The terms in a dialog, ending in "I agree" (records the acceptance) unless already accepted. `required`: no close button,
 * and the other choice is `declineLabel` (the caller decides what declining means, e.g. signing out).
 */
export function TermsDialog({ doc, onDone, required = false, declineLabel = 'Not now' }: {
  doc: string; onDone: (accepted: boolean) => void; required?: boolean; declineLabel?: string;
}) {
  const [d, setD] = useState<LegalDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [adult, setAdult] = useState(false);
  const needsAdult = d?.id === ADULT_DOC && !d.accepted;

  useEffect(() => {
    getTerms(doc).then(setD, (e) => setError(e instanceof Error ? e.message : String(e)));
  }, [doc]);

  const agree = async () => {
    if (!d) return;
    setBusy(true);
    setError(null);
    try {
      await acceptTerms(d.id, d.version, d.id === ADULT_DOC);
      onDone(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[rgb(var(--aro-scrim))] sm:items-center" role="dialog" aria-modal="true" aria-labelledby="terms-title">
      <div className="card flex max-h-[90vh] w-full max-w-3xl flex-col p-5">
        <div className="flex items-start gap-3">
          <h2 id="terms-title" className="flex-1 text-xl font-bold">{d?.title ?? 'Terms'}</h2>
          {!required && <button className="text-text-muted hover:text-text-primary" onClick={() => onDone(d?.accepted === true)} aria-label="Close"><X size={18} aria-hidden /></button>}
        </div>
        {d && <p className="text-sm text-text-muted">Version {d.version}{d.accepted ? ' · you accepted these terms' : ''}</p>}
        <div className="mt-3 flex-1 overflow-y-auto pr-1">
          {!d && !error && <p className="text-text-muted">Loading…</p>}
          {d && <LegalText doc={d} />}
          {d?.id === 'aro-3d' && <p className="mt-4 text-sm"><a className="text-accent-text hover:underline" href="/legal/aro-3d#licence" target="_blank" rel="noreferrer">Read the Tencent licence</a></p>}
        </div>
        {error && <p className="mt-2 text-sm text-error">{error}</p>}
        {needsAdult && (
          <label className="mt-4 flex cursor-pointer items-start gap-3 text-sm">
            <input type="checkbox" className="mt-0.5 h-4 w-4 accent-[rgb(var(--aro-accent))]" checked={adult} disabled={busy} onChange={(e) => setAdult(e.target.checked)} data-testid="adult-check" />
            <span><span className="font-semibold text-text-primary">I am 18 or older</span><span className="block text-text-muted">ARO AI is only for adults.</span></span>
          </label>
        )}
        {d && !d.accepted && (
          <div className="mt-4 flex justify-end gap-2">
            <button className="btn-ghost" disabled={busy} onClick={() => onDone(false)}>{declineLabel}</button>
            <button className="btn-primary" disabled={busy || (needsAdult && !adult)} onClick={agree}>{busy ? 'Saving…' : 'I agree'}</button>
          </div>
        )}
      </div>
    </div>
  );
}

/** `gate(action)` runs an action; when the server asks for terms first, shows them and retries once they are accepted. */
export function useTermsGate() {
  const [doc, setDoc] = useState<string | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const ask = useCallback((d: string) => new Promise<boolean>((resolve) => {
    resolver.current = resolve;
    setDoc(d);
  }), []);
  const gate = useCallback(<T,>(action: () => Promise<T>) => withTerms(action, ask), [ask]);
  const dialog = doc ? <TermsDialog doc={doc} onDone={(ok) => { setDoc(null); resolver.current?.(ok); resolver.current = null; }} /> : null;
  return { gate, dialog };
}

/** Asks a signed-in user, once per version, to agree to the ARO AI terms of service. Declining signs them out. */
export function TermsOfServiceGate({ onDecline }: { onDecline: () => void }) {
  const [show, setShow] = useState(false);
  useEffect(() => {
    let live = true;
    getTerms('aro-ai-terms').then((d) => live && setShow(d.accepted === false), () => {
      // can't load (offline, older server): carry on and ask next time
    });
    return () => {
      live = false;
    };
  }, []);
  if (!show) return null;
  return <TermsDialog doc="aro-ai-terms" required declineLabel="Sign out" onDone={(ok) => { setShow(false); if (!ok) onDecline(); }} />;
}
