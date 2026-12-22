'use client';

import { Camera, ImagePlus, Video } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { StudioGlyph } from '@/components/Icons';
import { Shell } from '@/components/Shell';
import { type StartWith, VisualWorkspace } from '@/components/visual/VisualWorkspace';
import { RequireAuth } from '@/lib/auth';
import { takeStudioPrefill } from '@/lib/studio_hint';
import { PHOTO_CARE, visual, type VisualCard } from '@/lib/visual';

const isId = (v: string | null): v is string => !!v && /^[0-9a-f-]{36}$/i.test(v);
const when = (iso: string) => {
  const days = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : days < 30 ? `${days} days ago` : new Date(iso).toLocaleDateString();
};

export default function VisionPage() {
  /** null: the start page. */
  const [session, setSession] = useState<{ id: string | null; start: StartWith; key: number } | null>(null);
  const [prefill, setPrefill] = useState('');
  const [projects, setProjects] = useState<VisualCard[] | null>(null);
  const [archived, setArchived] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const read = () => { const id = new URLSearchParams(location.search).get('id'); setSession((s) => (isId(id) ? (s?.id === id ? s : { id, start: null, key: Date.now() }) : null)); };
    read();
    const t = takeStudioPrefill();
    if (t) setPrefill(t);
    addEventListener('popstate', read);
    return () => removeEventListener('popstate', read);
  }, []);
  const load = useCallback((all: boolean) => visual<{ projects: VisualCard[] }>('list', { archived: all }).then((r) => { setProjects(r.projects); setError(''); }).catch((e) => setError(/\(404\)|not found/i.test((e as Error).message) ? 'ARO Vision is not switched on yet. Try again later.' : (e as Error).message)), []);
  useEffect(() => { if (!session) void load(archived); }, [session, archived, load]);

  const open = (id: string | null, start: StartWith = null) => { setSession({ id, start, key: Date.now() }); if (id) history.pushState(null, '', `?id=${id}`); };
  const leave = () => { setSession(null); setPrefill(''); history.pushState(null, '', location.pathname); };

  return (
    <RequireAuth>
      <Shell>
        {session ? (
          <VisualWorkspace key={session.key} id={session.id} start={session.start} prefill={prefill} onLeave={leave}
            onId={(id) => { setSession((s) => s && { ...s, id }); history.replaceState(null, '', `?id=${id}`); }} />
        ) : (
          <div className="mx-auto max-w-3xl p-6">
            <h1 className="flex items-center gap-3 text-3xl font-bold"><StudioGlyph id="vision" size={30} />ARO Vision</h1>
            <p className="mt-1 text-text-secondary">Show ARO a circuit, a machine or an instrument. It points at the parts on your photo, helps you test one step at a time, and remembers the work.</p>
            <div className="mt-5 grid gap-3 sm:grid-cols-3">
              {([['camera', 'Take a photo', Camera], ['live', 'Live camera', Video], ['upload', 'Upload photos', ImagePlus]] as const).map(([start, label, Icon]) => (
                <button key={start} className="flex items-center gap-3 rounded-card border border-border bg-surface p-4 text-left font-semibold hover:border-accent" onClick={() => open(null, start)}><Icon size={22} aria-hidden className="text-accent-text" />{label}</button>
              ))}
            </div>
            <p className="mt-3 text-xs text-text-muted">{PHOTO_CARE}</p>
            <div className="mb-3 mt-8 flex items-center gap-3"><h2 className="flex-1 text-xl font-semibold">{archived ? 'All projects' : 'Continue'}</h2><button className="text-sm underline" onClick={() => setArchived(!archived)}>{archived ? 'Hide archived' : 'Show archived'}</button></div>
            {error ? <p className="text-text-secondary">{error} <button className="underline" onClick={() => void load(archived)}>Try again</button></p>
              : projects === null ? <p className="text-text-muted">Loading…</p>
                : projects.length === 0 ? <p className="text-text-muted">No visual projects yet. Start with a photo above.</p>
                  : <ul className="space-y-3">{projects.map((p) => (
                    <li key={p.id}><button className="w-full rounded-card border border-border bg-surface p-4 text-left hover:border-accent" onClick={() => open(p.id)}>
                      <span className="flex items-baseline gap-3"><b className="min-w-0 flex-1 truncate">{p.name}</b><span className="shrink-0 text-xs text-text-muted">{p.status === 'active' ? '' : p.status === 'solved' ? 'Solved · ' : 'Archived · '}{when(p.last_activity)}</span></span>
                      {p.problem && <span className="mt-1 block truncate text-sm text-text-secondary">{p.problem}</span>}
                      {p.status === 'active' && p.state.next && <span className="mt-1 line-clamp-2 block text-sm"><span className="font-semibold text-accent-text">Next: </span>{p.state.next}</span>}
                      <span className="mt-1 block text-xs text-text-muted">{p.photos} {p.photos === 1 ? 'photo' : 'photos'} · {p.measurements} {p.measurements === 1 ? 'reading' : 'readings'}</span>
                    </button></li>
                  ))}</ul>}
          </div>
        )}
      </Shell>
    </RequireAuth>
  );
}
