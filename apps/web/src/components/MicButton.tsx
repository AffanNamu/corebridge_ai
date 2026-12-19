'use client';

import { Mic } from 'lucide-react';
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';

// Dictation with the browser's own speech recognition (Web Speech API: Chrome, Edge, Safari). The button hides
// where the browser has none (Firefox). What is said is added after what was already typed; recognition restarts
// itself after a pause until the user taps the button again or sends.

/* eslint-disable @typescript-eslint/no-explicit-any */
function recognizer(): any {
  if (typeof window === 'undefined') return null;
  const Ctor = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
  return Ctor ? new Ctor() : null;
}

export function speechSupported(): boolean {
  return typeof window !== 'undefined' && !!((window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition);
}

export interface MicHandle { stop(): void }

export const MicButton = forwardRef<MicHandle, { value: string; onChange: (text: string) => void; className?: string }>(
  function MicButton({ value, onChange, className }, ref) {
    const [supported, setSupported] = useState(false);
    const [listening, setListening] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const rec = useRef<any>(null);
    const wanted = useRef(false);
    const before = useRef('');
    const done = useRef('');
    const latest = useRef(value);
    latest.current = value;

    useEffect(() => { setSupported(speechSupported()); }, []);

    const stop = () => {
      wanted.current = false;
      rec.current?.stop();
      rec.current = null;
      setListening(false);
    };
    useImperativeHandle(ref, () => ({ stop }));
    useEffect(() => () => { wanted.current = false; rec.current?.abort?.(); }, []);

    const listen = () => {
      const r = recognizer();
      if (!r) return;
      r.continuous = true;
      r.interimResults = true;
      r.lang = navigator.language || 'en-US';
      r.onresult = (ev: any) => {
        if (!wanted.current) return; // A late result after stop must not put sent words back in the box.
        let finals = '';
        let interim = '';
        for (let i = ev.resultIndex; i < ev.results.length; i++) {
          const t = ev.results[i][0].transcript;
          if (ev.results[i].isFinal) finals += t; else interim += t;
        }
        if (finals) done.current = `${done.current} ${finals}`.trim();
        const spoken = `${done.current} ${interim}`.trim();
        const sep = before.current.trim() ? ' ' : '';
        onChange(`${before.current}${sep}${spoken}`);
      };
      r.onerror = (ev: any) => {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') {
          setError('Allow the microphone for this site to speak your message.');
          stop();
        }
      };
      // The browser ends recognition after a silence: start again while the user still wants it.
      r.onend = () => { if (wanted.current) { try { r.start(); } catch { stop(); } } };
      rec.current = r;
      r.start();
    };

    const toggle = () => {
      if (listening) return stop();
      setError(null);
      before.current = latest.current;
      done.current = '';
      wanted.current = true;
      setListening(true);
      try { listen(); } catch { stop(); }
    };

    if (!supported) return null;
    return (
      <span className="relative inline-flex">
        <button type="button" onClick={toggle} aria-pressed={listening}
          aria-label={listening ? 'Stop listening' : 'Speak your message'} title={listening ? 'Stop listening' : 'Speak your message'}
          className={`h-11 w-11 shrink-0 rounded-full p-0 ${listening ? 'bg-accent/20 text-accent-text motion-safe:animate-pulse' : 'btn-ghost'} ${className ?? ''}`}>
          <Mic size={18} aria-hidden className="mx-auto" />
        </button>
        {error && <span role="alert" className="absolute bottom-12 right-0 w-56 rounded-lg border border-border bg-surface p-2 text-xs text-error">{error}</span>}
      </span>
    );
  },
);
