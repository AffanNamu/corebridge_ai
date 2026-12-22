'use client';

import { useEffect, useRef, useState } from 'react';
import { Camera, CircleAlert, ImagePlus, Loader2, Video, X } from 'lucide-react';
import { useTermsGate } from '@/components/TermsDialog';
import { LiveScreen } from '@/components/visual/LiveScreen';
import { IMAGE_ACCEPT, type ImageAttachment, isImageFile, MAX_IMAGES, readAttachment } from '@/lib/attachments';
import { basisOf, corrected, keepCorrections, type PictureReading, readCircuit, type Seen } from '@/lib/electronics';

const TONE = { sure: 'text-accent-text', likely: 'text-text-secondary', guess: 'text-text-muted' };

/** The user's pictures of a circuit, a board or a diagram: ARO reads them at once, and the user checks what it read. */
export function CircuitPictures({ words, seen, onSeen, onRead, onWords, onBusy }: {
  /** The brief as it stands, for the reading. */
  words: string; seen: Seen | null; onSeen: (s: Seen | null) => void; onRead: (r: PictureReading) => void;
  /** What the user said in the live talk. */
  onWords: (text: string) => void; onBusy: (busy: boolean) => void;
}) {
  const { gate, dialog } = useTermsGate();
  const [pics, setPics] = useState<ImageAttachment[]>([]);
  const [status, setStatus] = useState('');
  const [note, setNote] = useState('');
  const [cautions, setCautions] = useState<string[]>([]);
  const [live, setLive] = useState(false);
  const upload = useRef<HTMLInputElement>(null), camera = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  const kept = useRef(seen);
  kept.current = seen;

  const read = async (list: ImageAttachment[], said: string) => {
    abort.current?.abort();
    const mine = abort.current = new AbortController();
    setNote('');
    setCautions([]);
    if (!list.length) { onSeen(null); setStatus(''); onBusy(false); return; }
    setStatus('Looking at the picture…');
    onBusy(true);
    try {
      const r = await gate(() => readCircuit(list, said, (t) => { if (!mine.signal.aborted) setStatus(t); }, mine.signal));
      if (mine.signal.aborted) return;
      if (r.seen) { onSeen(keepCorrections(kept.current, r.seen)); onRead(r); setCautions(r.cautions); } else { onSeen(null); setNote(`ARO can’t see a circuit or a chip here. ${r.summary}`); }
    } catch (e) {
      if (!mine.signal.aborted) setNote(e instanceof Error ? e.message : String(e));
    } finally {
      if (!mine.signal.aborted) { setStatus(''); onBusy(false); }
    }
  };
  const put = (more: ImageAttachment[], said = words) => {
    if (!more.length) return;
    const list = [...pics, ...more].slice(0, MAX_IMAGES);
    setPics(list);
    void read(list, said).then(() => { if (pics.length + more.length > MAX_IMAGES) setNote(`ARO reads up to ${MAX_IMAGES} pictures at once.`); });
  };
  const add = async (files: Iterable<File>) => {
    const got: ImageAttachment[] = [];
    for (const f of files) {
      const r = await readAttachment(f);
      if ('image' in r) got.push(r.image); else setNote('error' in r ? r.error : 'Only pictures can be added here.');
    }
    put(got);
  };
  const latest = useRef(add);
  latest.current = add;
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      const files = [...(e.clipboardData?.files ?? [])].filter(isImageFile);
      if (files.length) { e.preventDefault(); void latest.current(files); }
    };
    document.addEventListener('paste', paste);
    return () => { document.removeEventListener('paste', paste); abort.current?.abort(); };
  }, []);

  const button = 'btn-ghost px-3';
  return (
    <section className="mt-4 rounded-2xl border border-dashed border-border p-3 sm:p-4" aria-label="Pictures" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); void add([...e.dataTransfer.files]); }}>
      {dialog}
      {live && (
        <LiveScreen video onClose={() => setLive(false)} use={{
          studio: 'electronics', label: 'Use for the design', hint: 'Show ARO your circuit, board or drawing, and say what you want from it.',
          onUse: (p, said) => { setLive(false); if (said) onWords(said); if (p) put([p], [words, said].filter(Boolean).join('\n')); },
        }} />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} onClick={() => upload.current?.click()}><ImagePlus size={18} aria-hidden />Add a picture</button>
        <button type="button" className={`${button} [@media(pointer:fine)]:hidden`} onClick={() => camera.current?.click()}><Camera size={18} aria-hidden />Take a photo</button>
        <button type="button" className={button} onClick={() => setLive(true)}><Video size={18} aria-hidden />Live camera</button>
      </div>
      <input ref={upload} type="file" accept={IMAGE_ACCEPT} multiple className="hidden" onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = ''; }} />
      <input ref={camera} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { void add([...(e.target.files ?? [])]); e.target.value = ''; }} />
      {pics.length === 0
        ? <p className="mt-2 text-sm text-text-muted">A schematic, a hand drawing, a board, or a block or timing diagram. ARO reads the parts, and you check them.</p>
        : (
          <div className="mt-3 flex flex-wrap gap-2">
            {pics.map((p, i) => (
              <div key={`${i}${p.data.length}`} className="relative">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`data:${p.mimeType};base64,${p.data}`} alt={`Picture ${i + 1}`} className="h-20 w-24 rounded-xl border border-border bg-white object-contain" />
                <button type="button" className="absolute -right-1.5 -top-1.5 rounded-full bg-black/75 p-1 text-white" aria-label="Remove picture" onClick={() => { const list = pics.filter((_, j) => j !== i); setPics(list); void read(list, words); }}><X size={13} aria-hidden /></button>
              </div>
            ))}
          </div>
        )}
      {status && <p role="status" className="mt-3 flex items-center gap-2 text-sm text-text-secondary"><Loader2 size={16} aria-hidden className="motion-safe:animate-spin" />{status}</p>}
      {note && <p role="alert" className="mt-3 text-sm text-text-secondary">{note}</p>}
      {seen && !status && <SeenList seen={seen} onSeen={onSeen} cautions={cautions} />}
    </section>
  );
}

