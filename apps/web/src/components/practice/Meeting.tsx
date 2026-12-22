'use client';

import { AudioLines, Captions, CaptionsOff, Keyboard, MessageSquareText, Mic, MicOff, Pause, PhoneOff, Play, RotateCcw, Send, Video, VideoOff, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SpeechPanel } from '@/components/Speech';
import { useTermsGate } from '@/components/TermsDialog';
import { AvatarLife } from '@/lib/conversation/life';
import { PracticeTalk, type TalkView } from '@/lib/conversation/talk';
import { Ears } from '@/lib/live';
import { partnerOf, type Session } from '@/lib/practice';
import { Avatar } from './Avatar';

const CAMERA: Record<string, string> = {
  NotAllowedError: 'The camera is blocked for this site. You can go on without it.', NotFoundError: 'No camera was found.', NotReadableError: 'Another program is using the camera.',
};
const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** The conversation, like a video call. `onEnd` gets how long it was and whether feedback is wanted. */
export function Meeting({ session, onEnd }: { session: Session; onEnd: (seconds: number, feedback: boolean) => void }) {
  const { gate, dialog } = useTermsGate();
  const partner = partnerOf(session.setup.partner);
  const [view, setView] = useState<TalkView | null>(null);
  const [captions, setCaptions] = useState(true);
  const [words, setWords] = useState(false);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState('');
  const [camera, setCamera] = useState(false);
  const [problem, setProblem] = useState('');
  const [leaving, setLeaving] = useState(false);
  const [accent, setAccent] = useState(false);
  const goOn = useRef(false);
  const talk = useRef<PracticeTalk | null>(null);
  const self = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const terms = useRef(gate);
  terms.current = gate;
  const life = useMemo(() => new AvatarLife(session.setup.style, typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches), [session.setup.style]);

  const cameraOff = useCallback(() => { stream.current?.getTracks().forEach((t) => t.stop()); stream.current = null; setCamera(false); }, []);
  const cameraOn = async () => {
    setProblem('');
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: 'user', width: { ideal: 640 } } });
      if (!self.current) { s.getTracks().forEach((t) => t.stop()); return; }
      stream.current = s;
      s.getVideoTracks()[0]!.addEventListener('ended', cameraOff);
      self.current.srcObject = s;
      setCamera(true);
      await self.current.play().catch(() => {});
    } catch (e) { setProblem(CAMERA[(e as Error).name] ?? 'The camera could not be started.'); }
  };

  useEffect(() => {
    const t = new PracticeTalk(session, setView, { voice: partner.voice, life, run: async (request) => { await terms.current(request); } });
    talk.current = t;
    setView(t.view);
    setTyping(!Ears.supported);
    t.begin();
    const hidden = () => { if (document.hidden) { t.pause(); if (stream.current) { cameraOff(); } } };
    document.addEventListener('visibilitychange', hidden);
    return () => { document.removeEventListener('visibilitychange', hidden); t.close(); cameraOff(); };
    // Only once: the conversation lives as long as this screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { if (words) bottom.current?.scrollIntoView({ block: 'end' }); }, [words, view?.lines]);

  if (!view) return null;
  const { state } = view;
  const planned = session.setup.minutes * 60;
  const said = view.lines.some((l) => l.who === 'user');
  const end = (feedback: boolean) => { talk.current?.close(); cameraOff(); onEnd(view.seconds, feedback); };
  const label = { ready: 'Joining…', listening: view.heard ? 'You are speaking' : 'Listening to you', thinking: view.lines.length ? 'Thinking' : 'Joining…', speaking: `${partner.name} is speaking`, paused: 'Paused', quiet: view.retry ? 'Not connected' : 'Microphone off', ended: 'The conversation is over' }[state];
  const round = 'grid h-12 w-12 sm:h-14 sm:w-14 shrink-0 place-items-center rounded-full transition disabled:opacity-40';
  const on = 'bg-white text-black', off = 'bg-[#2a2a33] text-white';
  // The question stays until the user begins to answer.
  const mine = state !== 'speaking' && !!view.heard;
  const caption = mine ? view.heard : ['listening', 'speaking', 'paused', 'quiet'].includes(state) ? view.caption : '';

  return (
    <div role="dialog" aria-modal="true" aria-label={session.title} data-testid="meeting" data-state={state} className="fixed inset-0 z-50 flex flex-col bg-[#0b0b0f] text-white">
      {dialog}
      <header className="flex items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">{session.title}</p>
          <p className="text-xs text-white/65">{clock(view.seconds)} of about {clock(planned)}{session.setup.mode === 'spontaneous' ? ' · Surprise questions' : ''}</p>
        </div>
        <button className={`rounded-full p-3 ${accent ? 'bg-white/20' : 'bg-white/5'}`} aria-pressed={accent} aria-label="Accent" title="Accent" disabled={state === 'ended' || leaving} onClick={() => { goOn.current = state !== 'paused'; talk.current?.pause(); setAccent(true); }}><AudioLines size={20} aria-hidden /></button>
        <button className={`rounded-full p-3 ${captions ? 'bg-white/20' : 'bg-white/5'}`} aria-pressed={captions} aria-label="Captions" title="Captions" onClick={() => setCaptions(!captions)}>{captions ? <Captions size={20} aria-hidden /> : <CaptionsOff size={20} aria-hidden />}</button>
        <button className={`rounded-full p-3 ${words ? 'bg-white/20' : 'bg-white/5'}`} aria-pressed={words} aria-label="Transcript" title="Transcript" onClick={() => setWords(!words)}><MessageSquareText size={20} aria-hidden /></button>
      </header>

      <div className="relative flex min-h-0 flex-1 gap-3 px-3">
        <div className={`relative min-w-0 flex-1 overflow-hidden rounded-3xl ${state === 'speaking' ? 'ring-2 ring-accent' : ''}`}>
          <Avatar id={partner.id} name={partner.name} life={life} className={`h-full w-full ${state === 'paused' ? 'opacity-40' : ''}`} />
          <div className="absolute left-3 top-3 flex flex-wrap items-center gap-2">
            <span className="rounded-full bg-black/65 px-3 py-1.5 text-sm font-semibold">{partner.name}</span>
            <span className="rounded-full bg-black/65 px-3 py-1.5 text-xs">AI character</span>
          </div>
          <div className={`absolute bottom-3 right-3 aspect-[3/4] w-24 overflow-hidden rounded-2xl border border-white/25 bg-black sm:aspect-video sm:w-52 ${camera ? '' : 'hidden'}`}>
            <video ref={self} playsInline muted className="h-full w-full -scale-x-100 object-cover" />
            <span className="absolute inset-x-0 bottom-0 bg-black/60 px-2 py-0.5 text-[11px]">Only you see this</span>
          </div>
          {captions && caption && (
            <p dir="auto" className={`absolute bottom-3 left-3 max-h-[38%] overflow-y-auto rounded-2xl bg-black/70 px-4 py-2 text-lg leading-snug ${camera ? 'right-32 sm:right-60' : 'right-3'}`} data-testid="caption">
              <span className="mr-2 text-sm font-semibold text-accent">{mine ? 'You' : partner.name}</span>{caption}
            </p>
          )}
          {accent && (
            <div className="absolute inset-0 z-10 grid place-items-center overflow-y-auto bg-black/60 p-4">
              <div role="dialog" aria-label="Voice" className="max-h-full w-full max-w-md overflow-y-auto rounded-3xl bg-surface p-5 text-text-primary">
                <h2 className="mb-2 text-lg font-semibold">Voice</h2>
                <SpeechPanel partner={{ name: partner.name, voice: partner.voice, lang: session.setup.language }} />
                <button className="btn-primary mt-4 w-full" onClick={() => { setAccent(false); if (goOn.current) void talk.current?.resume(); }}>Done</button>
              </div>
            </div>
          )}
          {state === 'paused' && !accent && <button className="absolute inset-0 grid place-items-center" onClick={() => void talk.current?.resume()}><span className="rounded-full bg-white px-6 py-3 font-semibold text-black">Continue</span></button>}
          {(state === 'ended' || leaving) && (
            <div className="absolute inset-0 grid place-items-center bg-black/60 p-5">
              <div className="w-full max-w-sm rounded-3xl bg-[#17171e] p-6 text-center">
                <p className="text-lg font-bold">{state === 'ended' ? 'That was the conversation' : 'End the conversation?'}</p>
                <p className="mt-1 text-sm text-white/70">{said ? 'ARO can tell you what was strong and what to improve.' : 'You haven’t said anything yet.'}</p>
                <div className="mt-5 flex flex-col gap-2">
                  {said && <button className="btn-primary w-full py-3" onClick={() => end(true)}>End and get feedback</button>}
                  <button className="rounded-full bg-white/10 px-4 py-3 text-sm font-semibold" onClick={() => end(false)}>{said ? 'End without feedback' : 'Leave'}</button>
                  {state !== 'ended' && <button className="px-4 py-2 text-sm underline" onClick={() => { setLeaving(false); void talk.current?.resume(); }}>Go on talking</button>}
                </div>
              </div>
            </div>
          )}
        </div>
        {words && (
          <aside aria-label="Transcript" className="absolute inset-0 z-10 mx-3 overflow-y-auto rounded-3xl bg-[#17171e] p-4 lg:static lg:mx-0 lg:w-96 lg:shrink-0">
            <div className="mb-3 flex items-center"><h2 className="flex-1 font-semibold">Transcript</h2><button className="p-2 lg:hidden" aria-label="Close the transcript" onClick={() => setWords(false)}><X size={18} aria-hidden /></button></div>
            {view.lines.map((l, i) => <p key={i} dir="auto" className="mb-3 text-[15px] leading-relaxed"><b className={`mr-2 text-sm ${l.who === 'user' ? 'text-white/70' : 'text-accent'}`}>{l.who === 'user' ? 'You' : partner.name}</b>{l.text}{l.cut ? ' …' : ''}</p>)}
            <div ref={bottom} />
          </aside>
        )}
      </div>

      <div className="px-4 pb-5 pt-3">
        <div className="mx-auto flex max-w-2xl flex-col items-center">
          <div className="flex min-h-[2.25rem] items-center gap-3">
            <p role="status" className="flex items-center gap-2 text-sm font-semibold text-white/80"><span className={`h-2.5 w-2.5 rounded-full ${state === 'listening' ? 'bg-accent motion-safe:animate-pulse' : state === 'thinking' ? 'bg-[#ffd08a] motion-safe:animate-pulse' : state === 'speaking' ? 'bg-accent' : 'bg-white/35'}`} />{label}</p>
            {state === 'speaking' && <button className="rounded-full bg-white/10 px-4 py-1.5 text-sm" onClick={() => talk.current?.interrupt()}>{view.hearsYou ? 'Just talk, or click to stop' : 'Interrupt'}</button>}
            {state === 'thinking' && view.lines.length > 0 && !view.heard && <button className="rounded-full bg-white/10 px-4 py-1.5 text-sm" onClick={() => talk.current?.interrupt()}>I wasn’t finished</button>}
            {state === 'listening' && view.heard && <button className="rounded-full bg-white/10 px-4 py-1.5 text-sm" onClick={() => talk.current?.finishAnswer()}>Done</button>}
            {view.retry && <button className="rounded-full bg-white px-4 py-1.5 text-sm font-semibold text-black" onClick={() => talk.current?.retry()}>Try again</button>}
          </div>
          {(view.notice || problem) && <p role="alert" className="mt-1 text-center text-sm text-[#ffd08a]">{view.notice || problem}</p>}
          {view.silent && <p className="mt-1 text-center text-sm text-[#ffd08a]">This device has no voice for this language, so read {partner.name}’s words.</p>}
          {typing && (
            <form className="mt-2 flex w-full gap-2" onSubmit={(e) => { e.preventDefault(); if (typed.trim() && (state === 'listening' || state === 'quiet')) { talk.current?.type(typed); setTyped(''); } }}>
              <input dir="auto" className="min-w-0 flex-1 rounded-full bg-white/15 px-4 py-3 placeholder:text-white/60" aria-label="Your answer" placeholder={Ears.supported ? 'Type your answer' : 'This browser can’t listen. Type your answer; you still hear the voice.'} value={typed} onChange={(e) => setTyped(e.target.value)} />
              <button className="btn-primary h-12 w-12 shrink-0 p-0" aria-label="Send" disabled={!typed.trim() || !(state === 'listening' || state === 'quiet')}><Send size={18} aria-hidden /></button>
            </form>
          )}
          <div className="mt-3 flex justify-center gap-2 sm:gap-3">
            {Ears.supported && <button className={`${round} ${view.mic ? on : off}`} aria-pressed={view.mic} aria-label={view.mic ? 'Turn off the microphone' : 'Turn on the microphone'} title="Microphone" onClick={() => talk.current?.toggleMic()}>{view.mic ? <Mic size={22} aria-hidden /> : <MicOff size={22} aria-hidden />}</button>}
            <button className={`${round} ${camera ? on : off}`} aria-pressed={camera} aria-label={camera ? 'Turn off your camera' : 'See yourself'} title="Your camera" onClick={() => (camera ? cameraOff() : void cameraOn())}>{camera ? <Video size={22} aria-hidden /> : <VideoOff size={22} aria-hidden />}</button>
            <button className={`${round} ${off}`} aria-label="Say it again" title="Say it again" disabled={!['listening', 'quiet'].includes(state) || view.lines.length === 0} onClick={() => talk.current?.repeat()}><RotateCcw size={22} aria-hidden /></button>
            <button className={`${round} ${typing ? on : off}`} aria-pressed={typing} aria-label="Type instead" title="Type instead" onClick={() => setTyping(!typing)}><Keyboard size={22} aria-hidden /></button>
            <button className={`${round} ${off}`} aria-label={state === 'paused' ? 'Continue' : 'Pause'} title={state === 'paused' ? 'Continue' : 'Pause'} disabled={state === 'ended'} onClick={() => (state === 'paused' ? void talk.current?.resume() : talk.current?.pause())}>{state === 'paused' ? <Play size={22} aria-hidden /> : <Pause size={22} aria-hidden />}</button>
            <button className={`${round} bg-[#d92d20]`} aria-label="End" title="End" onClick={() => { talk.current?.pause(); setLeaving(true); }}><PhoneOff size={22} aria-hidden /></button>
          </div>
          <p className="mt-3 text-center text-xs text-white/55">{partner.name} is made by AI, not a real person. Nothing is recorded: your browser turns speech into text, and your camera picture stays on this device.</p>
        </div>
      </div>
    </div>
  );
}
