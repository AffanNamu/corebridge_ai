'use client';

import Link from 'next/link';
import { Shell } from '@/components/Shell';
import { RequireAuth } from '@/lib/auth';
import { StatusBadge } from '@/components/StatusBadge';
import { STUDIOS } from '@/lib/studios';

export default function StudiosPage() {
  return (
    <RequireAuth>
      <Shell>
        <div className="mx-auto max-w-6xl p-6">
          <h1 className="text-4xl font-bold">Studios</h1>
          <p className="mt-2 text-text-secondary">Specialized AI workspaces for creation, production and development.</p>
          <div className="mt-6 grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
            {STUDIOS.map((s) => (
              <Link key={s.id} href={s.href ?? `/studio/?id=${s.id}`} className="flex aspect-[0.9] flex-col rounded-card border p-4 transition hover:brightness-110"
                style={{ borderColor: `${s.colors[0]}99`, background: `linear-gradient(135deg, ${s.colors[0]}55, ${s.colors[1]}1f)` }}>
                <div className="flex justify-end"><StatusBadge status={s.status} /></div>
                <div className="flex flex-1 items-center justify-center text-6xl">{s.emoji}</div>
                <div className="text-lg font-bold">{s.name}</div>
                <div className="text-sm text-text-secondary">{s.tagline}</div>
              </Link>
            ))}
          </div>
        </div>
      </Shell>
    </RequireAuth>
  );
}
