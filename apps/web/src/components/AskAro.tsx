'use client';

import { addDoc, collection, doc, updateDoc } from 'firebase/firestore';
import { ArrowRight, MessagesSquare, SendHorizontal, Square, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { streamChat, warmAro } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { firebase } from '@/lib/firebase';
import { setStudioPrefill, type StudioHint, studioInfo } from '@/lib/studio_hint';
import { Markdown } from './Markdown';

/** The Studio pages with "Ask ARO", by address, as the server knows them (supabase/functions/_shared/handover.ts). */
const PLACES: [string, string][] = [
  ['/image-studio', 'image'], ['/electronics-studio', 'electronics'], ['/music-studio', 'music'], ['/research-studio', 'research'],
  ['/3d-studio', '3d'], ['/video-studio', 'video'], ['/vision', 'vision'], ['/practice', 'practice'],
];
export const askPlace = (path: string): string | null => PLACES.find(([p]) => path.startsWith(p))?.[1] ?? null;

interface Line { role: 'user' | 'assistant'; content: string; error?: boolean }

/**
 * Any question, on any subject, without leaving the Studio (docs/SHARED_INTELLIGENCE.md). The page behind keeps its work.
 * The conversation is saved like every other chat, so it can be continued in Chat.
 */
export function AskAro({ place, onClose }: { place: string; onClose: () => void }) {
  const { user } = useAuth();
  const router = useRouter();
  const [lines, setLines] = useState<Line[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [studio, setStudio] = useState<StudioHint | null>(null);
  const [cid, setCid] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => { warmAro(); return () => abort.current?.abort(); }, []);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [lines, status]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);

  const send = async () => {
    const text = draft.trim();
    if (!text || busy || !user) return;
    const past = lines.filter((l) => !l.error).slice(-30);
    setDraft('');
    setBusy(true);
    setStudio(null);
    setLines((l) => [...l, { role: 'user', content: text }, { role: 'assistant', content: '' }]);
    const ctl = new AbortController();
    abort.current = ctl;
    const show = (content: string, error = false) => setLines((l) => [...l.slice(0, -1), { role: 'assistant', content, ...(error ? { error } : {}) }]);
    let answer = '';
    let served: { model?: string; servedBy?: string } = {};
    try {
      const db = firebase().db;
      let id = cid;
      const now = Date.now();
      if (!id) {
        id = (await addDoc(collection(db, 'conversations'), { ownerId: user.uid, projectId: null, title: text.replace(/\s+/g, ' ').slice(0, 60), pinnedMessageIds: [], createdAt: now, updatedAt: now })).id;
        setCid(id);
      }
      await addDoc(collection(db, 'conversations', id, 'items'), { role: 'user', content: text, thinking: '', isStreaming: false, createdAt: now });
      try {
        for await (const ev of streamChat({ signal: ctl.signal, messages: [...past.map(({ role, content }) => ({ role, content })), { role: 'user', content: text }], conversationId: id, place })) {
          if (ev.type === 'delta') { answer += ev.text; show(answer); setStatus(null); }
          else if (ev.type === 'status') setStatus(ev.text);
          else if (ev.type === 'step') setStatus(ev.step.state === 'running' ? ev.step.title : null);
          else { served = { model: ev.model, servedBy: ev.servedBy }; if (ev.studio) setStudio(ev.studio); }
        }
      } catch (e) {
        // Stopped by the user: what was written so far is kept as the answer.
        if (!ctl.signal.aborted) throw e;
      }
      if (answer) {
        await addDoc(collection(db, 'conversations', id, 'items'), { role: 'assistant', content: answer, thinking: '', isStreaming: false, createdAt: Date.now(), provider: 'aro',
          ...(served.model ? { model: served.model } : {}), ...(served.servedBy ? { servedBy: served.servedBy } : {}) });
        await updateDoc(doc(db, 'conversations', id), { updatedAt: Date.now() });
      } else show('Stopped.', true);
    } catch (e) {
      show(e instanceof Error ? e.message : String(e), true);
    } finally {
      setBusy(false);
      setStatus(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-end bg-[rgb(var(--aro-scrim))] sm:items-stretch" role="dialog" aria-modal="true" aria-labelledby="ask-aro-title" onClick={onClose}>
      <section className="flex h-[88dvh] w-full flex-col rounded-t-[28px] border border-border bg-canvas-alt sm:h-full sm:max-w-md sm:rounded-none sm:border-y-0 sm:border-r-0" onClick={(e) => e.stopPropagation()}>
        <header className="flex items-center gap-2 border-b border-border/60 px-4 py-3">
          <h2 id="ask-aro-title" className="flex-1 text-lg font-bold">Ask ARO</h2>
          {cid && !busy && <button className="btn-ghost px-3 py-2 text-sm" onClick={() => router.push(`/chat/?c=${cid}`)}>Open in Chat</button>}
          <button className="rounded-lg p-2 text-text-muted hover:text-text-primary" aria-label="Close" onClick={onClose}><X size={20} aria-hidden /></button>
        </header>
        <div className="flex-1 space-y-4 overflow-y-auto p-4" aria-live="polite">
          {!lines.length && (
            <div className="flex h-full flex-col items-center justify-center text-center">
              <h3 className="text-xl font-bold">Ask anything</h3>
              <p className="mt-2 max-w-xs text-text-secondary">About this Studio or any other subject. Your work stays open behind this page.</p>
            </div>
          )}
          {lines.map((l, i) => l.role === 'user'
            ? <div key={i} dir="auto" translate="no" className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap rounded-2xl bg-raised px-4 py-2">{l.content}</div>
            : l.error
            ? <p key={i} role="alert" className="text-sm text-error">{l.content}</p>
            : <div key={i} dir="auto"><Markdown text={l.content} /></div>)}
          {busy && !lines.at(-1)?.content && <p className="text-sm text-text-muted">{status ?? 'ARO is thinking…'}</p>}
          {studio && !busy && (
            <button className="btn-primary inline-flex items-center gap-2 text-sm" onClick={() => { setStudioPrefill(studio.task); router.push(studioInfo(studio).href); onClose(); }}>
              <ArrowRight size={16} aria-hidden />{studio.label}
            </button>
          )}
          <div ref={end} />
        </div>
        <form className="p-3" onSubmit={(e) => { e.preventDefault(); void send(); }}>
          <div className="glass flex items-end gap-2 rounded-[28px] p-2">
            <textarea autoFocus dir="auto" rows={1} value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Message ARO AI…" aria-label="Your question"
              className="max-h-40 min-h-[44px] flex-1 resize-none rounded-[22px] bg-transparent px-3 py-2 outline-none"
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }} />
            {busy
              ? <button type="button" className="btn-ghost h-11 w-11 shrink-0 p-0" aria-label="Stop" onClick={() => abort.current?.abort()}><Square size={16} aria-hidden className="mx-auto" /></button>
              : <button className="btn-primary h-11 w-11 shrink-0 p-0" disabled={!draft.trim()} aria-label="Send"><SendHorizontal size={18} aria-hidden className="mx-auto" /></button>}
          </div>
        </form>
      </section>
    </div>
  );
}

export function AskAroButton({ onClick, wide = false }: { onClick: () => void; wide?: boolean }) {
  return (
    <button type="button" data-testid="ask-aro" onClick={onClick}
      className={wide ? 'btn-ghost mb-2 flex items-center gap-3 px-3 py-2 text-left text-sm' : 'btn-ghost inline-flex min-h-[40px] items-center gap-2 px-3 py-1.5 text-sm'}>
      <MessagesSquare size={wide ? 18 : 16} aria-hidden className="text-accent-text" />Ask ARO
    </button>
  );
}
