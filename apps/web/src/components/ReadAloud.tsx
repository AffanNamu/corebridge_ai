'use client';

import { Loader2, Square, Volume2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { callFn } from '@/lib/api';
import { toVoice } from '@/lib/speech';

// ARO Voice (docs/ARO_VOICE.md): reads chat answers and documents aloud. Every clip carries ARO's AudioSeal watermark,
// and the server caches clips per user, so playing an answer again is instant.

interface Clip { state: 'ready' | 'running'; url?: string; voice?: string; language?: string; job?: string; key?: string; truncated?: boolean }

let enabledOnce: Promise<boolean> | null = null;
/** Whether ARO Voice is switched on (asked once per page load; false when unreachable). */
export function voiceEnabled(): Promise<boolean> {
  enabledOnce ??= callFn<{ enabled?: boolean }>('aro-voice', 'voices').then((r) => r.enabled === true, () => false);
  return enabledOnce;
}

/** Speaks `text` (Markdown is cleaned on the server) and waits for the clip; a cold voice worker can take ~30 s. */
export async function speak(text: string): Promise<Clip> {
  let clip = await callFn<Clip>('aro-voice', 'speak', { text, ...toVoice() });
  const deadline = Date.now() + 4 * 60_000;
  while (!(clip.state === 'ready' && clip.url)) {
    if (!clip.job || !clip.key || Date.now() > deadline) throw new Error('ARO Voice took too long. Try again.');
    const next = await callFn<Clip>('aro-voice', 'status', { job: clip.job, key: clip.key, voice: clip.voice });
    clip = { ...clip, ...next, job: next.job ?? clip.job, key: next.key ?? clip.key, truncated: clip.truncated || next.truncated };
  }
  return clip;
}

/** The clip playing now: starting another stops it. */
let current: { audio: HTMLAudioElement; stop: () => void } | null = null;

/** Reads one text aloud. `at` is how far it is, in thousandths, while it plays. */
export function useReadAloud(text: string) {
  const [enabled, setEnabled] = useState(false);
  const [state, setState] = useState<'idle' | 'loading' | 'playing'>('idle');
  const [note, setNote] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const audio = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    let live = true;
    voiceEnabled().then((on) => live && setEnabled(on));
    return () => { live = false; stop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function stop() {
    const a = audio.current;
    audio.current = null;
    if (a) { a.pause(); a.src = ''; }
    if (current?.audio === a) current = null;
    setState('idle');
  }

  async function start() {
    current?.stop();
    setNote(null);
    setAt(0);
    setState('loading');
    const me = { audio: new Audio(), stop };
    current = me;
    try {
      const clip = await speak(text);
      if (current !== me) return;
      me.audio.src = clip.url!;
      me.audio.onended = stop;
      // A long text is cut: how far it is then says nothing about the whole text.
      me.audio.ontimeupdate = () => { if (me.audio.duration > 0 && !clip.truncated) setAt(Math.round(me.audio.currentTime / me.audio.duration * 1000)); };
      audio.current = me.audio;
      await me.audio.play();
      setState('playing');
      if (clip.truncated) setNote('This is long, so ARO reads the first part.');
    } catch (e) {
      if (current === me) current = null;
      setState('idle');
      setNote(e instanceof Error ? e.message : "Couldn't read this aloud.");
    }
  }

  return { enabled: enabled && !!text.trim(), state, note, at, start: () => void start(), stop };
}

export function ReadAloud({ text, label = false }: { text: string; label?: boolean }) {
  const { enabled, state, note, start, stop } = useReadAloud(text);
  if (!enabled) return null;
  const title = state === 'loading' ? 'Preparing voice…' : state === 'playing' ? 'Stop reading' : 'Read aloud';
  const Icon = state === 'loading' ? Loader2 : state === 'playing' ? Square : Volume2;
  return (
    <span className="inline-flex items-center gap-2">
      <button type="button" className={label ? 'btn-ghost' : 'rounded-lg p-1.5 text-text-muted hover:text-text-primary'} title={title} aria-label={title}
        disabled={state === 'loading'} onClick={() => (state === 'playing' ? stop() : start())}>
        <Icon size={label ? 14 : 16} aria-hidden className={`${label ? 'mr-1.5 inline -mt-0.5' : ''} ${state === 'loading' ? 'animate-spin' : ''}`} />
        {label && title}
      </button>
      {note && <span className="text-xs text-text-muted">{note}</span>}
    </span>
  );
}

/** "Voice-over: Heart, English (US) · watermarked as AI-made" for a video with an ARO Voice voice-over. */
export function voiceoverLabel(meta: Record<string, unknown> | undefined): string | null {
  const vo = meta?.voiceover as { voice?: string; language?: string; error?: string } | undefined;
  if (!vo?.voice || vo.error) return null;
  const name = vo.voice.split('_').pop() ?? vo.voice;
  return `Voice-over: ${name.charAt(0).toUpperCase()}${name.slice(1)}${vo.language ? `, ${vo.language}` : ''} · watermarked as AI-made`;
}
