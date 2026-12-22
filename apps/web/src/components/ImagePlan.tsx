'use client';

import { alert } from '@/lib/pidgin';
import { Download } from 'lucide-react';
import { useEffect, useState } from 'react';
import { callFn, type Plan, TERMINAL } from '@/lib/api';

/** A plan made only of ARO Image jobs. In chat it shows as pictures, not as a plan card. */
export function isImagePlan(plan: Plan): boolean {
  return plan.jobs.length > 0 && plan.jobs.every((j) => j.engine === 'image.generate');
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

/** A finished picture: the image, with Download on it. Tapping the picture opens it. */
export function ImageShot({ assetId, onOpen }: { assetId: string; onOpen?: (assetId: string) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    callFn<{ url: string }>('aro-assets', 'asset_url', { id: assetId })
      .then((r) => live && setUrl(r.url))
      .catch((e) => live && setError(e instanceof Error ? e.message : String(e)));
    return () => { live = false; };
  }, [assetId]);

  if (!url) {
    return error
      ? <ImageMaking still><p className="text-sm text-text-muted">Couldn&apos;t show the picture: {error}</p></ImageMaking>
      : <ImageMaking />;
  }
  const download = async () => {
    setBusy(true);
    try {
      // A fresh link: the one on screen may have expired.
      window.open((await callFn<{ url: string }>('aro-assets', 'asset_url', { id: assetId })).url, '_blank', 'noopener');
    } catch (e) {
      alert(`Couldn't download: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="relative overflow-hidden rounded-2xl bg-canvas">
      <button type="button" onClick={() => onOpen?.(assetId)} className="block w-full" aria-label="Open the picture">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={url} alt="Picture made by ARO Image" className="block w-full object-contain" />
      </button>
      <button
        type="button"
        onClick={download}
        disabled={busy}
        aria-label="Download"
        title="Download"
        className="absolute bottom-3 right-3 flex h-11 w-11 items-center justify-center rounded-full bg-black/55 text-white backdrop-blur transition hover:bg-black/70 disabled:opacity-60"
      >
        <Download size={20} aria-hidden />
      </button>
    </div>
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
          {j.state === 'completed' && j.asset_id ? <ImageShot assetId={j.asset_id} onOpen={onOpenAsset} />
            : j.state === 'failed' ? <ImageMaking still><p className="text-sm text-text-secondary">{j.error_message ?? 'The image could not be made. Your credits were returned.'}</p></ImageMaking>
            : j.state === 'cancelled' ? <ImageMaking still><p className="text-sm text-text-muted">Cancelled</p></ImageMaking>
            : TERMINAL.has(j.state) ? <ImageMaking still><p className="text-sm text-text-muted">The picture could not be shown.</p></ImageMaking>
            : <ImageMaking />}
        </div>
      ))}
    </div>
  );
}
