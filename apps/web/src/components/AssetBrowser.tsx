'use client';

import { alert } from '@/lib/pidgin';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type Asset, callFn, uploadToLibrary } from '@/lib/api';
import { AssetDialog, AssetRow } from './AssetDialog';

const KINDS: [string | null, string][] = [[null, 'All'], ['text', 'Text'], ['code', 'Code'], ['image', 'Images'], ['audio', 'Audio'], ['video', 'Video'], ['model3d', '3D'], ['document', 'Documents'], ['dataset', 'Data']];

/** All assets, filtered by kind and searchable; upload adds a file. */
export function AssetBrowser({ projectId, emptyText }: { projectId?: string; emptyText: string }) {
  const [kind, setKind] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [assets, setAssets] = useState<Asset[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [posters, setPosters] = useState<Record<string, string>>({});
  const input = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const r = await callFn<{ assets: Asset[] }>('aro-assets', 'asset_list', { ...(kind ? { kind } : {}), ...(projectId ? { project_id: projectId } : {}), ...(q.trim() ? { query: q.trim() } : {}), limit: 200 });
      setAssets(r.assets);
      setError(null);
      const videos = r.assets.filter((a) => (a.kind === 'video' && a.meta?.poster_path) || (a.kind === 'model3d' && a.meta?.thumbnail_path)).map((a) => a.id).slice(0, 50);
      if (videos.length) callFn<{ posters: Record<string, string> }>('aro-assets', 'poster_urls', { ids: videos }).then((p) => setPosters(p.posters)).catch(() => {});
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [kind, q, projectId]);
  useEffect(() => { const t = setTimeout(load, q ? 300 : 0); return () => clearTimeout(t); }, [load, q]);

  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true);
    try {
      for (const f of Array.from(files)) await uploadToLibrary(f, projectId);
      await load();
    } catch (e) {
      alert(`Couldn't upload: ${e instanceof Error ? e.message : e}`);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {KINDS.map(([k, label]) => (
          <button key={label} onClick={() => setKind(k)} className={`rounded-full border px-3 py-1 text-sm ${kind === k ? 'border-accent bg-accent/15 text-text-primary' : 'border-border text-text-secondary'}`}>{label}</button>
        ))}
        <input className="input ml-auto max-w-xs py-2" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn-primary" disabled={uploading} onClick={() => input.current?.click()}>{uploading ? 'Uploading…' : 'Upload'}</button>
        <input ref={input} type="file" multiple hidden onChange={(e) => { upload(e.target.files); e.target.value = ''; }} />
      </div>
      <div className="mt-4 space-y-3">
        {error && <p className="text-error">Couldn&apos;t load: {error} <button className="underline" onClick={load}>Try again</button></p>}
        {!assets && !error && <p className="text-text-muted">Loading…</p>}
        {assets?.length === 0 && <p className="py-10 text-center text-text-muted">{kind ? 'Nothing of this kind yet.' : emptyText}</p>}
        {assets?.map((a) => <AssetRow key={a.id} asset={a} posterUrl={posters[a.id]} onClick={() => setOpen(a.id)} />)}
      </div>
      {open && <AssetDialog assetId={open} onClose={() => setOpen(null)} onChanged={load} />}
    </div>
  );
}
