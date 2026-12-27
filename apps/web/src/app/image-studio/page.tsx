'use client';

import { alert } from '@/lib/pidgin';
import { takeStudioPrefill } from '@/lib/studio_hint';
import { useCallback, useEffect, useState } from 'react';
import { AssetDialog, AssetRow } from '@/components/AssetDialog';
import { PlanCard } from '@/components/PlanCard';
import { Shell } from '@/components/Shell';
import { type Asset, callFn, type Plan } from '@/lib/api';
import { RequireAuth } from '@/lib/auth';
import { useTermsGate } from '@/components/TermsDialog';
import { browserCountry, uploadForJob } from '@/lib/model3d';
import { Brush, WandSparkles, X } from 'lucide-react';
import { StudioGlyph } from '@/components/Icons';

const MAX_PHOTO = 6_000_000;
const MAX_PHOTOS = 4;

/** The picture shapes (same ids and sizes as the engine, aro-jobs/image_engine.ts). */
const SHAPES: [string, string][] = [['square', 'Square'], ['portrait', 'Portrait'], ['landscape', 'Landscape'], ['wide', 'Wide 16:9'], ['tall', 'Tall 9:16']];
/** For edits: the photo's own shape. */
const PHOTO_SHAPE: [string, string] = ['photo', 'Same as photo'];

const ARO_IMAGE_DISCLOSURE = 'ARO Image 1.0 is built on FLUX.2 [klein] 4B by Black Forest Labs, an open model under the Apache-2.0 licence. '
  + 'Every picture carries an invisible ARO watermark and an "AI-generated" label in the file.';
const ARO_IMAGE_BEST_DISCLOSURE = 'Best quality is ARO Image 2.0. It also uses HiDream-O1-Image by HiDream.ai, an open model under the MIT licence.';
const ARO_IMAGE_RULES = 'ARO checks every request and every picture. It does not make sexual images, images of real or named people, '
  + 'well-known copyrighted characters or logos, or fake documents. A refused request costs nothing.';

