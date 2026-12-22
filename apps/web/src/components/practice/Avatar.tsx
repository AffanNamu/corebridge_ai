'use client';

import { useEffect, useRef, useState } from 'react';
import { type AvatarRenderer, PortraitRenderer } from '@/lib/conversation/avatar';
import type { AvatarLife } from '@/lib/conversation/life';
import type { AvatarPack } from '@/lib/conversation/pack';

/** The sides melt into the room behind; on a narrow screen there are none. */
const SOFT = { maskImage: 'linear-gradient(to right, transparent, #000 min(9%, calc(100cqw - 100%)), #000 calc(100% - min(9%, calc(100cqw - 100%))), transparent)' };

/** The person on the screen. `life` says how it looks at every moment; without WebGL its still picture is shown. */
export function Avatar({ id, name, life, className = '' }: { id: string; name: string; life: AvatarLife; className?: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [still, setStill] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let gone = false, timer = 0;
    let figure: AvatarRenderer | null = null;
    const c = canvas.current!;
    const size = () => { const ratio = Math.min(2, devicePixelRatio || 1); c.width = Math.max(1, Math.round(c.clientWidth * ratio)); c.height = Math.max(1, Math.round(c.clientHeight * ratio)); };
    const watch = new ResizeObserver(size);
    void (async () => {
      try {
        const picture = new Image();
        picture.src = `/avatars/${id}.jpg`;
        const [pack] = await Promise.all([fetch(`/avatars/${id}.json`).then((r) => r.json() as Promise<AvatarPack>), picture.decode()]);
        if (gone) return;
        size();
        watch.observe(c);
        figure = new PortraitRenderer(c, pack, picture);
        const draw = (now: number) => { figure?.draw(life.pose(now)); timer = requestAnimationFrame(draw); };
        timer = requestAnimationFrame(draw);
        setReady(true);
      } catch { if (!gone) setStill(true); }
    })();
    const lost = (e: Event) => { e.preventDefault(); setStill(true); };
    c.addEventListener('webglcontextlost', lost);
    return () => { gone = true; cancelAnimationFrame(timer); watch.disconnect(); c.removeEventListener('webglcontextlost', lost); figure?.dispose(); };
  }, [id, life]);

  return (
    <div className={`relative overflow-hidden bg-[#15151b] ${className}`} role="img" aria-label={`${name}, an AI character`}>
      {/* On a wide screen the room goes on, out of focus, beside the portrait. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/avatars/${id}_small.jpg`} alt="" aria-hidden className="absolute inset-0 h-full w-full scale-150 object-cover object-top opacity-60 blur-2xl" />
      <div className="absolute inset-0 grid place-items-center" style={{ containerType: 'size' }}>
        <canvas ref={canvas} data-testid="avatar" style={{ width: 'min(100cqw, 118cqh)', ...SOFT }} className={`h-full transition-opacity duration-500 ${ready && !still ? 'opacity-100' : 'opacity-0'}`} />
      </div>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {still && <img src={`/avatars/${id}_small.jpg`} alt="" className="absolute inset-0 h-full w-full object-contain" />}
    </div>
  );
}
