'use client';

import { Clapperboard, Loader2, Palette, Pencil } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { type Asset, callFn, type Plan } from '@/lib/api';
import { useTermsGate } from './TermsDialog';
import { PlanCard } from './PlanCard';

export interface FilmStep { title: string; say: string; basis: 'concept' | 'design' | 'verified' }
interface Page { html: string; title: string; steps: FilmStep[] }

/** An item that plays: a step-by-step explanation, or a tested design with its film (docs/DESIGN_VISUALIZATION.md). */
export const hasFilm = (a: Pick<Asset, 'meta'>): boolean => !!(a.meta?.film || a.meta?.has_film);
/** Made in the last two minutes: it starts by itself. Older ones wait, so a long chat stays quiet. */
const fresh = (a: Pick<Asset, 'updated_at'>) => Date.now() - Date.parse(a.updated_at) < 120_000;

/** Ready-made looks: what the button says, and what it asks for (supabase/functions/_shared/explain/look.ts). */
const LOOKS: [string, string][] = [['Real board', 'make it look like a real board'], ['White paper', 'white paper style'], ['Blueprint', 'blueprint style'], ['Neon', 'neon style'], ['Space', 'space background'], ['Original', 'original look']];

const SHAPES: [string, string][] = [['16:9', 'Wide'], ['9:16', 'Vertical'], ['1:1', 'Square']];

/** The player: a page without any access to this one, drawn from the explanation's own data. */
function Player({ page, frame, onScene }: { page: Page; frame: React.RefObject<HTMLIFrameElement>; onScene?: (i: number) => void }) {
  useEffect(() => {
    const hear = (e: MessageEvent) => {
      const own = frame.current?.contentWindow;
      if (e.data?.aro !== 'film' || !own) return;
      // Only one film plays at a time.
      if (e.source !== own) { if (e.data.playing === true) own.postMessage({ aro: 'film-do', pause: true }, '*'); return; }
      if (Number.isInteger(e.data.scene)) onScene?.(e.data.scene);
    };
    window.addEventListener('message', hear);
    return () => window.removeEventListener('message', hear);
  }, [frame, onScene]);
  return <iframe ref={frame} title={page.title} srcDoc={page.html} sandbox="allow-scripts" className="block h-[28rem] w-full border-0 sm:h-[34rem]" />;
}

