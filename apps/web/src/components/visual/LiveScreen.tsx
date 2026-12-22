'use client';

import { AudioLines, AudioWaveform, Check, Flashlight, Keyboard, Mic, MicOff, Send, SwitchCamera, Video, VideoOff, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { SpeechPanel } from '@/components/Speech';
import { useTermsGate } from '@/components/TermsDialog';
import { MAX_IMAGE_SIDE, type ImageAttachment } from '@/lib/attachments';
import { Ears, LiveTalk, type LiveView } from '@/lib/live';
import { FIELDS, SCENE, SceneWatch } from '@/lib/visual';

const WHY: Record<string, string> = {
  NotAllowedError: 'The camera is blocked for this site. Allow it in your browser’s site settings.',
  NotFoundError: 'No camera was found.',
  NotReadableError: 'Another program is using the camera. Close it and try again.',
};

/** Talking with ARO: the microphone, the camera, and a way out. Always dark, like a call. `onClose` gets the project the work went into.
 *  `use`: the talk belongs to a studio, which takes the picture and the user's words over. */
export function LiveScreen({ projectId = null, video: withVideo = false, use, onClose }: {
  projectId?: string | null; video?: boolean; use?: { studio: 'electronics'; label: string; hint: string; onUse: (picture: ImageAttachment | null, words: string) => void }; onClose: (projectId: string | null) => void;
}) {
  const { gate, dialog } = useTermsGate();
  const [view, setView] = useState<LiveView | null>(null);
  const [video, setVideo] = useState(false);
  const [side, setSide] = useState<'environment' | 'user'>('environment');
  const [cameras, setCameras] = useState(1);
  const [problem, setProblem] = useState('');
  const [typed, setTyped] = useState('');
  const [hears, setHears] = useState(true);
  const [typing, setTyping] = useState(false);
  const [choosing, setChoosing] = useState(false);
  /** The camera's lamp: null when it has none. */
  const [light, setLight] = useState<boolean | null>(null);
  const talk = useRef<LiveTalk | null>(null);
  const screen = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const watch = useRef<SceneWatch | null>(null);
  const terms = useRef(gate);
  terms.current = gate;

  const off = useCallback(() => {
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
    setVideo(false);
  }, []);
  const on = useCallback(async (facing: 'environment' | 'user') => {
    off();
    setProblem('');
    if (!navigator.mediaDevices?.getUserMedia) return setProblem('This browser can’t use the camera here.');
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
      if (!screen.current) return s.getTracks().forEach((t) => t.stop());
      stream.current = s;
      s.getVideoTracks()[0]!.addEventListener('ended', off);
      screen.current.srcObject = s;
      await screen.current.play().catch(() => {});
      // A look costs about as much as a question, so not more often than this.
      watch.current = new SceneWatch(20, 12_000);
      setLight((s.getVideoTracks()[0]!.getCapabilities?.() as { torch?: boolean } | undefined)?.torch ? false : null);
      setVideo(true);
      setCameras((await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === 'videoinput').length);
    } catch (e) {
      setProblem(WHY[(e as Error).name] ?? 'The camera could not be started.');
    }
  }, [off]);

  /** As in a call: the camera goes on, and ARO says what it sees without being asked. */
  const firstLook = useCallback(async () => {
    if (!stream.current) return;
    await new Promise((r) => setTimeout(r, 700)); // the camera needs a moment to get the light right
    if (stream.current) await talk.current?.look(true);
  }, []);

  const small = useCallback((): Uint8Array | null => {
    const v = screen.current;
    if (!stream.current || !v?.videoWidth) return null;
    const c = document.createElement('canvas');
    c.width = SCENE.width; c.height = SCENE.height;
    const pen = c.getContext('2d', { willReadFrequently: true })!;
    pen.drawImage(v, 0, 0, c.width, c.height);
    const d = pen.getImageData(0, 0, c.width, c.height).data;
    return Uint8Array.from({ length: c.width * c.height }, (_, i) => 0.299 * d[i * 4]! + 0.587 * d[i * 4 + 1]! + 0.114 * d[i * 4 + 2]!);
  }, []);
  const picture = useCallback((): ImageAttachment | null => {
    const v = screen.current;
    if (!stream.current || !v?.videoWidth) return null;
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(v.videoWidth, v.videoHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(v.videoWidth * scale); c.height = Math.round(v.videoHeight * scale);
    c.getContext('2d')!.drawImage(v, 0, 0, c.width, c.height);
    const f = small();
    if (f) watch.current?.mark(f, performance.now());
    return { name: 'live.jpg', mimeType: 'image/jpeg', data: c.toDataURL('image/jpeg', 0.88).split(',')[1]! };
  }, [small]);

  useEffect(() => {
    const t = new LiveTalk(setView, async (request) => { await terms.current(request); }, projectId);
    talk.current = t;
    t.picture = picture;
    t.studio = use?.studio;
    setView(t.view);
    setHears(Ears.supported);
    void (async () => { if (withVideo) await on('environment'); t.listen(); await firstLook(); })();
    const hidden = () => { if (document.hidden) { t.sleep(); if (stream.current) { off(); setProblem('The camera was switched off while you were away.'); } } };
    document.addEventListener('visibilitychange', hidden);
    return () => { document.removeEventListener('visibilitychange', hidden); t.close(); off(); };
    // Only once: the talk lives as long as this screen.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ARO speaks by itself when the camera shows something new.
  useEffect(() => {
    if (!video) return;
    const timer = setInterval(() => {
      const w = watch.current, f = small();
      if (w && f && talk.current?.mayLook && w.looks < w.limit && w.look(f, performance.now())) void talk.current.look();
    }, 500);
    return () => clearInterval(timer);
  }, [video, small]);

  const close = useCallback(() => onClose(talk.current?.view.projectId ?? null), [onClose]);
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [close]);

  const v = view ?? { state: 'quiet', heard: '', answer: '', notice: '', mic: false, projectId, category: '', visual: null, firstLook: false, hearsYou: false } as LiveView;
  const busy = v.state === 'thinking' || v.state === 'speaking';
  const label = { listening: v.heard ? 'You' : v.firstLook ? 'Looking' : 'Listening', thinking: video ? 'Looking' : 'Thinking', speaking: 'ARO', quiet: v.firstLook ? 'Looking' : hears ? 'Microphone off' : 'Type to talk' }[v.state];
  // ARO's last words stay until the user answers.
  const said = v.state === 'listening' && !v.heard && !v.firstLook;
  const text = { listening: v.heard || (said ? v.answer : ''), thinking: v.answer || v.heard, speaking: v.answer, quiet: hears ? '' : v.answer }[v.state];
  const notice = v.notice || problem;
  const hint = video ? v.firstLook ? 'ARO is looking. You can already talk.' : use ? use.hint : 'Just talk. ARO sees what your camera shows, and speaks when you show it something new.' : v.projectId ? 'Say what you measured, what you see, or ask for the next step.' : 'Talk about anything, or turn on the video and show ARO something.';
  const tap = () => (v.state === 'quiet' ? talk.current?.listen() : talk.current?.interrupt());
  const round = 'grid h-16 w-16 place-items-center rounded-full transition';

  return (
    <div role="dialog" aria-modal="true" aria-label="ARO Live" data-testid="live-screen" className="fixed inset-0 z-50 flex flex-col bg-[#0b0b0f] text-white">
      {dialog}
      <video ref={screen} playsInline muted className={`absolute inset-0 h-full w-full object-cover ${video ? '' : 'hidden'}`} />
      {video && <div className="absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-black/70 to-transparent" />}
      <header className="relative flex items-start gap-3 p-5">
        <div className="flex-1">
          <p className="text-lg font-bold">ARO Live</p>
          {v.projectId && <button className="mt-2 rounded-full border border-accent bg-black/60 px-4 py-2 text-sm" onClick={close}>{['ARO Vision', FIELDS[v.category], 'Open'].filter(Boolean).join(' · ')}</button>}
        </div>
        {video && light !== null && <button className={`rounded-full p-3 ${light ? 'bg-white text-black' : 'bg-black/60'}`} aria-pressed={light} aria-label={light ? 'Turn off the light' : 'Turn on the light'} onClick={() => { void stream.current?.getVideoTracks()[0]?.applyConstraints({ advanced: [{ torch: !light } as MediaTrackConstraintSet] }).then(() => setLight(!light)).catch(() => {}); }}><Flashlight size={20} aria-hidden /></button>}
        <button className="rounded-full bg-black/60 p-3" aria-label="Language and voice" title="Language and voice" onClick={() => { if (busy) talk.current?.interrupt(); talk.current?.mute(); setChoosing(true); }}><AudioWaveform size={20} aria-hidden /></button>
        {hears && <button className="rounded-full bg-black/60 p-3" aria-pressed={typing} aria-label="Type instead" onClick={() => setTyping(!typing)}><Keyboard size={20} aria-hidden /></button>}
        {video && cameras > 1 && <button className="rounded-full bg-black/60 p-3" aria-label="Switch camera" onClick={() => { const n = side === 'environment' ? 'user' : 'environment'; setSide(n); void on(n); }}><SwitchCamera size={20} aria-hidden /></button>}
      </header>
      {choosing && (
        <div role="dialog" aria-modal="true" aria-label="Language and voice" className="absolute inset-0 z-10 grid place-items-center overflow-y-auto bg-black/70 p-4">
          <div className="card w-full max-w-md p-5">
            <h2 className="text-lg font-semibold text-text-primary">Language and voice</h2>
            <SpeechPanel />
            <button className="btn-primary mt-4 w-full" onClick={() => { setChoosing(false); talk.current?.listen(); }}>Done</button>
          </div>
        </div>
      )}
      <div className="relative grid min-h-0 flex-1 place-items-center">
        {!video && (
          <button onClick={tap} aria-label={v.state === 'quiet' ? 'Talk' : busy ? 'Stop and talk' : 'Send now'}
            className={`grid h-[min(220px,26vh)] w-[min(220px,26vh)] place-items-center rounded-full ${v.state === 'quiet' ? 'bg-[#2a2a33]' : 'bg-brand text-on-accent shadow-[0_0_0_18px_rgb(var(--aro-accent)/0.12)]'} ${v.state === 'speaking' ? 'motion-safe:animate-pulse' : v.state === 'thinking' ? 'opacity-70 motion-safe:animate-pulse' : ''}`}>
            <AudioLines size={56} aria-hidden />
          </button>
        )}
      </div>
      {/* The words stay readable over any picture. */}
      <div className={`relative pt-4 ${video ? 'bg-black/70 backdrop-blur-md' : ''}`}>
      <div className="mx-auto flex max-h-[38vh] w-full max-w-xl flex-col items-center px-5 text-center">
        <p role="status" className="flex items-center gap-2 text-sm font-semibold text-white/75">{video && <span className={`h-3 w-3 rounded-full ${v.state === 'quiet' ? 'bg-white/40' : 'bg-accent motion-safe:animate-pulse'}`} />}{label}</p>
        {text && <p dir="auto" className={`mt-2 min-h-0 overflow-y-auto text-xl leading-relaxed ${said ? 'text-white/70' : ''}`}>{text.replaceAll('**', '')}</p>}
        {!text && !notice && <p className="mt-2 text-white/75">{hint}</p>}
        {notice && <p role="alert" className="mt-2 text-sm text-[#ffd08a]">{notice}</p>}
        {busy && <button className="mt-2 px-3 py-2 text-sm underline" onClick={() => talk.current?.interrupt()}>{v.hearsYou ? 'Just talk, or tap to stop' : v.state === 'speaking' ? 'Tap to speak' : 'Stop'}</button>}
        {(!hears || typing) && (
          <form className="mt-3 flex w-full gap-2" onSubmit={(e) => { e.preventDefault(); const t = typed.trim(); if (!t) return; if (busy) talk.current?.interrupt(); setTyped(''); void talk.current?.ask(t); }}>
            <input className="min-w-0 flex-1 rounded-full bg-white/15 px-4 py-3 placeholder:text-white/60" placeholder={hears ? 'Write to ARO' : 'This browser can’t listen. Type here, ARO still speaks.'} aria-label="Message" value={typed} onChange={(e) => setTyped(e.target.value)} />
            <button className="btn-primary h-12 w-12 shrink-0 p-0" aria-label="Send" disabled={!typed.trim()}><Send size={18} aria-hidden className="mx-auto" /></button>
          </form>
        )}
      </div>
      <footer className="relative p-5">
        {use && <button className="btn-primary mx-auto mb-4 flex w-fit" disabled={!video && !talk.current?.userWords} onClick={() => use.onUse(picture(), talk.current?.userWords ?? '')}><Check size={18} aria-hidden />{use.label}</button>}
        <div className="mx-auto flex max-w-md justify-evenly">
          {hears && <button className={`${round} ${v.mic ? 'bg-white text-black' : 'bg-[#2a2a33]'}`} aria-pressed={v.mic} aria-label={v.mic ? 'Turn off the microphone' : 'Turn on the microphone'} title="Voice" onClick={() => talk.current?.toggleMic()}>{v.mic ? <Mic size={26} aria-hidden /> : <MicOff size={26} aria-hidden />}</button>}
          <button className={`${round} ${video ? 'bg-white text-black' : 'bg-[#2a2a33]'}`} aria-pressed={video} aria-label={video ? 'Turn off the video' : 'Turn on the video'} title="Video" onClick={() => { if (video) off(); else void on(side).then(firstLook); }}>{video ? <Video size={26} aria-hidden /> : <VideoOff size={26} aria-hidden />}</button>
          <button className={`${round} bg-[#d92d20]`} aria-label="End" title="End" onClick={close}><X size={28} aria-hidden /></button>
        </div>
        <p className="mx-auto mt-4 max-w-md text-center text-xs text-white/60">
          {video && v.projectId ? 'ARO gets still pictures, not the video. Those you talk about are saved in your ARO Vision project, and you can delete them there.' : video ? 'ARO gets still pictures, not the video. Nothing is recorded. Don’t show patient names, passwords or private papers.' : 'Your browser turns speech into text. ARO gets the text; no sound is recorded.'}
        </p>
      </footer>
      </div>
    </div>
  );
}
