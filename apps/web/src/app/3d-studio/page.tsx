'use client';

import { alert } from '@/lib/pidgin';
import { useCallback, useEffect, useState } from 'react';
import { AssetDialog, AssetRow } from '@/components/AssetDialog';
import { PlanCard } from '@/components/PlanCard';
import { Shell } from '@/components/Shell';
import { type Asset, callFn, type Plan } from '@/lib/api';
import { RequireAuth } from '@/lib/auth';
import { useTermsGate } from '@/components/TermsDialog';
import { ARO3D_DISCLOSURE, ARO3D_LABEL, ARO3D_PHOTO_PREP, browserCountry, MODEL3D_CATEGORIES, uploadForJob } from '@/lib/model3d';
import { Box, WandSparkles } from 'lucide-react';
import { StudioGlyph } from '@/components/Icons';

const MAX_PHOTO = 6_000_000;

export default function ThreeDStudioPage() {
  const [photo, setPhoto] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [category, setCategory] = useState('car');
  const [title, setTitle] = useState('');
  const [sizes, setSizes] = useState({ length_m: '', width_m: '', height_m: '' });
  const [preset, setPreset] = useState('STANDARD');
  const [price, setPrice] = useState<number | null>(null);
  const [planId, setPlanId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [models, setModels] = useState<Asset[]>([]);
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(null);

  const load = useCallback(() => callFn<{ assets: Asset[] }>('aro-assets', 'asset_list', { kind: 'model3d', limit: 50 }).then((r) => {
    setModels(r.assets);
    const ids = r.assets.filter((a) => a.meta?.thumbnail_path).map((a) => a.id).slice(0, 50);
    if (ids.length) callFn<{ posters: Record<string, string> }>('aro-assets', 'poster_urls', { ids }).then((p) => setThumbs(p.posters)).catch(() => {});
  }).catch(() => {}), []);
  useEffect(() => {
    load();
    callFn<{ engines: { id: string; credits_per_job: number }[] }>('aro-jobs', 'engines')
      .then((r) => setPrice(r.engines.find((e) => e.id === '3d.from_image')?.credits_per_job ?? null)).catch(() => {});
  }, [load]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);

  const pick = (file: File | undefined) => {
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) return alert('The photo must be a PNG, JPEG or WebP image.');
    if (file.size > MAX_PHOTO) return alert('That photo is larger than 6 MB. Pick a smaller one.');
    setPhoto(file);
    setPreview(URL.createObjectURL(file));
  };

  const { gate, dialog } = useTermsGate();

  const start = async () => {
    if (!photo) return alert('Pick a photo of the object first.');
    const metres: Record<string, number> = {};
    for (const [k, v] of Object.entries(sizes)) {
      if (!v.trim()) continue;
      const n = Number(v.replace(',', '.'));
      if (!(n > 0 && n <= 60)) return alert('Sizes are in metres, between 0 and 60.');
      metres[k] = n;
    }
    setBusy(true);
    try {
      const path = await uploadForJob(photo);
      const name = title.trim();
      const r = await gate(() => callFn<{ plan: Plan }>('aro-jobs', 'job_submit', {
        engine: '3d.from_image', title: name || 'Build the 3D model', ...(browserCountry() ? { country: browserCountry() } : {}),
        input: { image_storage_path: path, category, preset, ...metres, ...(name ? { title: name } : {}) },
      }));
      setPlanId(r.plan.id);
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
          <h1 className="flex items-center gap-3 text-3xl font-bold"><StudioGlyph id="3d" size={30} />3D Studio</h1>
          <p className="mt-1 text-text-secondary">One photo becomes a game-ready 3D model: a GLB with detail levels and collision, checked by ARO and saved to your Library.</p>
          <div className="mt-5 studio-panel">
            <h2 className="text-lg font-bold">1. The photo</h2>
            <p className="mt-1 text-sm text-text-secondary">The whole object in view, from a front corner if you can, in good light. One object per photo.</p>
            <p className="mt-2 flex gap-2 text-sm text-text-secondary"><WandSparkles size={16} aria-hidden className="mt-0.5 shrink-0 text-accent-text" /><span>{ARO3D_PHOTO_PREP}</span></p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {preview && <img src={preview} alt="" className="mt-3 h-48 w-full rounded-card object-cover" />}
            <input className="mt-3 block text-sm" type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => pick(e.target.files?.[0])} />
            <h2 className="mt-5 text-lg font-bold">2. What it is</h2>
            <select className="input mt-2" value={category} onChange={(e) => setCategory(e.target.value)}>
              {MODEL3D_CATEGORIES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
            <input className="input mt-2" maxLength={120} placeholder="Name (optional)" value={title} onChange={(e) => setTitle(e.target.value)} />
            <h3 className="mt-4 font-semibold">3. Real size in metres (optional, but it fixes the proportions)</h3>
            <div className="mt-2 grid grid-cols-3 gap-2">
              {(['length_m', 'width_m', 'height_m'] as const).map((k) => (
                <input key={k} className="input" inputMode="decimal" placeholder={k.replace('_m', '').replace(/^./, (c) => c.toUpperCase())}
                  value={sizes[k]} onChange={(e) => setSizes({ ...sizes, [k]: e.target.value })} />
              ))}
            </div>
            <div className="mt-3 flex gap-2">
              {['DRAFT', 'STANDARD', 'HIGH'].map((p) => (
                <button key={p} className={p === preset ? 'btn-primary' : 'btn-ghost'} onClick={() => setPreset(p)}>{p[0] + p.slice(1).toLowerCase()}</button>
              ))}
            </div>
            <p className="mt-3 text-sm text-text-secondary">
              {price != null ? `${price} credits per model. ` : ''}About 3 minutes; the first model after a quiet spell can take up to about 8. If it fails, your credits come back.
            </p>
            <div className="mt-3 text-right"><button className="btn-primary" disabled={busy} onClick={start}><Box size={16} aria-hidden className="mr-1.5 inline -mt-0.5" />Build 3D model</button></div>
            {planId && <PlanCard key={planId} planId={planId} onOpenAsset={(id) => { setOpen(id); load(); }} />}
          </div>
          <p className="mt-3 text-xs text-text-muted">Good to know: the texture comes from one photo, so sides it does not show are filled in; wheels are part of the body for now.</p>
          <p className="mt-2 text-xs text-text-muted">{ARO3D_DISCLOSURE} <a className="text-accent-text hover:underline" href="/legal/aro-3d" target="_blank" rel="noreferrer">ARO 3D terms of use</a></p>
          <p className="mt-2 text-xs text-text-muted">{ARO3D_LABEL}</p>
          <h2 className="mb-3 mt-8 text-xl font-semibold">Your 3D models</h2>
          {models.length === 0 ? <p className="text-text-muted">No 3D models yet. Build one above.</p>
            : <div className="space-y-3">{models.map((a) => <AssetRow key={a.id} asset={a} posterUrl={thumbs[a.id]} onClick={() => setOpen(a.id)} />)}</div>}
        </div>
        {open && <AssetDialog assetId={open} onClose={() => setOpen(null)} onChanged={load} />}
      </Shell>
    </RequireAuth>
  );
}
