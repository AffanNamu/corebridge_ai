'use client';

import { confirm, prompt } from '@/lib/pidgin';
import { Archive, Camera, ImagePlus, Pencil, Trash2, Video } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { StudioGlyph } from '@/components/Icons';
import { MoreMenu } from '@/components/HistoryView';
import { Shell } from '@/components/Shell';
import { LiveScreen } from '@/components/visual/LiveScreen';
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
  const [talking, setTalking] = useState(false);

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
  const change = (action: string, payload: Record<string, unknown>) => void visual(action, payload).then(() => load(archived), (e) => setError((e as Error).message));
  const leave = () => { setSession(null); setPrefill(''); history.pushState(null, '', location.pathname); };

  return (
    <RequireAuth>
      <Shell>
        {session ? (
          <VisualWorkspace key={session.key} id={session.id} start={session.start} prefill={prefill} onLeave={leave}
            onId={(id) => { setSession((s) => s && { ...s, id }); history.replaceState(null, '', `?id=${id}`); }} />
        ) : (
          <div className="mx-auto max-w-3xl p-6">
            {talking && <LiveScreen video onClose={(id) => { setTalking(false); if (id) open(id); }} />}
            <h1 className="flex items-center gap-3 text-3xl font-bold"><StudioGlyph id="vision" size={30} />ARO Vision</h1>
            <p className="mt-1 text-text-secondary">Show ARO a circuit, a machine or an instrument. It points at the parts on your photo, helps you test one step at a time, and remembers the work.</p>
            <button className="btn-primary mt-5 flex w-full items-center justify-center gap-3 py-4 text-base" onClick={() => setTalking(true)}><Video size={22} aria-hidden />Start live camera</button>
            <p className="mt-2 text-center text-sm text-text-muted">Like a video call: ARO looks, tells you what it sees, and you talk.</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {([['camera', 'Take a photo', Camera], ['upload', 'Upload photos', ImagePlus]] as const).map(([start, label, Icon]) => (
                <button key={start} className="flex items-center gap-3 rounded-card border border-border bg-surface p-4 text-left font-semibold hover:border-accent" onClick={() => open(null, start)}><Icon size={22} aria-hidden className="text-accent-text" />{label}</button>
              ))}
            </div>
            <p className="mt-3 text-xs text-text-muted">{PHOTO_CARE}</p>
            <div className="mb-3 mt-8 flex items-center gap-3"><h2 className="flex-1 text-xl font-semibold">{archived ? 'All projects' : 'Continue'}</h2><button className="text-sm underline" onClick={() => setArchived(!archived)}>{archived ? 'Hide archived' : 'Show archived'}</button></div>
            {error ? <p className="text-text-secondary">{error} <button className="underline" onClick={() => void load(archived)}>Try again</button></p>
              : projects === null ? <p className="text-text-muted">Loading…</p>
                : projects.length === 0 ? <p className="text-text-muted">No visual projects yet. Start with a photo above.</p>
                  : <ul className="space-y-3">{projects.map((p) => (
                    <li key={p.id} className="flex items-start gap-2 rounded-card border border-border bg-surface pr-3 hover:border-accent"><button className="min-w-0 flex-1 p-4 text-left" onClick={() => open(p.id)}>
                      <span className="flex items-baseline gap-3"><b className="min-w-0 flex-1 truncate">{p.name}</b><span className="shrink-0 text-xs text-text-muted">{p.status === 'active' ? '' : p.status === 'solved' ? 'Solved · ' : 'Archived · '}{when(p.last_activity)}</span></span>
                      {p.problem && <span className="mt-1 block truncate text-sm text-text-secondary">{p.problem}</span>}
                      {p.status === 'active' && p.state.next && <span className="mt-1 line-clamp-2 block text-sm"><span className="font-semibold text-accent-text">Next: </span>{p.state.next}</span>}
                      <span className="mt-1 block text-xs text-text-muted">{p.photos} {p.photos === 1 ? 'photo' : 'photos'} · {p.measurements} {p.measurements === 1 ? 'reading' : 'readings'}</span>
                    </button><span className="pt-3"><MoreMenu label={`More for ${p.name}`} items={[
                      { label: 'Rename', icon: Pencil, onClick: () => { const n = prompt('Name of this project', p.name)?.trim(); if (n) change('update', { id: p.id, name: n }); } },
                      { label: p.status === 'archived' ? 'Unarchive' : 'Archive', icon: Archive, onClick: () => change('update', { id: p.id, status: p.status === 'archived' ? 'active' : 'archived' }) },
                      { label: 'Delete', icon: Trash2, danger: true, onClick: () => { if (confirm(`Delete "${p.name}" with all its photos, readings and steps? This can’t be undone.`)) change('delete', { id: p.id, photos: true }); } },
                    ]} /></span></li>
                  ))}</ul>}
          </div>
        )}
      </Shell>
    </RequireAuth>
  );
}