function useFilm(asset: Pick<Asset, 'id' | 'current_version' | 'updated_at'>) {
  const [page, setPage] = useState<Page | null>(null);
  const [error, setError] = useState<string | null>(null);
  const play = fresh(asset);
  useEffect(() => {
    let live = true;
    const theme = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
    callFn<Page>('aro-assets', 'film_page', { id: asset.id, theme, play }).then((p) => { if (live) { setPage(p); setError(null); } }, (e) => { if (live) setError(e instanceof Error ? e.message : String(e)); });
    return () => { live = false; };
    // A new version is a new film; whether it is fresh is decided once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset.id, asset.current_version]);
  return { page, error };
}

/** The explanation in the chat: only the player. Steps, changes and the video are in the opened item. */
export function FilmInChat({ asset }: { asset: Asset }) {
  const { page, error } = useFilm(asset);
  const frame = useRef<HTMLIFrameElement>(null);
  if (error) return <p className="p-3 text-sm text-text-muted">Couldn&apos;t play it: {error}</p>;
  return page ? <Player page={page} frame={frame} /> : <div className="h-[28rem] animate-pulse bg-raised sm:h-[34rem]" />;
}

/** The opened explanation: player, steps to jump to, one step changed, and a video of it. */
export function ExplainFilm({ asset, onChanged }: { asset: Asset; onChanged?: () => void }) {
  const { page, error } = useFilm(asset);
  const { gate, dialog } = useTermsGate();
  const frame = useRef<HTMLIFrameElement>(null);
  const [scene, setScene] = useState(0);
  const [editing, setEditing] = useState<number | null>(null);
  const [change, setChange] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [wish, setWish] = useState('');
  const [plan, setPlan] = useState<{ id: string; for: 'step' | 'copy' | 'video'; done?: boolean } | null>(null);
  const [canFilm, setCanFilm] = useState(false);
  useEffect(() => { callFn<{ engines: { id: string }[] }>('aro-jobs', 'engines').then((r) => setCanFilm(r.engines.some((e) => e.id === 'explain.video'))).catch(() => {}); }, []);

  const submit = async (what: 'step' | 'copy' | 'video', engine: string, title: string, input: Record<string, unknown>) => {
    setBusy(true);
    setNote(null);
    try {
      const r = await gate(() => callFn<{ plan: Plan }>('aro-jobs', 'job_submit', { engine, title, input, project_id: asset.project_id ?? undefined }));
      setPlan({ id: r.plan.id, for: what });
      setEditing(null);
      setChange('');
      if (what !== 'video') setWish('');
    } catch (e) {
      setNote(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const done = useCallback((p: Plan) => {
    const ok = p.jobs.every((j) => j.state === 'completed');
    // The changed film is its own result; a video, or what went wrong, stays in sight.
    setPlan((now) => (now?.for === 'step' && ok ? null : now && { ...now, done: true }));
    if (ok) onChanged?.();
  }, [onChanged]);
  const working = busy || (!!plan && !plan.done);

  if (error) return <p className="mt-4 text-sm text-text-muted">Couldn&apos;t play it: {error}</p>;
  if (!page) return <div className="mt-4 h-[28rem] animate-pulse rounded-xl bg-raised sm:h-[34rem]" />;
  const own = page.steps.every((s) => s.basis === 'concept');
  // A tested design keeps its own film and report: the changed film is a new item.
  const mine = own || !!asset.meta?.film_made;
  const changeAll = (words: string) => submit(mine ? 'step' : 'copy', 'explain.film', 'Change the film', { ...(mine ? { target_asset_id: asset.id } : { from_assets: [asset.id] }), change: words });
  return (
    <section className="mt-4" aria-label="Step by step">
      {dialog}
      <div className="overflow-hidden rounded-xl border border-border"><Player page={page} frame={frame} onScene={setScene} /></div>
      <ol className="mt-3 divide-y divide-border/60">
        {page.steps.map((s, i) => (
          <li key={i}>
            <div className="flex items-start gap-1">
              <button type="button" aria-current={scene === i ? 'step' : undefined} onClick={() => frame.current?.contentWindow?.postMessage({ aro: 'film-do', scene: i }, '*')} className="flex min-h-[44px] min-w-0 flex-1 items-start gap-3 rounded-xl px-2 py-2.5 text-start hover:bg-raised">
                <span className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums ${scene === i ? 'bg-button text-on-accent' : 'bg-raised text-text-secondary'}`}>{i + 1}</span>
                <span className="min-w-0 text-sm"><span className="block font-semibold leading-6">{s.title}</span><span className="block text-text-secondary">{s.say}</span></span>
              </button>
              {own && (
                <button type="button" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-text-secondary hover:bg-raised" title="Change this step" aria-label={`Change step ${i + 1}`} aria-expanded={editing === i} disabled={working} onClick={() => { setEditing(editing === i ? null : i); setChange(''); }}>
                  <Pencil size={16} aria-hidden />
                </button>
              )}
            </div>
            {editing === i && (
              <form className="flex flex-wrap items-center gap-2 px-2 pb-3" onSubmit={(e) => { e.preventDefault(); if (change.trim().length >= 3) void submit('step', 'explain.film', `Change step ${i + 1}`, { target_asset_id: asset.id, scene: i, change: change.trim() }); }}>
                {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
                <input autoFocus className="input min-w-0 flex-1 basis-56 rounded-xl py-2 text-sm" maxLength={1000} aria-label="What should be different?" placeholder="What should be different?" value={change} onChange={(e) => setChange(e.target.value)} />
                <button className="btn-primary" disabled={busy || change.trim().length < 3}>{busy && <Loader2 size={16} aria-hidden className="motion-safe:animate-spin" />}Change</button>
              </form>
            )}
          </li>
        ))}
      </ol>
      <form className="mt-3 border-t border-border pt-3" onSubmit={(e) => { e.preventDefault(); if (wish.trim().length >= 3) void changeAll(wish.trim()); }}>
        <span className="flex items-center gap-2 text-sm font-medium"><Palette size={16} aria-hidden />Change the film</span>
        <div className="mt-2 flex flex-wrap gap-2">
          {LOOKS.map(([name, words]) => <button key={name} type="button" className="chip min-h-[36px]" disabled={working} onClick={() => changeAll(words)}>{name}</button>)}
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <input className="input min-w-0 flex-1 basis-56 rounded-xl py-2 text-sm" maxLength={1000} aria-label="Say what you want" placeholder={own ? 'Blue board, white background, slower, add a fuse…' : 'Blue board, white background, black chips, slower…'} value={wish} onChange={(e) => setWish(e.target.value)} />
          <button className="btn-primary" disabled={working || wish.trim().length < 3}>{busy && <Loader2 size={16} aria-hidden className="motion-safe:animate-spin" />}Change</button>
        </div>
      </form>
      {canFilm && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
          <span className="flex w-full items-center gap-2 text-sm font-medium sm:w-auto"><Clapperboard size={16} aria-hidden />Make a video</span>
          {SHAPES.map(([aspect, name]) => (
            <button key={aspect} type="button" className="btn-ghost" disabled={working} onClick={() => submit('video', 'explain.video', 'Make the video', { from_assets: [asset.id], aspect })}>{name}</button>
          ))}
        </div>
      )}
      {note && <p role="alert" className="mt-2 text-sm text-error">{note}</p>}
      {plan && <PlanCard key={plan.id} planId={plan.id} onSettled={done} />}
    </section>
  );
}
