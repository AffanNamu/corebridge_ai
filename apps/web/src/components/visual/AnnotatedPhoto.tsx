'use client';

import { Minus, Plus, SquareDashedMousePointer, X } from 'lucide-react';
import { type PointerEvent as Press, useRef, useState } from 'react';
import type { Box, VisualMark, VisualPhoto } from '@/lib/visual';

const SURE = { sure: '', likely: 'Likely, not certain', guess: 'A guess' };

/** A photo with its marks. The marks are placed in parts of the photo, so they stay right at every size and zoom. */
export function AnnotatedPhoto({ photo, marks, picked, onPick, onArea, onVerdict, busy }: {
  photo: VisualPhoto; marks: VisualMark[]; picked: string | null; onPick: (id: string | null) => void;
  /** The user drew a box: ask about it, or keep it with a name. */
  onArea?: (box: Box, name: string | null) => void;
  onVerdict?: (mark: VisualMark, status: 'confirmed' | 'rejected') => void;
  busy?: boolean;
}) {
  const [zoom, setZoom] = useState(1);
  const [drawing, setDrawing] = useState(false);
  const [area, setArea] = useState<Box | null>(null);
  const [name, setName] = useState('');
  const from = useRef<[number, number] | null>(null);
  const plane = useRef<HTMLDivElement>(null);
  const shown = marks.filter((m) => m.status !== 'rejected');
  const mark = shown.find((m) => m.id === picked);

  const at = (e: Press): [number, number] => {
    const r = plane.current!.getBoundingClientRect();
    const part = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 1000);
    return [part((e.clientX - r.left) / r.width), part((e.clientY - r.top) / r.height)];
  };
  const press = {
    onPointerDown: (e: Press) => { if (!drawing) return; e.preventDefault(); (e.target as Element).setPointerCapture?.(e.pointerId); from.current = at(e); setArea(null); },
    onPointerMove: (e: Press) => {
      if (!drawing || !from.current) return;
      const [x, y] = at(e), [a, b] = from.current;
      setArea([Math.min(a, x), Math.min(b, y), Math.max(a, x), Math.max(b, y)]);
    },
    onPointerUp: () => { from.current = null; if (area && (area[2] - area[0] < 15 || area[3] - area[1] < 15)) setArea(null); },
  };
  const stop = () => { setDrawing(false); setArea(null); setName(''); };
  const place = (b: Box) => ({ left: `${b[0] / 10}%`, top: `${b[1] / 10}%`, width: `${(b[2] - b[0]) / 10}%`, height: `${(b[3] - b[1]) / 10}%` });

  return (
    <div data-testid="annotated-photo">
      <div className="relative">
        <div className="max-h-[62vh] overflow-auto rounded-card border border-border bg-raised">
          <div ref={plane} {...press} className={`relative mx-auto select-none ${drawing ? 'cursor-crosshair touch-none' : ''}`} style={{ width: `${zoom * 100}%`, aspectRatio: photo.width && photo.height ? `${photo.width} / ${photo.height}` : undefined }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {photo.url ? <img src={photo.url} alt={photo.caption || `Photo ${photo.n}`} draggable={false} className="block h-full w-full" /> : <p className="p-8 text-center text-sm text-text-muted">The photo is loading…</p>}
            {shown.map((m, i) => {
              const on = m.id === picked;
              const dot = m.kind === 'point' || m.kind === 'arrow';
              return (
                <button key={m.id} type="button" disabled={drawing} aria-label={`${i + 1}: ${m.label}`} aria-pressed={on} onClick={() => onPick(on ? null : m.id)} style={place(m.box)}
                  className={`absolute rounded-md ${drawing ? 'pointer-events-none' : ''} ${dot ? 'rounded-full' : ''} ${m.kind === 'highlight' ? 'bg-[#f5c518]/35' : ''} border-2 ${on ? 'border-white ring-4 ring-[#d92d20]' : 'border-[#d92d20] ring-1 ring-white/90'} ${m.confidence === 'sure' ? '' : 'border-dashed'}`}>
                  <span className={`absolute left-0 grid min-w-5 place-items-center rounded bg-[#d92d20] px-1 text-xs font-bold leading-5 text-white ring-1 ring-white/90 ${m.box[1] > 60 ? '-top-6' : 'top-0'}`}>{i + 1}</span>
                </button>
              );
            })}
            {area && <div className="pointer-events-none absolute border-2 border-white bg-white/20 ring-2 ring-accent-strong" style={place(area)} />}
          </div>
        </div>
        <div className="absolute bottom-2 right-2 flex gap-1 rounded-xl bg-black/65 p-1 text-white">
          <button className="rounded-lg p-2 hover:bg-white/15 disabled:opacity-40" aria-label="Zoom out" disabled={zoom <= 1} onClick={() => setZoom((z) => Math.max(1, z / 1.5))}><Minus size={16} aria-hidden /></button>
          <button className="rounded-lg p-2 hover:bg-white/15 disabled:opacity-40" aria-label="Zoom in" disabled={zoom >= 5} onClick={() => setZoom((z) => Math.min(5, z * 1.5))}><Plus size={16} aria-hidden /></button>
          {onArea && <button className={`rounded-lg p-2 hover:bg-white/15 ${drawing ? 'bg-white/25' : ''}`} aria-pressed={drawing} aria-label="Point to a part" title="Point to a part" onClick={() => (drawing ? stop() : setDrawing(true))}><SquareDashedMousePointer size={16} aria-hidden /></button>}
        </div>
      </div>
      {drawing && !area && <p className="mt-2 text-sm text-text-secondary">Draw a box around the part you mean.</p>}
      {drawing && area && onArea && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button className="btn-primary text-sm" disabled={busy} onClick={() => { onArea(area, null); stop(); }}>Ask about this part</button>
          <input className="input min-w-0 flex-1 py-2 text-sm" placeholder="Or give it a name, e.g. TP1" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-label="Name of this part" />
          <button className="btn-ghost text-sm" disabled={!name.trim()} onClick={() => { onArea(area, name.trim()); stop(); }}>Save</button>
        </div>
      )}
      {mark && !drawing && (
        <div className="mt-2 rounded-card border border-border bg-raised p-3 text-sm" data-testid="mark-details">
          <div className="flex items-start gap-2">
            <p className="min-w-0 flex-1"><b>{shown.indexOf(mark) + 1}. {mark.label}</b>{mark.status === 'confirmed' ? <span className="text-success"> · {mark.source === 'user' ? 'Marked by you' : 'You confirmed it'}</span> : SURE[mark.confidence] && <span className="text-text-muted"> · {SURE[mark.confidence]}</span>}</p>
            <button className="p-1 text-text-muted" aria-label="Close" onClick={() => onPick(null)}><X size={14} aria-hidden /></button>
          </div>
          {mark.explanation && <p className="mt-1 text-text-secondary">{mark.explanation}</p>}
          <div className="mt-2 flex flex-wrap gap-2">
            {onArea && <button className="btn-ghost text-sm" disabled={busy} onClick={() => onArea(mark.box, null)}>Look closer</button>}
            {onVerdict && mark.status === 'unverified' && <button className="btn-ghost text-sm" onClick={() => onVerdict(mark, 'confirmed')}>That&apos;s right</button>}
            {onVerdict && <button className="btn-ghost text-sm" onClick={() => onVerdict(mark, 'rejected')}>{mark.source === 'user' ? 'Remove' : 'That’s wrong'}</button>}
          </div>
        </div>
      )}
    </div>
  );
}
