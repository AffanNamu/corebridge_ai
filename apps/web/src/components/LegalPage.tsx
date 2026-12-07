'use client';

import { useEffect, useState } from 'react';
import { LegalText } from '@/components/TermsDialog';
import { getTerms, type LegalDoc } from '@/lib/terms';

/** A public legal page (no sign-in needed): the ARO AI terms or privacy policy, from docs/legal/. */
export function LegalPage({ doc, fallbackTitle }: { doc: string; fallbackTitle: string }) {
  const [d, setD] = useState<LegalDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    getTerms(doc).then(setD, (e) => setError(e instanceof Error ? e.message : String(e)));
  }, [doc]);
  return (
    <main className="mx-auto max-w-3xl p-6 sm:p-8">
      <h1 className="text-3xl font-bold text-text-primary">{d?.title ?? fallbackTitle}</h1>
      {d && <p className="mt-1 text-sm text-text-muted">Version {d.version}</p>}
      {error && <p className="mt-4 text-error">Couldn&apos;t load this page: {error}</p>}
      {!d && !error && <p className="mt-4 text-text-muted">Loading…</p>}
      {d && <section className="card mt-6 p-5"><LegalText doc={d} /></section>}
      <p className="mt-6 text-sm text-text-muted">
        <a className="text-accent-text hover:underline" href="/legal/terms">Terms of service</a> ·{' '}
        <a className="text-accent-text hover:underline" href="/legal/privacy">Privacy policy</a> ·{' '}
        <a className="text-accent-text hover:underline" href="/legal/aro-3d">ARO 3D terms</a>
      </p>
    </main>
  );
}