/** What ARO read, with every value open to correction. */
export function SeenList({ seen, onSeen, cautions }: { seen: Seen; onSeen: (s: Seen) => void; cautions: string[] }) {
  return (
    <div className="mt-4 border-t border-border pt-4">
      <h2 className="font-semibold">What ARO read</h2>
      <p className="text-sm text-text-muted">{seen.title}. Correct a value by typing over it.</p>
      {seen.parts.length > 0 && (
        <ul className="mt-3 divide-y divide-border/60">
          {seen.parts.map((p) => (
            <li key={p.ref} className="grid grid-cols-[2.25rem_minmax(0,1fr)_6.5rem] items-center gap-x-2 py-2 text-sm sm:grid-cols-[3rem_minmax(0,1fr)_8.5rem_7.5rem] sm:gap-x-3">
              <span className="font-mono font-semibold">{p.ref}</span>
              <span className="min-w-0 text-text-secondary">{p.what}<span className={`block text-xs sm:hidden ${TONE[p.sure]}`}>{basisOf(p)}</span></span>
              <input className="input rounded-xl px-3 py-2 font-mono text-sm" aria-label={`Value of ${p.ref}`} placeholder="Value?" maxLength={60} value={p.value} onChange={(e) => onSeen(corrected(seen, p.ref, e.target.value))} />
              <span className={`hidden text-xs sm:block ${TONE[p.sure]}`} title={p.from}>{basisOf(p)}</span>
            </li>
          ))}
        </ul>
      )}
      {seen.figures.length > 0 && <p className="mt-3 text-sm"><span className="font-medium">Figures: </span>{seen.figures.map((f) => `${f.name} ${f.value}`).join(', ')}</p>}
      {(seen.nets.length > 0 || seen.links.length > 0) && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer font-medium">Connections ({seen.nets.length + seen.links.length})</summary>
          <ul className="mt-2 space-y-1 text-text-secondary">
            {seen.nets.map((n, i) => <li key={`n${i}`}><span className="font-mono text-text-primary">{n.name}</span>: {n.pins.join(', ')}{n.sure !== 'sure' && ' (not certain)'}</li>)}
            {seen.links.map((l) => <li key={l}>{l}</li>)}
          </ul>
        </details>
      )}
      {seen.unclear.length > 0 && (
        <div className="mt-3 rounded-xl bg-raised p-3 text-sm">
          <p className="flex items-center gap-2 font-medium"><CircleAlert size={16} aria-hidden />Not clear in the picture</p>
          <ul className="mt-1.5 list-disc space-y-1 ps-5 text-text-secondary">{seen.unclear.map((u) => <li key={u}>{u}</li>)}</ul>
          <p className="mt-2 text-text-muted">Answer in the brief, or leave it: ARO then chooses and says so in the report.</p>
        </div>
      )}
      {cautions.length > 0 && <p className="mt-3 text-sm text-text-secondary">{cautions.join(' ')}</p>}
    </div>
  );
}