export default function ImageStudioPage() {
  const [prompt, setPrompt] = useState('');
  // What the user already asked for in the chat (docs/STUDIO_HINTS.md).
  useEffect(() => { const t = takeStudioPrefill(); if (t) setPrompt(t); }, []);
  /** The shape the user chose; until then a new picture is square and an edit keeps the photo's shape. */
  const [picked, setPicked] = useState<string | null>(null);
  const [count, setCount] = useState(1);
  const [photos, setPhotos] = useState<{ file: File; url: string }[]>([]);
  const [price, setPrice] = useState<number | null>(null);
  /** The price of the best quality; null while the server doesn't offer it. */
  const [bestPrice, setBestPrice] = useState<number | null>(null);
  const [wantBest, setWantBest] = useState(false);
  const [planIds, setPlanIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [images, setImages] = useState<Asset[]>([]);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(null);
  const edit = photos.length > 0;
  const best = wantBest && !edit && bestPrice != null;
  const each = best ? bestPrice : price;
  const shape = picked && (edit || picked !== 'photo') ? picked : edit ? 'photo' : 'square';

  const load = useCallback(() => callFn<{ assets: Asset[] }>('aro-assets', 'asset_list', { kind: 'image', limit: 60 }).then((r) => {
    setImages(r.assets);
    const ids = r.assets.filter((a) => a.meta?.thumbnail_path).map((a) => a.id).slice(0, 50);
    if (ids.length) callFn<{ posters: Record<string, string> }>('aro-assets', 'poster_urls', { ids }).then((p) => setThumbs(p.posters)).catch(() => {});
  }).catch(() => {}), []);
  useEffect(() => {
    load();
    callFn<{ engines: { id: string; credits_per_job: number }[] }>('aro-jobs', 'engines')
      .then((r) => {
        const of = (id: string) => r.engines.find((e) => e.id === id)?.credits_per_job ?? null;
        setPrice(of('image.generate'));
        setBestPrice(of('image.best'));
      }).catch(() => {});
  }, [load]);
  useEffect(() => () => photos.forEach((p) => URL.revokeObjectURL(p.url)), [photos]);

  const pick = (files: FileList | null) => {
    const add: { file: File; url: string }[] = [];
    for (const file of Array.from(files ?? [])) {
      if (photos.length + add.length >= MAX_PHOTOS) { alert(`Up to ${MAX_PHOTOS} photos.`); break; }
      if (!/^image\/(png|jpeg|webp)$/.test(file.type)) { alert('Photos must be PNG, JPEG or WebP images.'); continue; }
      if (file.size > MAX_PHOTO) { alert(`${file.name} is larger than 6 MB. Pick a smaller one.`); continue; }
      add.push({ file, url: URL.createObjectURL(file) });
    }
    if (add.length) setPhotos([...photos, ...add]);
  };

  const { gate, dialog } = useTermsGate();

  const start = async () => {
    const text = prompt.trim();
    if (!text) return alert(edit ? 'Say what to change in the photo.' : 'Describe the picture you want.');
    setBusy(true);
    try {
      const paths: string[] = [];
      for (const p of photos) paths.push(await uploadForJob(p.file));
      const ids: string[] = [];
      for (let i = 0; i < count; i++) {
        const title = count > 1 ? `${edit ? 'Edit' : 'Image'} ${i + 1} of ${count}` : edit ? 'Edit the photo' : 'Make the image';
        const r = await gate(() => callFn<{ plan: Plan }>('aro-jobs', 'job_submit', {
          engine: best ? 'image.best' : 'image.generate', title, ...(browserCountry() ? { country: browserCountry() } : {}),
          input: { prompt: text, shape, ...(paths.length ? { reference_paths: paths } : {}) },
        }));
        ids.push(r.plan.id);
      }
      setPlanIds((old) => [...ids, ...old]);
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <RequireAuth>
      <Shell>
        {dialog}
        <div className="mx-auto max-w-3xl p-6">
          <h1 className="flex items-center gap-3 text-3xl font-bold"><StudioGlyph id="image" size={30} />Image Studio</h1>
          <p className="mt-1 text-text-secondary">Describe a picture in any language, or add your photos and say what to change. ARO saves every image to your Library.</p>
          <div className="mt-5 studio-panel">
            <label className="block text-sm font-semibold" htmlFor="image-prompt">{edit ? 'What to change' : 'Describe the picture'}</label>
            <textarea id="image-prompt" className="input mt-2 min-h-28" maxLength={4000} value={prompt} onChange={(e) => setPrompt(e.target.value)}
              placeholder={edit ? 'Remove the background and make it a clean white studio shot' : 'A lion reading a newspaper at sunrise, oil painting'} />
            <h3 className="mt-4 font-semibold">Photos to edit (optional, up to {MAX_PHOTOS})</h3>
            {photos.length > 0 && (
              <div className="mt-2 flex flex-wrap gap-2">
                {photos.map((p, i) => (
                  <div key={p.url} className="relative">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={p.url} alt="" className="h-20 w-20 rounded-card object-cover" />
                    <button className="absolute right-1 top-1 rounded-full bg-black/60 p-0.5 text-white" aria-label="Remove photo"
                      onClick={() => setPhotos(photos.filter((_, j) => j !== i))}><X size={14} aria-hidden /></button>
                  </div>
                ))}
              </div>
            )}
            <input className="mt-2 block text-sm" type="file" multiple accept="image/png,image/jpeg,image/webp" onChange={(e) => { pick(e.target.files); e.target.value = ''; }} />
            <h3 className="mt-4 font-semibold">Shape</h3>
            <div className="mt-2 flex flex-wrap gap-2">
              {(edit ? [PHOTO_SHAPE, ...SHAPES] : SHAPES).map(([id, name]) => <button key={id} className={id === shape ? 'btn-primary' : 'btn-ghost'} onClick={() => setPicked(id)}>{name}</button>)}
            </div>
            {bestPrice != null && !edit && (
              <>
                <h3 className="mt-4 font-semibold">Quality</h3>
                <div className="mt-2 flex flex-wrap gap-2">
                  <button className={best ? 'btn-ghost' : 'btn-primary'} aria-pressed={!best} onClick={() => setWantBest(false)}>Standard</button>
                  <button className={best ? 'btn-primary' : 'btn-ghost'} aria-pressed={best} onClick={() => setWantBest(true)}>Best</button>
                </div>
                <p className="mt-2 text-sm text-text-secondary">Best is larger and more detailed, and puts many things in their right places. It takes longer.</p>
              </>
            )}
            <h3 className="mt-4 font-semibold">How many</h3>
            <div className="mt-2 flex gap-2">
              {[1, 2, 3, 4].map((n) => <button key={n} className={n === count ? 'btn-primary' : 'btn-ghost'} onClick={() => setCount(n)}>{n}</button>)}
            </div>
            <p className="mt-3 text-sm text-text-secondary">
              {each != null ? `${each * count} credits (${each} per image). ` : ''}{best ? 'Usually one to two minutes an image; the first one after a quiet spell can take several minutes. If it fails or is refused, your credits come back.' : 'Usually under a minute an image; the first one after a quiet spell can take a few minutes. If it fails or is refused, your credits come back.'}
            </p>
            <div className="mt-3 text-right">
              <button className="btn-primary" disabled={busy} onClick={start}>
                {edit ? <WandSparkles size={16} aria-hidden className="mr-1.5 inline -mt-0.5" /> : <Brush size={16} aria-hidden className="mr-1.5 inline -mt-0.5" />}
                {edit ? 'Edit photo' : count > 1 ? `Make ${count} images` : 'Make image'}
              </button>
            </div>
            {planIds.map((id) => <PlanCard key={id} planId={id} onOpenAsset={(a) => { setOpen(a); load(); }} />)}
          </div>
          <p className="mt-3 text-xs text-text-muted">{ARO_IMAGE_RULES}</p>
          <p className="mt-2 text-xs text-text-muted">{ARO_IMAGE_DISCLOSURE}</p>
          {bestPrice != null && <p className="mt-2 text-xs text-text-muted">{ARO_IMAGE_BEST_DISCLOSURE}</p>}
          <h2 className="mb-3 mt-8 text-xl font-semibold">Your images</h2>
          {images.length === 0 ? <p className="text-text-muted">No images yet. Make one above, or ask ARO in the chat (&quot;draw…&quot;).</p>
            : <div className="space-y-3">{images.map((a) => <AssetRow key={a.id} asset={a} posterUrl={thumbs[a.id]} onClick={() => setOpen(a.id)} />)}</div>}
        </div>
        {open && <AssetDialog assetId={open} onClose={() => setOpen(null)} onChanged={load} />}
      </Shell>
    </RequireAuth>
  );
}
