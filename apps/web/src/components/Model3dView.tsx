'use client';

import { useEffect, useRef, useState } from 'react';
import { callFn } from '@/lib/api';
import { Download } from 'lucide-react';
import { ARO3D_LABEL, loadModelViewer, photoPrepSummary, reviewSummary, viewableGlb } from '@/lib/model3d';

/** Shows an ARO 3D model (GLB) in the page: drag to turn, scroll to zoom. */
export function Model3dView({ id, title, meta }: { id: string; title: string; meta?: Record<string, any> }) {
  const prep = photoPrepSummary(meta);
  const review = reviewSummary(meta);
  const box = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    callFn<{ url: string }>('aro-assets', 'asset_url', { id }).then((r) => setUrl(r.url)).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  }, [id]);
  useEffect(() => {
    if (!url || !box.current) return;
    loadModelViewer();
    const el = document.createElement('model-viewer');
    for (const [k, v] of Object.entries({ alt: title, 'camera-controls': '', 'auto-rotate': '', 'shadow-intensity': '1', exposure: '1.05' })) el.setAttribute(k, v);
    el.setAttribute('style', 'width:100%;height:100%;background:rgb(var(--aro-surface))');
    box.current.replaceChildren(el);
    let shown: string | null = null;
    viewableGlb(url).catch(() => url).then((u) => { shown = u; el.setAttribute('src', u); });
    return () => { if (shown?.startsWith('blob:')) URL.revokeObjectURL(shown); };
  }, [url, title]);
  return (
    <div className="mt-3">
      <div ref={box} className="aspect-square w-full overflow-hidden rounded-card border border-border bg-surface">
        <div className="flex h-full items-center justify-center text-sm text-text-muted">{error ? `Couldn't open the model: ${error}` : 'Loading the model…'}</div>
      </div>
      {url && <a className="btn-ghost mt-2 inline-flex items-center gap-1.5" href={url} download><Download size={16} aria-hidden />Download GLB</a>}
      {(prep || review) && (
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          {prep && <><dt className="text-text-muted">Photo</dt><dd className="text-text-secondary">{prep}</dd></>}
          {review && <><dt className="text-text-muted">ARO review</dt><dd className="text-text-secondary">{review}</dd></>}
        </dl>
      )}
      <p className="mt-2 text-xs text-text-muted">{ARO3D_LABEL}</p>
    </div>
  );
}
