'use client';

import { alert } from '@/lib/pidgin';
import { Download, FileSpreadsheet, Maximize2, PlayCircle, Presentation } from 'lucide-react';
import { useEffect, useState } from 'react';
import { type Asset, callFn, functionsUrl } from '@/lib/api';
import { firebase } from '@/lib/firebase';
import { electronicsSummary, hasThumbnail, isSlides, isSpreadsheet, officeSummary } from '@/lib/office';
import { KindGlyph } from './Icons';

/** Where a finished result is kept, by kind: the Studio it belongs to, or the Library. */
export function resultHome(kind: string): string {
  return ({ image: 'Image Studio', video: 'Video Studio', audio: 'Music Studio', model3d: '3D Studio', code: 'Code Studio' } as Record<string, string>)[kind] ?? 'Library';
}

/** Text results have no file: they download as a Word document (export-artifact). */
async function exportDocx(a: Asset): Promise<string> {
  const full = a.text == null ? (await callFn<{ asset: Asset }>('aro-assets', 'asset_get', { id: a.id })).asset : a;
  const token = await firebase().auth.currentUser?.getIdToken();
  const res = await fetch(`${functionsUrl()}/export-artifact`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ artifactId: full.id, title: full.title, content: full.text ?? full.preview ?? '', format: 'docx' }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || typeof body.url !== 'string') throw new Error(body.error ?? `Export failed (${res.status})`);
  return body.url;
}

/** A finished result inside the chat: a preview (picture, video poster, 3D render or the first lines of text), Download
 *  and Open. The result is already saved in its Studio and the Library. */
export function ChatResult({ assetId, onOpen, loaded }: { assetId: string; onOpen?: (assetId: string) => void; loaded?: Asset }) {
  const [asset, setAsset] = useState<Asset | null>(loaded ?? null);
  const [picture, setPicture] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (loaded) return;
    let live = true;
    (async () => {
      try {
        const { asset: a } = await callFn<{ asset: Asset }>('aro-assets', 'asset_get', { id: assetId });
        let pic: string | null = null;
        if (a.kind === 'image' && a.has_file) pic = (await callFn<{ url: string }>('aro-assets', 'asset_url', { id: a.id })).url;
        else if (hasThumbnail(a)) {
          pic = (await callFn<{ posters: Record<string, string> }>('aro-assets', 'poster_urls', { ids: [a.id] })).posters[a.id] ?? null;
        }
        if (live) { setAsset(a); setPicture(pic); }
      } catch (e) {
        if (live) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => { live = false; };
  }, [assetId, loaded]);

  if (!asset) {
    return error
      ? <p className="mt-2 text-xs text-text-muted">Couldn&apos;t show the result: {error}</p>
      : <div className="mt-2 h-1 overflow-hidden rounded bg-border"><div className="h-full w-1/3 animate-pulse bg-button" /></div>;
  }

  const download = async () => {
    setBusy(true);
    try {
      const url = asset.has_file ? (await callFn<{ url: string }>('aro-assets', 'asset_url', { id: asset.id })).url : await exportDocx(asset);
      window.open(url, '_blank', 'noopener');
    } catch (e) {
      alert(`Couldn't download: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const open = () => onOpen?.(asset.id);
  const preview = (asset.preview ?? officeSummary(asset) ?? '').trim();

  return (
    <div className="mt-2 overflow-hidden rounded-xl border border-border bg-surface">
      {picture && (
        <button type="button" onClick={open} className="relative block w-full bg-canvas">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={picture} alt={asset.title} className={`w-full ${asset.kind === 'image' ? 'max-h-96 object-contain' : asset.kind === 'text' ? 'max-h-[28rem] bg-white object-contain' : 'aspect-video object-cover'}`} />
          {asset.kind === 'video' && <PlayCircle size={52} aria-hidden className="absolute inset-0 m-auto text-white/90" />}
        </button>
      )}
      {!picture && preview && (
        <button type="button" onClick={open} className="block w-full px-3 pt-3 text-left text-sm text-text-secondary">
          <span className="line-clamp-5 whitespace-pre-line">{preview}</span>
        </button>
      )}
      <div className="flex items-center gap-2 px-3 py-2">
        {isSlides(asset.mime) ? <Presentation size={16} aria-hidden className="text-text-muted" />
          : isSpreadsheet(asset.mime) ? <FileSpreadsheet size={16} aria-hidden className="text-text-muted" />
          : <KindGlyph kind={asset.kind} size={16} className="text-text-muted" />}
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm font-semibold text-text-primary">{asset.title}</div>
          <div className="text-xs text-text-muted">{electronicsSummary(asset) ?? `Saved in ${resultHome(asset.kind)}`}</div>
        </div>
        <button type="button" className="rounded-lg p-2 text-accent-text hover:bg-raised" title="Download" aria-label="Download" disabled={busy} onClick={download}>
          <Download size={18} aria-hidden className={busy ? 'animate-pulse' : ''} />
        </button>
        {onOpen && (
          <button type="button" className="rounded-lg p-2 text-text-secondary hover:bg-raised" title="Open" aria-label="Open" onClick={open}>
            <Maximize2 size={16} aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}
