'use client';

import { ArrowLeft, AudioLines, Camera, Columns2, ImagePlus, MoreVertical, Send, ShieldAlert, Trash2, Video, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Markdown } from '@/components/Markdown';
import { MoreMenu } from '@/components/HistoryView';
import { MicButton } from '@/components/MicButton';
import { ReadAloud } from '@/components/ReadAloud';
import { useTermsGate } from '@/components/TermsDialog';
import { type ImageAttachment, IMAGE_ACCEPT, MAX_IMAGES, readAttachment } from '@/lib/attachments';
import { TermsRequiredError } from '@/lib/api';
import { askVisual, type Box, expects, PHOTO_CARE, type Visual, visual as call, type VisualAsk, type VisualTurn } from '@/lib/visual';
import { AnnotatedPhoto } from './AnnotatedPhoto';
import { AnswerParts } from './AnswerParts';
import { LiveCamera } from './LiveCamera';
import { LiveScreen } from './LiveScreen';
import { VisualMemory } from './VisualMemory';

type Tab = 'talk' | 'photos' | 'memory';
export type StartWith = 'camera' | 'live' | 'upload' | null;

/** One visual project: the conversation, the photos with ARO's marks, the next step, and everything it remembers. */
export function VisualWorkspace({ id, start, prefill, onId, onLeave }: { id: string | null; start: StartWith; prefill: string; onId: (id: string) => void; onLeave: () => void }) {
  const [v, setV] = useState<Visual | null>(null);
  const [tab, setTab] = useState<Tab>('talk');
  const [text, setText] = useState(prefill);
  const [pics, setPics] = useState<ImageAttachment[]>([]);
  const [taken, setTaken] = useState<'camera' | 'upload'>('upload');
  const [live, setLive] = useState(start === 'live');
  const [busy, setBusy] = useState(false);
  const [say, setSay] = useState('');
  const [status, setStatus] = useState('');
  const [pending, setPending] = useState<{ text: string; pics: string[] } | null>(null);
  const [solved, setSolved] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState<Omit<VisualAsk, 'id'> | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [beside, setBeside] = useState<string | null>(null);
  const [mark, setMark] = useState<string | null>(null);
  const [reading, setReading] = useState('');
  const [menu, setMenu] = useState(false);
  const [talking, setTalking] = useState(false);
  const { gate, dialog } = useTermsGate();
  const cameraInput = useRef<HTMLInputElement>(null);
  const uploadInput = useRef<HTMLInputElement>(null);
  const end = useRef<HTMLDivElement>(null);
  const current = useRef<string | null>(id);
  const stopper = useRef<AbortController | null>(null);

  const show = useCallback((next: Visual) => { setV(next); setPhoto((p) => (p && next.images.some((i) => i.id === p) ? p : next.images.at(-1)?.id ?? null)); }, []);
  useEffect(() => {
    current.current = id;
    if (!id) return;
    if (v?.id === id) return;
    call('get', { id }).then((r) => show(r.visual)).catch((e) => setError((e as Error).message));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(() => () => stopper.current?.abort(), []);
  /** What was said and seen in ARO Live is in the project now. */
  const afterTalk = (p: string) => {
    if (!current.current) { current.current = p; onId(p); }
    call('get', { id: p }).then((r) => show(r.visual)).catch((e) => setError((e as Error).message));
  };
  /** Phones open their own camera; on a computer the live camera takes the picture. */
  const takePhoto = () => { if (matchMedia('(pointer: coarse)').matches) cameraInput.current?.click(); else setLive(true); };
  // The button on the start page was the user's tap: open the camera or the file list right away where the browser allows it.
  useEffect(() => { if (start === 'camera') takePhoto(); if (start === 'upload') uploadInput.current?.click(); }, [start]);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [say, v?.turns.length, pending]);

  const ask = async (p: Omit<VisualAsk, 'id'>) => {
    if (busy) return;
    setBusy(true); setError(''); setRetry(null); setSay(''); setSolved(false); setStatus(p.images?.length ? 'Looking at your photo…' : 'Thinking…');
    setPending({ text: p.message, pics: (p.images ?? []).map((i) => `data:${i.mimeType};base64,${i.data}`) });
    stopper.current = new AbortController();
    try {
      await gate(async () => {
        let words = '';
        for await (const e of askVisual({ ...p, ...(current.current ? { id: current.current } : {}), signal: stopper.current!.signal })) {
          if (e.type === 'status') setStatus(e.text);
          else if (e.type === 'project') { if (!current.current) { current.current = e.id; onId(e.id); } } else if (e.type === 'say') setSay(words += e.text);
          else if (e.type === 'result') {
            show(e.visual);
            setSolved(e.suggest_solved && e.visual.status === 'active');
            if (p.images?.length) { setPhoto(e.visual.images.at(-1)?.id ?? null); setMark(null); }
          }
        }
      });
      setPending(null);
    } catch (e) {
      if (!(e instanceof TermsRequiredError) && (e as Error).name !== 'AbortError') {
        setError((e as Error).message);
        setRetry(p);
        // The photo may already be saved in the project.
        if (current.current) call('get', { id: current.current }).then((r) => show(r.visual)).catch(() => {});
      }
      setPending(null);
    } finally {
      setBusy(false); setStatus('');
    }
  };

  const send = () => {
    const message = text.trim();
    if (!message && !pics.length) return;
    void ask({ turnId: crypto.randomUUID(), message, ...(pics.length ? { images: pics, taken } : {}) });
    setText(''); setPics([]);
  };
  const add = async (files: FileList | null, how: 'camera' | 'upload') => {
    setTaken(how);
    for (const f of Array.from(files ?? [])) {
      const r = await readAttachment(f);
      if ('image' in r) setPics((old) => (old.length < MAX_IMAGES ? [...old, r.image] : old));
      else setError('error' in r ? r.error : 'Pick a picture (JPEG, PNG, WebP).');
    }
  };
  const change = async (action: string, payload: Record<string, unknown>) => {
    setBusy(true); setError('');
    try {
      const r = await call<{ visual?: Visual }>(action, payload);
      if (r.visual) show(r.visual); else if (current.current) show((await call('get', { id: current.current })).visual);
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  };
  const report = async (format: 'pdf' | 'docx' | 'md') => {
    setMenu(false); setBusy(true); setStatus('Writing the report…'); setError('');
    try {
      const r = await call<{ url: string; title: string; notes: string[] }>('report', { id: v!.id, format });
      const a = Object.assign(document.createElement('a'), { href: r.url, download: `${r.title}.${format}`, target: '_blank', rel: 'noopener' });
      a.click();
      setError(['The report is saved in your Library.', ...r.notes].join(' '));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); setStatus(''); }
  };
  const download = async () => {
    setMenu(false);
    try {
      const r = await call<{ visual: unknown }>('export', { id: v!.id });
      const url = URL.createObjectURL(new Blob([JSON.stringify(r.visual, null, 2)], { type: 'application/json' }));
      Object.assign(document.createElement('a'), { href: url, download: `${v!.name}.json` }).click();
      setTimeout(() => URL.revokeObjectURL(url), 5_000);
    } catch (e) { setError((e as Error).message); }
  };
  const remove = async () => {
    setMenu(false);
    if (!confirm(`Delete "${v!.name}" with all its photos, readings and steps? This can't be undone.`)) return;
    try { await call('delete', { id: v!.id, photos: true }); onLeave(); } catch (e) { setError((e as Error).message); }
  };

  const next = v?.status === 'active' ? v.records.find((r) => r.ref === v.state.next_ref) : undefined;
  const image = v?.images.find((i) => i.id === photo);
  const other = v?.images.find((i) => i.id === beside);
  const marksOf = (i: string) => v?.annotations.filter((a) => a.image_id === i) ?? [];
  const area = (box: Box, name: string | null) => {
    if (name) void change('mark_save', { image_id: image!.id, box, label: name, kind: 'box' });
    else { setTab('talk'); void ask({ turnId: crypto.randomUUID(), message: text.trim() || 'Look closer at this part. What is it, and is anything wrong with it?', focus: { image_id: image!.id, box } }); setText(''); }
  };

  const bubble = (t: VisualTurn, i: number) => (
    <div key={i} className={t.role === 'user' ? 'ml-auto max-w-[85%] rounded-card bg-raised px-4 py-3' : 'max-w-full'}>
      {t.role === 'user' ? (
        <>
          {t.image_ids.length > 0 && <div className="mb-2 flex flex-wrap gap-2">{t.image_ids.map((x) => { const im = v!.images.find((y) => y.id === x); return im?.url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <button key={x} onClick={() => { setPhoto(x); setMark(null); setTab('photos'); }} aria-label={`Open photo ${im.n}`}><img src={im.url} alt={`Photo ${im.n}`} className="h-24 rounded-xl object-cover" /></button>
          ) : null; })}</div>}
          {t.text && <p className="whitespace-pre-wrap break-words">{t.text}</p>}
          {t.text.length > 20 && <div className="-mb-1 mt-1 flex justify-end"><ReadAloud text={t.text} /></div>}
        </>
      ) : (
        <>
          <Markdown text={t.text} />
          <AnswerParts turn={t} v={v!} onOpen={(m) => { setPhoto(m.image_id); setMark(m.id); setTab('photos'); }} />
          {t.data.notes?.length ? <ul className="mt-2 space-y-1 border-l-2 border-warning pl-3 text-sm text-text-secondary">{t.data.notes.map((n) => <li key={n}>{n}</li>)}</ul> : null}
        </>
      )}
    </div>
  );

  const nextStep = next && (
    <section className="rounded-card border border-accent/50 bg-surface p-4" data-testid="next-step">
      <h2 className="text-sm font-semibold text-accent-text">Next step</h2>
      <p className="mt-1">{next.text}</p>
      {expects(next.body) && <p className="mt-1 text-sm text-text-secondary">You should read {expects(next.body)}{next.body.typical ? ' (typical, not from your device’s documents)' : ''}.</p>}
      {next.body.safety?.map((s) => <p key={s} className="mt-1 flex gap-2 text-sm text-text-secondary"><ShieldAlert size={16} aria-hidden className="mt-0.5 shrink-0 text-warning" />{s}</p>)}
      {next.body.unit && (
        <form className="mt-3 flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); const n = reading.trim(); if (!n) return; setReading(''); void ask({ turnId: crypto.randomUUID(), message: `${n} ${next.body.unit}` }); }}>
          <input className="input min-w-0 flex-1 py-2" inputMode="decimal" placeholder="Reading" aria-label={`Reading in ${next.body.unit}`} value={reading} onChange={(e) => setReading(e.target.value)} />
          <span className="text-text-secondary">{next.body.unit}</span>
          <button className="btn-primary shrink-0 whitespace-nowrap text-sm" disabled={busy || !/^[-−]?\d+([.,]\d+)?$/.test(reading.trim())}>Save reading</button>
        </form>
      )}
    </section>
  );

  const talk = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-40 flex-1 space-y-5 overflow-y-auto p-4">
        {v?.cautions.length ? <div className="flex gap-3 rounded-card border border-warning/60 bg-surface p-3 text-sm" role="note"><ShieldAlert size={18} aria-hidden className="mt-0.5 shrink-0 text-warning" /><div>{v.cautions.map((c) => <p key={c}>{c}</p>)}</div></div> : null}
        {!v && !pending && !id && (
          <div className="py-6 text-center">
            <p className="text-lg font-semibold">Show ARO what you are working on</p>
            <p className="mx-auto mt-1 max-w-md text-sm text-text-secondary">Take a photo or upload one, and say what you want to know or what is wrong.</p>
            <p className="mx-auto mt-3 max-w-md text-xs text-text-muted">{PHOTO_CARE}</p>
          </div>
        )}
        {v?.turns.map(bubble)}
        {pending && (
          <>
            <div className="ml-auto max-w-[85%] rounded-card bg-raised px-4 py-3">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              {pending.pics.length > 0 && <div className="mb-2 flex flex-wrap gap-2">{pending.pics.map((s, i) => <img key={i} src={s} alt="" className="h-24 rounded-xl object-cover" />)}</div>}
              {pending.text && <p className="whitespace-pre-wrap break-words">{pending.text}</p>}
            </div>
            <div aria-live="polite">{say ? <Markdown text={say} /> : <p className="text-sm text-text-muted motion-safe:animate-pulse">{status}</p>}</div>
          </>
        )}
        {!pending && nextStep}
        {solved && (
          <div className="flex flex-wrap items-center gap-3 rounded-card border border-border bg-surface p-3 text-sm">
            <span className="flex-1">Is the problem solved?</span>
            <button className="btn-primary text-sm" onClick={() => { setSolved(false); void change('update', { id: v!.id, status: 'solved' }); }}>Yes, solved</button>
            <button className="btn-ghost text-sm" onClick={() => setSolved(false)}>Not yet</button>
          </div>
        )}
        {error && <div role="status" className="flex flex-wrap items-center gap-3 rounded-card border border-border bg-raised p-3 text-sm"><span className="min-w-0 flex-1">{error}</span>{retry && <button className="btn-ghost text-sm" disabled={busy} onClick={() => void ask(retry)}>Try again</button>}</div>}
        <div ref={end} />
      </div>
      <form className="border-t border-border bg-canvas p-3" onSubmit={(e) => { e.preventDefault(); send(); }}>
        {pics.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {pics.map((p, i) => (
              <div key={i} className="relative">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`data:${p.mimeType};base64,${p.data}`} alt={p.name} className="h-16 w-16 rounded-xl object-cover" />
                <button type="button" className="absolute -right-1 -top-1 rounded-full bg-black/70 p-0.5 text-white" aria-label="Remove photo" onClick={() => setPics(pics.filter((_, j) => j !== i))}><X size={13} aria-hidden /></button>
              </div>
            ))}
          </div>
        )}
        <textarea className="input max-h-40 min-h-12 w-full resize-none" rows={2} value={text} onChange={(e) => setText(e.target.value)} placeholder={v ? 'Ask, or tell ARO what you measured' : 'What do you want to know, or what is wrong?'} aria-label="Message"
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (!busy) send(); } }} />
        <div className="mt-2 flex items-center gap-1">
          <button type="button" className="rounded-xl p-2.5 text-accent-text hover:bg-raised" aria-label="Take a photo" title="Take a photo" onClick={takePhoto}><Camera size={20} aria-hidden /></button>
          <button type="button" className={`rounded-xl p-2.5 text-accent-text hover:bg-raised ${live ? 'bg-raised' : ''}`} aria-pressed={live} aria-label="Live camera" title="Live camera" onClick={() => setLive(!live)}><Video size={20} aria-hidden /></button>
          <button type="button" className="rounded-xl p-2.5 text-accent-text hover:bg-raised" aria-label="Upload photos" title="Upload photos" onClick={() => uploadInput.current?.click()}><ImagePlus size={20} aria-hidden /></button>
          <MicButton value={text} onChange={setText} />
          <button type="button" className="rounded-xl p-2.5 text-accent-text hover:bg-raised" aria-label="Talk with ARO Live" title="Talk with ARO Live" disabled={busy} onClick={() => setTalking(true)}><AudioLines size={20} aria-hidden /></button>
          <span className="flex-1" />
          <button className="btn-primary inline-flex items-center gap-2" disabled={busy || (!text.trim() && !pics.length)}><Send size={16} aria-hidden />Send</button>
        </div>
        <input ref={cameraInput} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => { void add(e.target.files, 'camera'); e.target.value = ''; }} />
        <input ref={uploadInput} type="file" accept={IMAGE_ACCEPT} multiple className="hidden" onChange={(e) => { void add(e.target.files, 'upload'); e.target.value = ''; }} />
      </form>
    </div>
  );

  const photos = !v?.images.length ? <p className="text-sm text-text-muted">Your photos appear here, with ARO&apos;s marks on them.</p> : (
    <div className="space-y-3">
      <div className="flex gap-2 overflow-x-auto pb-1" role="tablist" aria-label="Photos">
        {v.images.map((i) => (
          <button key={i.id} role="tab" aria-selected={i.id === photo} onClick={() => { setPhoto(i.id); setMark(null); if (beside === i.id) setBeside(null); }} className={`shrink-0 overflow-hidden rounded-xl border-2 ${i.id === photo ? 'border-accent' : 'border-transparent'}`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {i.url ? <img src={i.url} alt={`Photo ${i.n}`} className="h-14 w-16 object-cover" /> : <span className="grid h-14 w-16 place-items-center bg-raised text-xs">{i.n}</span>}
          </button>
        ))}
      </div>
      {image && (
        <div className={other ? 'grid gap-3 xl:grid-cols-2' : ''}>
          <AnnotatedPhoto key={image.id} photo={image} marks={marksOf(image.id)} picked={mark} onPick={setMark} onArea={area} busy={busy} onVerdict={(m, s) => { setMark(null); void change(m.source === 'user' && s === 'rejected' ? 'mark_delete' : 'mark_save', { id: m.id, status: s }); }} />
          {other && <AnnotatedPhoto key={other.id} photo={other} marks={marksOf(other.id)} picked={null} onPick={() => {}} />}
        </div>
      )}
      {image && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <p className="w-full text-text-secondary">Photo {image.n}{image.caption ? `: ${image.caption}` : ''}</p>
          {image.report?.unsure.length ? <p className="w-full text-text-muted">Not clear: {image.report.unsure.slice(0, 3).join('; ')}</p> : null}
          {v.images.length > 1 && (
            <label className="inline-flex items-center gap-2 whitespace-nowrap"><Columns2 size={16} aria-hidden className="shrink-0" />Compare with
              <select className="input w-auto py-1.5 text-sm" value={beside ?? ''} onChange={(e) => setBeside(e.target.value || null)}>
                <option value="">no photo</option>{v.images.filter((i) => i.id !== photo).map((i) => <option key={i.id} value={i.id}>photo {i.n}</option>)}
              </select>
            </label>
          )}
          {other && <button className="btn-ghost text-sm" disabled={busy} onClick={() => { setTab('talk'); void ask({ turnId: crypto.randomUUID(), message: 'What has changed between these photos?', compareWith: [image, other].sort((a, b) => a.n - b.n).map((i) => i.id) }); }}>Ask what changed</button>}
          <span className="ml-auto"><MoreMenu label={`More for photo ${image.n}`} disabled={busy} items={[{ label: 'Delete photo', icon: Trash2, danger: true, onClick: () => { if (confirm(`Delete photo ${image.n}, its marks and what ARO read in it?`)) void change('photo_delete', { id: image.id }); } }]} /></span>
        </div>
      )}
    </div>
  );
  const memory = v ? <VisualMemory visual={v} busy={busy} onPhoto={(p) => { setPhoto(p); setMark(null); setTab('photos'); }}
    onDelete={(r) => void change('record_delete', { id: r.id })} onCorrect={(r, c) => void change('record_correct', { visual_id: v.id, id: r.id, ...(c.text ? { text: c.text } : {}), ...(c.value !== undefined ? { body: { value: c.value } } : {}) })} />
    : <p className="text-sm text-text-muted">What you measure, see and decide is kept here.</p>;

  return (
    <div className="flex h-[calc(100dvh-57px)] flex-col lg:h-dvh" data-testid="visual-workspace">
      {dialog}
      {talking && <LiveScreen projectId={v?.id ?? null} onClose={(p) => { setTalking(false); if (p) afterTalk(p); }} />}
      <header className="relative flex items-center gap-3 border-b border-border px-4 py-3">
        <button className="p-1" aria-label="All visual projects" onClick={onLeave}><ArrowLeft size={20} aria-hidden /></button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate font-semibold">{v?.name ?? 'New visual project'}</h1>
          {v && <p className="truncate text-xs text-text-muted">{v.status === 'solved' ? 'Solved' : v.status === 'archived' ? 'Archived' : v.equipment || 'In progress'}</p>}
        </div>
        {v && <button className="rounded-lg p-2 hover:bg-raised" aria-label="Project menu" aria-expanded={menu} onClick={() => setMenu(!menu)}><MoreVertical size={18} aria-hidden /></button>}
        {menu && v && (
          <div role="menu" className="absolute right-3 top-14 z-20 w-64 rounded-card border border-border bg-surface p-2 text-sm shadow-card">
            {([
              ['Report as PDF', () => void report('pdf')], ['Report as Word', () => void report('docx')], ['Report as text you can edit', () => void report('md')],
              ['Rename', () => { setMenu(false); const n = prompt('Name of this project', v.name)?.trim(); if (n) void change('update', { id: v.id, name: n }); }],
              [v.status === 'solved' ? 'Open again' : 'Mark as solved', () => { setMenu(false); void change('update', { id: v.id, status: v.status === 'solved' ? 'active' : 'solved' }); }],
              [v.status === 'archived' ? 'Take out of the archive' : 'Archive', () => { setMenu(false); void change('update', { id: v.id, status: v.status === 'archived' ? 'active' : 'archived' }); }],
              ['Download everything (JSON)', () => void download()],
            ] as [string, () => void][]).map(([label, run]) => <button key={label} role="menuitem" className="block w-full rounded-lg px-3 py-2 text-left hover:bg-raised" disabled={busy} onClick={run}>{label}</button>)}
            <button role="menuitem" className="block w-full rounded-lg px-3 py-2 text-left text-error hover:bg-raised" onClick={() => void remove()}>Delete project</button>
          </div>
        )}
      </header>
      <nav className="flex gap-1 border-b border-border px-3 lg:hidden" role="tablist" aria-label="Views">
        {([['talk', 'Talk'], ['photos', `Photos${v?.images.length ? ` (${v.images.length})` : ''}`], ['memory', 'Memory']] as [Tab, string][]).map(([t, l]) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`border-b-2 px-3 py-2.5 text-sm ${tab === t ? 'border-accent font-semibold' : 'border-transparent text-text-secondary'}`}>{l}</button>
        ))}
      </nav>
      <div className="flex min-h-0 flex-1">
        <div className={`min-w-0 flex-1 flex-col lg:flex lg:max-w-[46%] lg:border-r lg:border-border ${tab === 'talk' ? 'flex' : 'hidden'}`}>
          {live && <div className="shrink-0 p-3 pb-0"><LiveCamera busy={busy} reply={busy ? say : v?.turns.at(-1)?.role === 'aro' ? v.turns.at(-1)!.text : ''} onAsk={(p, t) => void ask({ turnId: crypto.randomUUID(), message: t, images: [p], taken: 'live' })} onClose={() => setLive(false)} /></div>}
          {talk}
        </div>
        <div className={`min-w-0 flex-1 overflow-y-auto p-4 lg:block ${tab === 'talk' ? 'hidden' : 'block'}`}>
          <div className={`lg:block ${tab === 'photos' ? 'block' : 'hidden'}`}><h2 className="mb-3 hidden font-semibold lg:block">Photos</h2>{photos}</div>
          <div className={`lg:mt-8 lg:block ${tab === 'memory' ? 'block' : 'hidden'}`}><h2 className="mb-3 hidden font-semibold lg:block">What ARO remembers</h2>{memory}</div>
        </div>
      </div>
    </div>
  );
}
