'use client';

import { alert, confirm, prompt } from '@/lib/pidgin';
import { useEffect, useState } from 'react';
import { Model3dView } from './Model3dView';
import { ReadAloud, voiceoverLabel } from '@/components/ReadAloud';
import { type Asset, callFn, formatBytes, lyricsForVideo, type Plan, type Project } from '@/lib/api';
import { canBeDrawn, DrawSilicon } from './DrawSilicon';
import { ExplainFilm, hasFilm } from './ExplainFilm';
import { PlanCard } from './PlanCard';
import { Markdown } from './Markdown';
import { KindGlyph } from './Icons';
import { exportText } from '@/lib/export';
import { electronicsSummary, hasThumbnail } from '@/lib/office';
import { Clapperboard, FileDown, FolderArchive, Pencil, Scissors, TextCursorInput, Trash2, X } from 'lucide-react';
import { MoreMenu } from './HistoryView';

/** One Library item: its text, or its file through a short-lived link; rename, move, delete. */
export function AssetDialog({ assetId, onClose, onChanged }: { assetId: string; onClose: () => void; onChanged?: () => void }) {
  const [asset, setAsset] = useState<Asset | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [updatePlan, setUpdatePlan] = useState<string | null>(null);
  const [remakePlan, setRemakePlan] = useState<string | null>(null);

  useEffect(() => {
    callFn<{ asset: Asset }>('aro-assets', 'asset_get', { id: assetId }).then((r) => setAsset(r.asset)).catch((e) => setError(String(e.message ?? e)));
    callFn<{ projects: Project[] }>('aro-assets', 'project_list').then((r) => setProjects(r.projects)).catch(() => {});
  }, [assetId]);

  const run = async (step: () => Promise<unknown>, close = false) => {
    setBusy(true);
    try {
      await step();
      onChanged?.();
      if (close) onClose();
      else setAsset((await callFn<{ asset: Asset }>('aro-assets', 'asset_get', { id: assetId })).asset);
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[rgb(var(--aro-scrim))] sm:items-center" onClick={onClose}>
      <div className="card max-h-[90vh] w-full max-w-3xl overflow-y-auto p-5" onClick={(e) => e.stopPropagation()}>
        {error && <p className="text-error">{error}</p>}
        {!asset && !error && <p className="text-text-muted">Loading…</p>}
        {asset && (
          <>
            <div className="flex items-start gap-3">
              <h2 className="flex-1 text-xl font-bold">{asset.title}</h2>
              <button className="text-text-muted hover:text-text-primary" onClick={onClose} aria-label="Close"><X size={18} aria-hidden /></button>
            </div>
            <p className="text-sm text-text-muted">{asset.kind} · v{asset.current_version}{asset.bytes ? ` · ${formatBytes(asset.bytes)}` : ''}</p>
            <div className="mt-3 flex flex-wrap gap-2">
              {asset.has_file && (
                <button className="btn-primary" disabled={busy} onClick={() => run(async () => {
                  const { url } = await callFn<{ url: string }>('aro-assets', 'asset_url', { id: asset.id });
                  window.open(url, '_blank', 'noopener');
                })}>{asset.kind === 'video' ? 'Open in a new tab' : 'Open file'}</button>
              )}
              {asset.kind === 'image' && asset.source === 'job' && typeof asset.meta?.pdf_path === 'string' && (
                <button className="btn-ghost" title="Download the PDF for printing" disabled={busy} onClick={() => run(async () => {
                  window.open((await callFn<{ url: string }>('aro-assets', 'asset_url', { id: asset.id, as: 'pdf' })).url, '_blank', 'noopener');
                })}><FileDown size={14} aria-hidden className="mr-1.5 inline -mt-0.5" />PDF</button>
              )}
              {asset.text && <button className="btn-ghost" onClick={() => navigator.clipboard.writeText(asset.text ?? '')}>Copy</button>}
              {asset.text && !asset.has_file && (asset.kind === 'document' || asset.kind === 'text') && (
                [...(electronicsSummary(asset) ? [['zip', 'Design files']] as const : []), ['pdf', 'PDF'], ['docx', 'Word']] as const).map(([format, name]) => (
                <button key={format} className="btn-ghost" disabled={busy} onClick={() => run(async () => { window.open(await exportText(asset, format), '_blank', 'noopener'); })}>
                  {format === 'zip' ? <FolderArchive size={14} aria-hidden className="mr-1.5 inline -mt-0.5" /> : <FileDown size={14} aria-hidden className="mr-1.5 inline -mt-0.5" />}{name}
                </button>
              ))}
              {asset.text && (asset.kind === 'document' || asset.kind === 'text') && <ReadAloud text={asset.text} label />}
              {asset.meta?.document_kind === 'lyrics' && asset.text && (
                <button className="btn-ghost" onClick={async () => { await navigator.clipboard.writeText(lyricsForVideo(asset.text ?? '')); window.location.href = '/video-studio/?lyrics=1'; }}>
                  <Clapperboard size={14} aria-hidden className="mr-1.5 inline -mt-0.5" />Make lyric video
                </button>
              )}
              {asset.kind === 'video' && asset.has_file && asset.source !== 'job' && (
                <a className="btn-ghost" href={`/video-studio/shorts/?video=${asset.id}`}>
                  <Scissors size={14} aria-hidden className="mr-1.5 inline -mt-0.5" />Make shorts
                </a>
              )}
              <select className="rounded-full border border-border bg-surface px-3 py-2 text-sm" value={asset.project_id ?? ''} disabled={busy}
                onChange={(e) => run(() => callFn('aro-assets', 'asset_update', { id: asset.id, project_id: e.target.value || null }))}>
                <option value="">No project</option>
                {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <span className="ml-auto"><MoreMenu disabled={busy} items={[
                ...(asset.text != null && !asset.has_file && !hasFilm(asset) ? [{ label: 'Edit', icon: Pencil, onClick: () => setEditing(asset.text ?? '') }] : []),
                { label: 'Rename', icon: TextCursorInput, onClick: () => {
                  const title = prompt('New name', asset.title);
                  if (title?.trim()) run(() => callFn('aro-assets', 'asset_update', { id: asset.id, title: title.trim() }));
                } },
                { label: 'Delete', icon: Trash2, danger: true, onClick: () => {
                  if (confirm(`Delete "${asset.title}" and all its versions?`)) run(() => callFn('aro-assets', 'asset_delete', { id: asset.id }), true);
                } },
              ]} /></span>
            </div>
            {editing !== null && (
              <div className="mt-4">
                <textarea className="input min-h-[240px] font-mono text-sm" value={editing} onChange={(e) => setEditing(e.target.value)} />
                <div className="mt-2 flex gap-2">
                  <button className="btn-primary" disabled={busy || !editing.trim() || editing === asset.text} onClick={() => run(async () => {
                    await callFn('aro-assets', 'asset_save', { asset_id: asset.id, kind: asset.kind, version: { text: editing, mime: asset.mime } });
                    setEditing(null);
                  })}>Save new version</button>
                  <button className="btn-ghost" onClick={() => setEditing(null)}>Cancel</button>
                </div>
              </div>
            )}
            {!!asset.used_by?.length && (
              <div className="mt-4">
                <div className="font-semibold">Made into</div>
                <ul className="mt-1 space-y-1 text-sm">
                  {asset.used_by.map((u) => (
                    <li key={u.id} className="text-text-secondary">• {u.title}{u.stale && <span className="text-warning"> (made from version {u.made_from_version})</span>}</li>
                  ))}
                </ul>
                {asset.used_by.some((u) => u.stale) && !updatePlan && (
                  <div className="mt-2 flex items-center gap-3 rounded-xl border border-warning/40 bg-warning/10 p-3 text-sm">
                    <span className="flex-1">Some items were made from an older version. Update them to match this one?</span>
                    <button className="btn-primary" disabled={busy} onClick={() => run(async () => {
                      const r = await callFn<{ plan: Plan }>('aro-jobs', 'refresh_derived', { asset_id: asset.id });
                      setUpdatePlan(r.plan.id);
                    })}>Update</button>
                  </div>
                )}
                {updatePlan && <PlanCard planId={updatePlan} />}
              </div>
            )}
            {!!asset.links?.length && (
              <p className="mt-3 text-sm text-text-muted">Made from: {asset.links.map((l) => `${l.title} (v${l.to_version})`).join(', ')}</p>
            )}
            {asset.kind === 'image' && asset.has_file && <AssetImage id={asset.id} />}
            {hasFilm(asset) && <ExplainFilm key={asset.id} asset={asset} onChanged={() => run(async () => {})} />}
            {canBeDrawn(asset) && <DrawSilicon key={`silicon-${asset.id}`} asset={asset} onChanged={onChanged} />}
            {asset.kind === 'text' && hasThumbnail(asset) && <AssetSheet id={asset.id} />}
            {asset.kind === 'video' && asset.has_file && <AssetVideo id={asset.id} aspect={String(asset.meta?.aspect ?? '16:9')} />}
            {asset.kind === 'video' && voiceoverLabel(asset.meta) && <p className="mt-2 text-sm text-text-muted">{voiceoverLabel(asset.meta)}</p>}
            {asset.kind === 'model3d' && asset.has_file && <Model3dView id={asset.id} title={asset.title} meta={asset.meta} />}
            {asset.kind === 'video' && asset.meta?.storyboard && (
              <div className="mt-4">
                <div className="font-semibold">Make it in another shape</div>
                <p className="text-sm text-text-muted">Same words, look and timing, laid out again for the new shape.</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {SHAPES.filter(([aspect]) => aspect !== asset.meta?.aspect).map(([aspect, name]) => (
                    <button key={aspect} className="btn-ghost" disabled={busy || !!remakePlan} onClick={() => run(async () => {
                      const r = await callFn<{ plan: Plan }>('aro-jobs', 'video_remake', { asset_id: asset.id, aspect });
                      setRemakePlan(r.plan.id);
                    })}>{name} {aspect}</button>
                  ))}
                </div>
                {remakePlan && <PlanCard planId={remakePlan} />}
              </div>
            )}
            {/* The steps of an explanation already hold its text. */}
            {asset.text && !asset.meta?.film_made && <div className="mt-4 rounded-xl border border-border bg-canvas p-4 text-sm"><Markdown text={asset.text} /></div>}
          </>
        )}
      </div>
    </div>
  );
}

function AssetImage({ id }: { id: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { callFn<{ url: string }>('aro-assets', 'asset_url', { id, as: 'small' }).then((r) => setUrl(r.url)).catch(() => {}); }, [id]);
  // eslint-disable-next-line @next/next/no-img-element
  return url ? <img src={url} alt="" className="mt-4 max-h-[60vh] rounded-xl" /> : null;
}

/** The result sheet of an electronics design; it opens large in a new tab. */
function AssetSheet({ id }: { id: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => { callFn<{ posters: Record<string, string> }>('aro-assets', 'poster_urls', { ids: [id] }).then((r) => setUrl(r.posters[id] ?? null)).catch(() => {}); }, [id]);
  if (!url) return null;
  return (
    <a href={url} target="_blank" rel="noreferrer" title="Open large" className="mt-4 block overflow-hidden rounded-xl border border-border bg-raised">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={url} alt="Result sheet" className="w-full" />
    </a>
  );
}

const SHAPES: [string, string][] = [['16:9', 'Wide'], ['9:16', 'Vertical'], ['1:1', 'Square']];

/** Plays a video asset in the page, with its poster frame first. */
function AssetVideo({ id, aspect }: { id: string; aspect: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const [poster, setPoster] = useState<string | undefined>();
  useEffect(() => {
    callFn<{ url: string }>('aro-assets', 'asset_url', { id }).then((r) => setUrl(r.url)).catch(() => {});
    callFn<{ posters: Record<string, string> }>('aro-assets', 'poster_urls', { ids: [id] }).then((r) => setPoster(r.posters[id])).catch(() => {});
  }, [id]);
  const ratio = aspect === '9:16' ? '9 / 16' : aspect === '1:1' ? '1 / 1' : '16 / 9';
  return (
    <video
      key={url ?? 'none'} src={url ?? undefined} poster={poster} controls playsInline preload="metadata"
      className="mx-auto mt-4 max-h-[60vh] max-w-full rounded-xl bg-black" style={{ aspectRatio: ratio }}
    />
  );
}


export function AssetRow({ asset, onClick, posterUrl }: { asset: Asset; onClick: () => void; posterUrl?: string }) {
  return (
    <button onClick={onClick} className="card flex w-full items-center gap-4 p-3 text-left hover:border-accent/60">
      {posterUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={posterUrl} alt="" className="h-12 w-12 shrink-0 rounded-xl bg-black object-cover" />
      ) : (
        <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-accent/15"><KindGlyph kind={asset.kind} size={22} /></span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-semibold">{asset.title}</span>
        <span className="block text-xs text-text-muted">
          {asset.kind}{asset.current_version > 1 ? ` · v${asset.current_version}` : ''}{asset.bytes ? ` · ${formatBytes(asset.bytes)}` : ''} · {new Date(asset.updated_at).toLocaleDateString()}
        </span>
      </span>
      <span className="text-text-muted">›</span>
    </button>
  );
}
