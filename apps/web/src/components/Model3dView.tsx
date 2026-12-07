'use client';

import { useEffect, useRef, useState } from 'react';
import { callFn } from '@/lib/api';
import { Download, Plus } from 'lucide-react';
import { loadModelViewer, MODEL_FORMAT_USES, type ModelConversion, type ModelFile, modelLabel, photoPrepSummary, reviewSummary, viewableGlb } from '@/lib/model3d';

/** Shows a 3D model (GLB) in the page: drag to turn, scroll to zoom. Downloads in every format the model has
 *  (FBX for Unity and game engines, OBJ, STL for printing), and buttons that make the missing ones. */
export function Model3dView({ id, title, meta }: { id: string; title: string; meta?: Record<string, any> }) {
  const prep = photoPrepSummary(meta);
  const review = reviewSummary(meta);
  const box = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [files, setFiles] = useState<ModelFile[]>([]);
  const [canConvert, setCanConvert] = useState(false);
  const [making, setMaking] = useState<string | null>(null);
  const [convertError, setConvertError] = useState<string | null>(null);
  useEffect(() => {
    callFn<{ url: string }>('aro-assets', 'asset_url', { id }).then((r) => setUrl(r.url)).catch((e) => setError(e instanceof Error ? e.message : String(e)));
    callFn<{ files: ModelFile[]; converting: boolean; can_convert: boolean }>('aro-assets', 'model_files', { id })
      .then((r) => {
        setFiles(r.files ?? []);
        setCanConvert(!!r.can_convert);
        if (r.converting) void convert(null);
      })
      .catch(() => { /* older servers: the GLB download still works */ });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  /** Starts making `format` (or, with null, checks a conversion already running) and checks back every 5 s. */
  async function convert(format: string | null) {
    setMaking(format ?? '');
    setConvertError(null);
    try {
      for (let tries = 0; tries < 60; tries++) {
        const r = await callFn<ModelConversion>('aro-assets', 'model_convert', { id, ...(format && tries === 0 ? { formats: [format] } : {}) });
        if (r.status === 'done') { setFiles(r.files ?? []); return; }
        if (r.status === 'failed') { setConvertError(r.error ?? "The conversion didn't work."); return; }
        await new Promise((ok) => setTimeout(ok, 5_000));
      }
      setConvertError('This is taking longer than usual. Open the model again in a few minutes.');
    } catch (e) {
      setConvertError(e instanceof Error ? e.message : String(e));
    } finally {
      setMaking(null);
    }
  }
  const missing = MODEL_FORMAT_USES.filter(([f]) => !files.some((x) => x.format === f));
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
      <div className="mt-2 flex flex-wrap gap-2">
        {url && <a className="btn-ghost inline-flex items-center gap-1.5" href={url} download><Download size={16} aria-hidden />Download GLB</a>}
        {files.map((f) => (
          <a key={f.format} className="btn-ghost inline-flex items-center gap-1.5" href={f.url} download title={f.use}><Download size={16} aria-hidden />Download {f.label}</a>
        ))}
      </div>
      {files.length > 0 && <p className="mt-1 text-xs text-text-muted">{files.map((f) => `${f.label}: ${f.use}`).join(' · ')}</p>}
      {making !== null ? (
        <p className="mt-2 text-sm text-text-secondary" role="status">
          {making ? `Making ${MODEL_FORMAT_USES.find(([f]) => f === making)?.[1] ?? making}… this takes a few seconds.` : 'Making the other formats…'}
        </p>
      ) : canConvert && missing.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <span className="text-text-secondary">Get it as</span>
          {missing.map(([f, label, use]) => (
            <button key={f} type="button" className="btn-ghost inline-flex items-center gap-1" onClick={() => void convert(f)}>
              <Plus size={14} aria-hidden />{label} · {use}
            </button>
          ))}
        </div>
      )}
      {convertError && <p className="mt-2 text-sm text-error">{convertError}</p>}
      {(prep || review) && (
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          {prep && <><dt className="text-text-muted">Photo</dt><dd className="text-text-secondary">{prep}</dd></>}
          {review && <><dt className="text-text-muted">ARO review</dt><dd className="text-text-secondary">{review}</dd></>}
        </dl>
      )}
      <p className="mt-2 text-xs text-text-muted">{modelLabel(meta)}</p>
    </div>
  );
}
