'use client';

import { Loader2, Play, Square } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useReadAloud } from '@/components/ReadAloud';
import { type Box, closeUp, type Visual, type VisualMark, type VisualPhoto, type VisualTurn } from '@/lib/visual';

const WHOLE: Box = [0, 0, 1000, 1000];
const aspectOf = (p: VisualPhoto) => (p.width && p.height ? p.width / p.height : 4 / 3);

/** One part of a photo, cut out by the browser. `ring` draws the mark on it. */
function CloseUp({ photo, box, aspect, ring, className = '' }: { photo: VisualPhoto; box: Box; aspect: number; ring?: boolean; className?: string }) {
  const c = closeUp(box, aspectOf(photo), aspect);
  const move = 'motion-safe:transition-all motion-safe:duration-700 motion-safe:ease-in-out';
  const part = (v: number) => `${v * 100}%`;
  return (
    <span className={`relative block w-full overflow-hidden bg-black ${className}`} style={{ aspectRatio: aspect }}>
      <span className={`absolute block ${move}`} style={{ width: part(1 / c.w), height: part(1 / c.h), left: part(-c.x / c.w), top: part(-c.y / c.h) }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={photo.url} alt="" draggable={false} className="block h-full w-full max-w-none" />
        {ring && <span className="absolute rounded-md border-2 border-white ring-2 ring-[#d92d20]" style={{ left: `${box[0] / 10}%`, top: `${box[1] / 10}%`, width: `${(box[2] - box[0]) / 10}%`, height: `${(box[3] - box[1]) / 10}%` }} />}
      </span>
    </span>
  );
}

/**
 * Under an answer: Play, and close-ups of the parts it talks about. While ARO reads the answer, the photo moves to each part as
 * it is named.
 */
export function AnswerParts({ turn, v, onOpen }: { turn: VisualTurn; v: Visual; onOpen: (mark: VisualMark) => void }) {
  const voice = useReadAloud(turn.text);
  const parts = (turn.parts ?? []).flatMap((p) => {
    const mark = v.annotations.find((a) => a.id === p.mark);
    const photo = mark && v.images.find((i) => i.id === mark.image_id);
    return mark && photo?.url ? [{ at: p.at, mark, photo, n: v.annotations.filter((a) => a.image_id === photo.id && a.status !== 'rejected').indexOf(mark) + 1 }] : [];
  });
  const playing = voice.state === 'playing';
  // The part comes a moment before its name is spoken.
  const now = playing ? parts.filter((p) => p.at <= voice.at + 25).at(-1) : undefined;
  const stage = useRef<HTMLElement>(null);
  useEffect(() => { if (playing) stage.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [playing]);
  if (!voice.enabled && !parts.length) return null;
  const Icon = voice.state === 'loading' ? Loader2 : playing ? Square : Play;
  return (
    <div className="mt-3 space-y-2" data-testid="answer-parts">
      {playing && parts.length > 0 && (
        <figure ref={stage} className="max-w-lg overflow-hidden rounded-card border border-border" data-testid="play-stage">
          <CloseUp photo={(now ?? parts[0]!).photo} box={now?.mark.box ?? WHOLE} aspect={16 / 10} ring={!!now} />
          <figcaption className="bg-raised px-3 py-2 text-sm">{now ? <><b>{now.n}.</b> {now.mark.label}</> : 'The whole photo'}</figcaption>
        </figure>
      )}
      <div className="flex flex-wrap items-start gap-2">
        {voice.enabled && (
          <button type="button" className="btn-ghost inline-flex items-center gap-2 text-sm" disabled={voice.state === 'loading'} onClick={() => (playing ? voice.stop() : voice.start())}>
            <Icon size={15} aria-hidden className={voice.state === 'loading' ? 'animate-spin' : ''} />{voice.state === 'loading' ? 'Preparing voice…' : playing ? 'Stop' : 'Play'}
          </button>
        )}
        {parts.map((p) => (
          <button key={p.mark.id} type="button" onClick={() => onOpen(p.mark)} aria-label={`Part ${p.n}: ${p.mark.label}`} title={p.mark.label}
            className={`w-24 overflow-hidden rounded-xl border-2 text-left ${now?.mark.id === p.mark.id ? 'border-accent' : 'border-border'}`}>
            <CloseUp photo={p.photo} box={p.mark.box} aspect={4 / 3} />
            <span className="block truncate bg-raised px-2 py-1 text-xs">{p.n}. {p.mark.label}</span>
          </button>
        ))}
      </div>
      {voice.note && <p className="text-xs text-text-muted">{voice.note}</p>}
    </div>
  );
}
