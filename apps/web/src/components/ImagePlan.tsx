'use client';

import { alert } from '@/lib/pidgin';
import { Download, FileDown } from 'lucide-react';
import { useEffect, useState } from 'react';
import { callFn, type Plan, TERMINAL } from '@/lib/api';

/** A plan made only of pictures (ARO Image) or posters. In chat it shows as pictures, not as a plan card. */
export function isImagePlan(plan: Plan): boolean {
  return plan.jobs.length > 0 && plan.jobs.every((j) => ['image.generate', 'image.best', 'poster.make'].includes(j.engine));
}

/** The space where a picture is being made: rings that spread from the middle (green in dark mode, white on green in
 *  light mode). With reduced motion the rings stand still. */
export function ImageMaking({ children, still = false }: { children?: React.ReactNode; still?: boolean }) {
  return (
    <div
      role="status"
      aria-label={still ? undefined : 'Making your image'}
      className={`aro-image-making relative flex aspect-square w-full items-center justify-center overflow-hidden rounded-2xl ${still ? 'is-still' : ''}`}
    >
      {!still && (
        <>
          <span className="aro-ring" style={{ animationDelay: '0s' }} />
          <span className="aro-ring" style={{ animationDelay: '0.8s' }} />
          <span className="aro-ring" style={{ animationDelay: '1.6s' }} />
          <span className="aro-ring-core" />
        </>
      )}
      {children && <div className="relative z-10 p-6 text-center">{children}</div>}
    </div>
  );
}

/** A finished picture: the image, with Download on it. Tapping the picture opens it. A poster (`pdf`) can also be had as a PDF for
 *  printing, and says what was left out. */
export function ImageShot({ assetId, onOpen, pdf = false, notes = [] }: { assetId: string; onOpen?: (assetId: string) => void; pdf?: boolean; notes?: string[] }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    callFn<{ url: string }>('aro-assets', 'asset_url', { id: assetId, as: 'small' })
      .then((r) => live && setUrl(r.url))
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => { live = false; };
  }, [assetId]);

  if (!url) {
    return error
      ? <ImageMaking still><p className="text-sm text-text-muted">Couldn&apos;t show the picture: {error}</p></ImageMaking>
      : <ImageMaking />;
  }
  const download = async (as?: 'pdf') => {
    setBusy(true);
    try {
      // A fresh link: the one on screen may have expired.
      window.open((await callFn<{ url: string }>('aro-assets', 'asset_url', { id: assetId, ...(as ? { as } : {}) })).url, '_blank', 'noopener');
    } catch (e) {
      alert(`Couldn't download: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const round = 'flex h-11 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur transition hover:bg-black/70 disabled:opacity-60';
  return (
    <>
    <div className="relative overflow-hidden rounded-2xl bg-canvas">
      <button type="button" onClick={() => onOpen?.(assetId)} className="block w-full" aria-label="Open the picture">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt={pdf ? 'Poster made by ARO' : 'Picture made by ARO Image'} className="block w-full object-contain" />
      </button>
      <div className="absolute bottom-3 right-3 flex gap-2">
        {pdf && (
          <button type="button" onClick={() => download('pdf')} disabled={busy} title="Download the PDF for printing" className={`${round} gap-1.5 px-4 text-sm font-semibold`}>
            <FileDown size={18} aria-hidden />PDF
          </button>
        )}
        <button type="button" onClick={() => download()} disabled={busy} aria-label="Download" title="Download" className={`${round} w-11`}>
          <Download size={20} aria-hidden />
        </button>
      </div>
    </div>
    {notes.map((n) => <p key={n} className="mt-2 text-sm text-text-secondary">{n}</p>)}
    </>
  );
}

/** An image plan in chat: a placeholder per picture while it is made, then just the pictures with Download. */
export function ImagePlanView({ plan, busy, onApprove, onCancel, onOpenAsset }: {
  plan: Plan | null;
  busy?: boolean;
  onApprove?: () => void;
  onCancel?: () => void;
  onOpenAsset?: (assetId: string) => void;
}) {
  const jobs = plan?.jobs ?? [];
  const grid = jobs.length > 1 ? 'grid grid-cols-1 gap-3 sm:grid-cols-2' : '';
  return (
    <div className={`my-2 max-w-md ${jobs.length > 1 ? 'sm:max-w-2xl' : ''} ${grid}`}>
      {!plan && <ImageMaking />}
      {plan?.state === 'proposed' && (
        // Older plans that were not started at once: one tap to start.
        <ImageMaking still>
          <div className="flex flex-col items-center gap-3">
            <button className="btn-primary" disabled={busy} onClick={onApprove}>
              Make {jobs.length > 1 ? `${jobs.length} images` : 'the image'} · {plan.total_credits} credits
            </button>
            <button className="text-sm text-text-secondary" disabled={busy} onClick={onCancel}>Cancel</button>
          </div>
        </ImageMaking>
      )}
      {plan && plan.state !== 'proposed' && jobs.map((j) => (
        <div key={j.id}>
          {j.state === 'completed' && j.asset_id ? <ImageShot assetId={j.asset_id} onOpen={onOpenAsset} pdf={j.engine === 'poster.make'} notes={Array.isArray(j.output?.notes) ? j.output.notes.filter((n: unknown) => typeof n === 'string') : []} />
            : j.state === 'failed' ? <ImageMaking still><p className="text-sm text-text-secondary">{j.error_message ?? 'The image could not be made. Your credits were returned.'}</p></ImageMaking>
            : j.state === 'cancelled' ? <ImageMaking still><p className="text-sm text-text-muted">Cancelled</p></ImageMaking>
            : TERMINAL.has(j.state) ? <ImageMaking still><p className="text-sm text-text-muted">The picture could not be shown.</p></ImageMaking>
            : <ImageMaking />}
        </div>
      ))}
    </div>
  );
}
