'use client';

import { Flashlight, Pause, Play, Send, SwitchCamera, Video, X, ZoomIn } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_IMAGE_SIDE, type ImageAttachment } from '@/lib/attachments';
import { PHOTO_CARE, SCENE, SceneWatch } from '@/lib/visual';

/* eslint-disable @typescript-eslint/no-explicit-any */
const WHY: Record<string, string> = {
  NotAllowedError: 'The camera is blocked for this site. Allow it in your browser’s site settings, or upload a photo.',
  NotFoundError: 'No camera was found. Upload a photo instead.',
  NotReadableError: 'Another program is using the camera. Close it and try again.',
};

/**
 * The live camera. The picture stays on this device: one still picture is sent when the user asks something, or, only if
 * they switch it on, when the scene has clearly changed. No sound, no recording, and the camera goes off with the page.
 */
export function LiveCamera({ busy, reply, onAsk, onClose }: { busy: boolean; reply: string; onAsk: (picture: ImageAttachment, text: string) => void; onClose: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const watch = useRef(new SceneWatch());
  const [on, setOn] = useState(false);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState('');
  const [facing, setFacing] = useState<'environment' | 'user'>('environment');
  const [auto, setAuto] = useState(false);
  const [text, setText] = useState('');
  const [caps, setCaps] = useState<{ zoom?: { min: number; max: number }; torch?: boolean }>({});
  const [zoom, setZoom] = useState(1);
  const [torch, setTorch] = useState(false);
  /** Only answers to what this camera showed, not older ones. */
  const [asked, setAsked] = useState(false);
  const ask = useRef({ onAsk, busy, text });
  ask.current = { onAsk, busy, text };

  const stop = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    setOn(false);
  }, []);
  const start = useCallback(async (side: 'environment' | 'user') => {
    stop();
    setError('');
    if (!navigator.mediaDevices?.getUserMedia) { setError('This browser can’t use the camera here. Upload a photo instead.'); return; }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: side }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
      stream.current = s;
      const track = s.getVideoTracks()[0]!;
      track.addEventListener('ended', stop);
      const c = (track.getCapabilities?.() ?? {}) as any;
      setCaps({ ...(c.zoom && c.zoom.max > c.zoom.min ? { zoom: { min: c.zoom.min, max: c.zoom.max } } : {}), ...(c.torch ? { torch: true } : {}) });
      setZoom(c.zoom?.min ?? 1);
      setTorch(false);
      if (video.current) { video.current.srcObject = s; await video.current.play().catch(() => {}); }
      setPaused(false);
      setOn(true);
    } catch (e) {
      setError(WHY[(e as Error).name] ?? 'The camera could not be started. Upload a photo instead.');
    }
  }, [stop]);

  // Off when the user leaves the page or the tab: never in the background.
  useEffect(() => {
    const hidden = () => { if (document.hidden && stream.current) { stop(); setError('The camera was switched off while you were away.'); } };
    document.addEventListener('visibilitychange', hidden);
    return () => { document.removeEventListener('visibilitychange', hidden); stop(); };
  }, [stop]);

  const small = useCallback((): Uint8Array | null => {
    const v = video.current;
    if (!v?.videoWidth) return null;
    const c = document.createElement('canvas');
    c.width = SCENE.width; c.height = SCENE.height;
    const pen = c.getContext('2d', { willReadFrequently: true })!;
    pen.drawImage(v, 0, 0, c.width, c.height);
    const d = pen.getImageData(0, 0, c.width, c.height).data;
    return Uint8Array.from({ length: c.width * c.height }, (_, i) => 0.299 * d[i * 4]! + 0.587 * d[i * 4 + 1]! + 0.114 * d[i * 4 + 2]!);
  }, []);
  const send = useCallback((question: string) => {
    const v = video.current;
    if (!v?.videoWidth || ask.current.busy) return;
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale);
    c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height);
    const f = small();
    if (f) watch.current.mark(f, performance.now());
    ask.current.onAsk({ name: 'live.jpg', mimeType: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.88).split(',')[1]! }, question);
    setText('');
    setAsked(true);
  }, [small]);

  useEffect(() => {
    if (!auto || !on || paused) return;
    watch.current = new SceneWatch();
    const f = small();
    if (f) watch.current.mark(f, performance.now());
    const t = setInterval(() => {
      const frame = small();
      if (!frame || ask.current.busy) return;
      if (watch.current.look(frame, performance.now())) send(ask.current.text.trim() || 'The picture has changed. What do you see now, and does it matter for the next step?');
      if (watch.current.looks >= watch.current.limit) setAuto(false);
    }, 500);
    return () => clearInterval(t);
  }, [auto, on, paused, small, send]);

  const pause = () => {
    const next = !paused;
    // Paused: the camera itself is off, not only the picture.
    if (next) { video.current?.pause(); stream.current?.getTracks().forEach((t) => t.stop()); setPaused(true); setAuto(false); } else void start(facing);
  };
  const set = (c: Record<string, unknown>) => stream.current?.getVideoTracks()[0]?.applyConstraints({ advanced: [c as any] }).catch(() => {});

  return (
    <section className="overflow-hidden rounded-card border border-border bg-black text-white" aria-label="Live camera" data-testid="live-camera">
      <div className="relative">
        <video ref={video} playsInline muted className={`max-h-[60vh] min-h-52 w-full object-contain ${on ? '' : 'hidden'}`} />
        {!on && (
          <div className="grid min-h-52 place-items-center p-6 text-center">
            <div className="max-w-sm">
              <Video size={28} aria-hidden className="mx-auto" />
              <p className="mt-3 text-sm">{error || 'ARO sees a still picture only when you ask something. Nothing is recorded, and there is no sound.'}</p>
              <p className="mt-2 text-xs text-white/70">{PHOTO_CARE}</p>
              <div className="mt-4 flex justify-center gap-2">
                <button className="btn-primary text-sm" onClick={() => void start(facing)}>Turn on the camera</button>
                <button className="rounded-xl px-4 py-2 text-sm hover:bg-white/10" onClick={onClose}>Close</button>
              </div>
            </div>
          </div>
        )}
        {on && (
          <>
            <span role="status" className="absolute left-3 top-3 flex items-center gap-2 rounded-full bg-black/70 px-3 py-1 text-xs font-semibold">
              <span className={`h-2.5 w-2.5 rounded-full ${paused ? 'bg-white/50' : 'bg-[#ff3b30] motion-safe:animate-pulse'}`} />{paused ? 'Camera paused' : 'Camera on'}
            </span>
            <button className="absolute right-3 top-3 rounded-full bg-black/70 p-2" aria-label="Turn off the camera" onClick={() => { stop(); onClose(); }}><X size={18} aria-hidden /></button>
          </>
        )}
      </div>
      {on && (
        <div className="space-y-3 p-3">
          {asked && (reply || busy) && <p className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded-xl bg-white/10 p-3 text-sm" aria-live="polite">{reply.replaceAll('**', '') || 'ARO is looking…'}</p>}
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); send(text.trim() || 'What do you see here?'); }}>
            <input className="min-w-0 flex-1 rounded-xl bg-white/10 px-3 py-2 text-sm placeholder:text-white/60" placeholder="Ask about what the camera sees" aria-label="Ask about what the camera sees" value={text} onChange={(e) => setText(e.target.value)} />
            <button className="btn-primary inline-flex items-center gap-2 text-sm" disabled={busy || paused}><Send size={16} aria-hidden />Ask</button>
          </form>
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <button className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-2" onClick={pause}>{paused ? <Play size={16} aria-hidden /> : <Pause size={16} aria-hidden />}{paused ? 'Resume' : 'Pause'}</button>
            <button className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 px-3 py-2" onClick={() => { const n = facing === 'environment' ? 'user' : 'environment'; setFacing(n); void start(n); }}><SwitchCamera size={16} aria-hidden />Switch</button>
            {caps.torch && <button className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 ${torch ? 'bg-white/30' : 'bg-white/10'}`} aria-pressed={torch} onClick={() => { set({ torch: !torch }); setTorch(!torch); }}><Flashlight size={16} aria-hidden />Light</button>}
            {caps.zoom && <label className="inline-flex items-center gap-2 rounded-lg bg-white/10 px-3 py-2"><ZoomIn size={16} aria-hidden /><input type="range" aria-label="Zoom" min={caps.zoom.min} max={Math.min(caps.zoom.max, 8)} step={0.1} value={zoom} onChange={(e) => { const z = Number(e.target.value); setZoom(z); set({ zoom: z }); }} /></label>}
            <label className="inline-flex items-center gap-2 px-1 py-2"><input type="checkbox" checked={auto} disabled={paused} onChange={(e) => setAuto(e.target.checked)} />Look again when the picture changes (10 times at most)</label>
          </div>
        </div>
      )}
    </section>
  );
}
