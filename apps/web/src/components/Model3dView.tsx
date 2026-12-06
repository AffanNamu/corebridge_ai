'use client';

import { useEffect, useRef, useState } from 'react';
import { callFn } from '@/lib/api';
import { ARO3D_LABEL, loadModelViewer } from '@/lib/model3d';

/** Shows an ARO 3D model (GLB) in the page: drag to turn, scroll to zoom. */
export function Model3dView({ id, title }: { id: string; title: string }) {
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
    for (const [k, v] of Object.entries({ src: url, alt: title, 'camera-controls': '', 'auto-rotate': '', 'shadow-intensity': '1', exposure: '1.05' })) el.setAttribute(k, v);
    el.setAttribute('style', 'width:100%;height:100%;background:rgb(var(--aro-surface))');
    box.current.replaceChildren(el);
  }, [url, title]);
  return (
    <div className="mt-3">
      <div ref={box} className="aspect-square w-full overflow-hidden rounded-card border border-border bg-surface">
        <div className="flex h-full items-center justify-center text-sm text-text-muted">{error ? `Couldn't open the model: ${error}` : 'Loading the model…'}</div>
      </div>
      {url && <a className="btn-ghost mt-2 inline-block" href={url} download>⬇ Download GLB</a>}
      <p className="mt-2 text-xs text-text-muted">{ARO3D_LABEL}</p>
    </div>
  );
}
