'use client';

import { Images, X } from 'lucide-react';
import { useEffect, useState } from 'react';

export interface ProofPicture {
  path: string;
  view: 'desktop' | 'phone';
  url: string;
  commit?: string;
  outdated?: boolean;
}

/** Which version a picture shows. A picture without one was taken before the work was pushed. */
const version = (p: ProofPicture) => (p.commit ? p.commit.slice(0, 7) : p.outdated ? 'before the last changes' : 'not pushed yet');

/** The page's address, or plain words for the first one. */
const pageName = (path: string) => (path === '/' ? 'First page' : path);

/** Screenshots of the real product, taken by ARO in a browser: tap one to see it whole. */
export function ProofPictures({ pictures }: { pictures: ProofPicture[] }) {
  const shown = pictures.filter((p) => p.url.startsWith('https://'));
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => {
    if (open === null) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(null);
      if (e.key === 'ArrowRight') setOpen((i) => Math.min(shown.length - 1, (i ?? 0) + 1));
      if (e.key === 'ArrowLeft') setOpen((i) => Math.max(0, (i ?? 0) - 1));
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [open, shown.length]);
  if (!shown.length) return null;
  const big = open === null ? undefined : shown[open];
  return (
    <div className="mt-3">
      <p className="flex items-center gap-1.5 text-xs text-text-muted"><Images size={14} aria-hidden />Pictures of the real product, not drawings</p>
      <div className="mt-1.5 flex gap-2 overflow-x-auto pb-1">
        {shown.map((p, i) => (
          <button key={p.url} type="button" onClick={() => setOpen(i)} className="shrink-0 text-left" aria-label={`Open the picture of ${p.path}`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={p.url} alt={`${p.path}, ${p.view === 'phone' ? 'phone' : 'computer'}`} loading="lazy"
              className={`h-32 rounded-lg border border-border bg-raised object-cover object-top ${p.view === 'phone' ? 'w-16' : 'w-52'}`} />
            <span className={`mt-1 block truncate text-xs text-text-muted ${p.view === 'phone' ? 'w-16' : 'w-52'}`}>{pageName(p.path)}</span>
          </button>
        ))}
      </div>
      {big && (
        <div role="dialog" aria-modal="true" aria-label="Picture" className="fixed inset-0 z-50 flex flex-col bg-black/95 p-4" onClick={() => setOpen(null)}>
          <div className="flex items-center gap-3 text-sm text-white">
            <span>{pageName(big.path)}</span>
            <span>{big.view === 'phone' ? 'Phone' : 'Computer'}</span>
            <span className="opacity-70">{version(big)}</span>
            <button type="button" autoFocus className="ml-auto flex h-11 w-11 items-center justify-center rounded-full bg-white/10" aria-label="Close" onClick={() => setOpen(null)}><X size={18} aria-hidden /></button>
          </div>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={big.url} alt={big.path} className="m-auto max-h-[85vh] max-w-full rounded-lg object-contain" onClick={(e) => e.stopPropagation()} />
        </div>
      )}
    </div>
  );
}
