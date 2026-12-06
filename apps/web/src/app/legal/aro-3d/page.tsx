'use client';

import { useEffect, useState } from 'react';
import { LegalText } from '@/components/TermsDialog';
import { getTerms, type LegalDoc } from '@/lib/terms';

/** The ARO 3D terms and the Tencent licence published with them. Public: no sign-in needed. */
export default function Aro3dTermsPage() {
  const [terms, setTerms] = useState<LegalDoc | null>(null);
  const [licence, setLicence] = useState<LegalDoc | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const fail = (e: unknown) => setError(e instanceof Error ? e.message : String(e));
    getTerms('aro-3d').then(setTerms, fail);
    getTerms('tencent-flashvdm-license').then(setLicence, fail);
  }, []);

  return (
    <main className="mx-auto max-w-3xl p-6 sm:p-8">
      <h1 className="text-3xl font-bold text-text-primary">{terms?.title ?? 'ARO 3D terms of use'}</h1>
      {terms && <p className="mt-1 text-sm text-text-muted">Version {terms.version}</p>}
      {error && <p className="mt-4 text-error">Couldn&apos;t load the terms: {error}</p>}
      {!terms && !error && <p className="mt-4 text-text-muted">Loading…</p>}
      {terms && <section className="card mt-6 p-5"><LegalText doc={terms} /></section>}
      {licence && (
        <section id="licence" className="card mt-6 p-5">
          <h2 className="text-xl font-bold text-text-primary">{licence.title}</h2>
          <div className="mt-3"><LegalText doc={licence} /></div>
        </section>
      )}
    </main>
  );
}
