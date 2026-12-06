'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { Shell } from '@/components/Shell';
import { RequireAuth } from '@/lib/auth';
import { STUDIOS, studioTint } from '@/lib/studios';
import { StatusBadge } from '@/components/StatusBadge';
import { JobStateGlyph, StudioGlyph } from '@/components/Icons';

function StudioInfo() {
  const id = useSearchParams()?.get('id');
  const s = STUDIOS.find((x) => x.id === id);
  if (!s) return <p className="p-6">That Studio does not exist.</p>;
  const live = s.status !== 'coming_soon';
  return (
    <div className="mx-auto max-w-2xl p-6">
      <div className="rounded-card border p-8 text-center" style={studioTint(s)}>
        <div className="flex justify-center"><StudioGlyph id={s.id} size={72} /></div>
        <h1 className="mt-3 text-2xl font-bold">{s.name}</h1>
        <p className="mt-1 text-text-secondary">{s.tagline}</p>
        <div className="mt-3"><StatusBadge status={s.status} /></div>
      </div>
      <h2 className="mt-6 text-lg font-semibold">{live ? 'What you can do' : 'What it will do'}</h2>
      <ul className="mt-2 space-y-2 text-text-secondary">{s.capabilities.map((c) => <li key={c} className="flex items-start gap-2"><span className="pt-0.5"><JobStateGlyph state={live ? 'completed' : 'planned'} /></span>{c}</li>)}</ul>
      <div className="card mt-5 p-4 text-sm text-text-secondary">{s.note}</div>
      <div className="mt-6 flex flex-wrap gap-3">
        {s.href && <Link href={s.href} className="btn-primary">Open {s.name}</Link>}
        <Link href={`/chat/?prompt=${encodeURIComponent(`I want to make something for the ${s.name}. Help me plan it step by step: ask me what you need to know.`)}`} className="btn-ghost">
          {live ? 'Ask ARO AI in chat' : 'Plan it with ARO AI in chat for now'}
        </Link>
      </div>
    </div>
  );
}

export default function StudioPage() {
  return <RequireAuth><Shell><Suspense><StudioInfo /></Suspense></Shell></RequireAuth>;
}
