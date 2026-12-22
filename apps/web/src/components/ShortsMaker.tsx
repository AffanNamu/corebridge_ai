'use client';

import { alert } from '@/lib/pidgin';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AssetDialog, AssetRow } from '@/components/AssetDialog';
import { PlanCard } from '@/components/PlanCard';
import { type Asset, callFn, formatBytes, type Plan, uploadToLibrary } from '@/lib/api';
import { useTermsGate } from '@/components/TermsDialog';
import { browserCountry } from '@/lib/model3d';
import { ArrowLeft, Scissors, Upload } from 'lucide-react';

/** The same limits as the engine (supabase/functions/_shared/clips.ts). */
const MAX_VIDEO = 50 * 1024 * 1024;
const LENGTHS = [15, 30, 45, 60];
const CLIPS_LABEL = 'ARO Clips 1.0';

const isClip = (a: Asset) => a.source === 'job' && a.meta?.engine === CLIPS_LABEL;
const isSource = (a: Asset) => a.kind === 'video' && a.has_file && a.source !== 'job' && /^video\//.test(a.mime ?? '');

/** Make shorts (ARO Clips, docs/ARO_CLIPS.md): a long video the user uploaded becomes vertical 9:16 shorts with captions. */
export function ShortsMaker() {
  const [videos, setVideos] = useState<Asset[]>([]);
  const [chosen, setChosen] = useState<string | null>(null);
  const [count, setCount] = useState(3);
  const [seconds, setSeconds] = useState(30);
  const [captions, setCaptions] = useState(true);
  const [brief, setBrief] = useState('');
  const [prices, setPrices] = useState<{ scan: number; clip: number } | null>(null);
  const [planIds, setPlanIds] = useState<string[]>([]);
  const [busy, setBusy] = useState<'upload' | 'start' | null>(null);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(() => callFn<{ assets: Asset[] }>('aro-assets', 'asset_list', { kind: 'video', limit: 100 }).then((r) => {
    setVideos(r.assets);
    setChosen((c) => c ?? r.assets.find(isSource)?.id ?? null);
    const ids = r.assets.filter((a) => a.meta?.poster_path).map((a) => a.id).slice(0, 50);
    if (ids.length) callFn<{ posters: Record<string, string> }>('aro-assets', 'poster_urls', { ids }).then((p) => setThumbs(p.posters)).catch(() => {});
  }).catch(() => {}), []);
  useEffect(() => {
    load();
    const asked = new URLSearchParams(window.location.search).get('video');
    if (asked) setChosen(asked);
    callFn<{ engines: { id: string; credits_per_job: number }[] }>('aro-jobs', 'engines').then((r) => {
      const scan = r.engines.find((e) => e.id === 'video.clips')?.credits_per_job;
      const clip = r.engines.find((e) => e.id === 'video.clip')?.credits_per_job;
      if (scan != null && clip != null) setPrices({ scan, clip });
    }).catch(() => {});
  }, [load]);

  const sources = videos.filter(isSource);
  const shorts = videos.filter(isClip);
  const { gate, dialog } = useTermsGate();

  const upload = async (file: File | undefined) => {
    if (!file) return;
    if (!file.type.startsWith('video/')) return alert('Choose a video file (MP4, MOV or WebM).');
    if (file.size > MAX_VIDEO) return alert(`${file.name} is ${formatBytes(file.size)}. Videos can be up to 50 MB for now: trim it or export it at a lower quality.`);
    setBusy('upload');
    try {
      const asset = await uploadToLibrary(file);
      setChosen(asset.id);
      await load();
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  const start = async () => {
    if (!chosen) return alert('Choose or upload a video first.');
    setBusy('start');
    try {
      const r = await gate(() => callFn<{ plan: Plan }>('aro-jobs', 'kit_submit', {
        kit: 'clips', ...(browserCountry() ? { country: browserCountry() } : {}),
        input: { asset_id: chosen, count, seconds, captions, ...(brief.trim() ? { brief: brief.trim() } : {}) },
      }));
      setPlanIds((old) => [r.plan.id, ...old]);
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {dialog}
      <div className="mx-auto max-w-3xl p-6">
        <Link href="/video-studio/" className="inline-flex items-center gap-1 text-sm text-text-secondary hover:text-text-primary">
          <ArrowLeft size={14} aria-hidden />Video Studio
        </Link>
        <h1 className="mt-2 flex items-center gap-3 text-3xl font-bold"><Scissors size={28} aria-hidden className="text-accent-text" />Make shorts</h1>
        <p className="mt-1 text-text-secondary">
          Give ARO a long video (a podcast, a talk, a stream, a lesson). It listens to all of it, picks the best moments and turns
          each into a vertical 9:16 short with word-by-word captions, framed on the speaker.
        </p>

        <div className="mt-5 studio-panel">
          <h3 className="font-semibold">1. Your video</h3>
          {sources.length > 0 ? (
            <div className="mt-2 space-y-2" role="radiogroup" aria-label="Video to cut">
              {sources.slice(0, 8).map((v) => (
                <label key={v.id} className={`card flex cursor-pointer items-center gap-3 p-3 ${chosen === v.id ? 'border-accent' : ''}`}>
                  <input type="radio" name="video" checked={chosen === v.id} onChange={() => setChosen(v.id)} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{v.title}</span>
                    <span className="block text-xs text-text-muted">{formatBytes(v.bytes)} · {new Date(v.updated_at).toLocaleDateString()}</span>
                  </span>
                </label>
              ))}
            </div>
          ) : <p className="mt-2 text-sm text-text-muted">No videos in your Library yet. Upload one below.</p>}
          <label className={`btn-ghost mt-3 inline-flex cursor-pointer items-center ${busy ? 'pointer-events-none opacity-60' : ''}`}>
            <Upload size={16} aria-hidden className="mr-1.5" />{busy === 'upload' ? 'Uploading…' : 'Upload a video'}
            <input className="sr-only" type="file" accept="video/mp4,video/quicktime,video/webm,video/x-matroska" disabled={!!busy}
              onChange={(e) => { upload(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          <p className="mt-1 text-xs text-text-muted">Up to 50 MB and 60 minutes. Only use videos you made or have the right to edit.</p>

          <h3 className="mt-5 font-semibold">2. How many shorts</h3>
          <div className="mt-2 flex gap-2">
            {[1, 2, 3, 4].map((n) => <button key={n} className={n === count ? 'btn-primary' : 'btn-ghost'} onClick={() => setCount(n)}>{n}</button>)}
          </div>
          <h3 className="mt-4 font-semibold">Length of each</h3>
          <div className="mt-2 flex flex-wrap gap-2">
            {LENGTHS.map((s) => <button key={s} className={s === seconds ? 'btn-primary' : 'btn-ghost'} onClick={() => setSeconds(s)}>About {s} s</button>)}
          </div>
          <label className="mt-4 flex items-center gap-2">
            <input type="checkbox" checked={captions} onChange={(e) => setCaptions(e.target.checked)} />
            <span>Captions (the spoken words, highlighted as they are said)</span>
          </label>
          <label className="mt-4 block text-sm font-semibold" htmlFor="clips-brief">What to look for (optional)</label>
          <input id="clips-brief" className="input mt-2" maxLength={500} value={brief} onChange={(e) => setBrief(e.target.value)}
            placeholder="The funniest parts, or tips about saving money" />

          <p className="mt-4 text-sm text-text-secondary">
            {prices ? `${prices.scan + prices.clip * count} credits: ${prices.scan} to find the moments and ${prices.clip} for each short. ` : ''}
            A 10-minute video takes about 5 minutes. A short that can&apos;t be made costs nothing.
          </p>
          <div className="mt-3 text-right">
            <button className="btn-primary" disabled={!!busy || !chosen} onClick={start}>
              <Scissors size={16} aria-hidden className="mr-1.5 inline -mt-0.5" />{busy === 'start' ? 'Starting…' : count > 1 ? `Make ${count} shorts` : 'Make the short'}
            </button>
          </div>
          {planIds.map((id) => <PlanCard key={id} planId={id} onOpenAsset={(a) => { setOpen(a); load(); }} />)}
        </div>
        <p className="mt-3 text-xs text-text-muted">
          Speech is recognised in about 99 languages; it is most accurate in widely spoken ones, so check the captions before you post.
          You can also ask in the chat: &quot;make 3 shorts from my podcast&quot;.
        </p>

        <h2 className="mb-3 mt-8 text-xl font-semibold">Your shorts</h2>
        {shorts.length === 0 ? <p className="text-text-muted">No shorts yet.</p>
          : <div className="space-y-3">{shorts.map((a) => <AssetRow key={a.id} asset={a} posterUrl={thumbs[a.id]} onClick={() => setOpen(a.id)} />)}</div>}
      </div>
      {open && <AssetDialog assetId={open} onClose={() => setOpen(null)} onChanged={load} />}
    </>
  );
}
