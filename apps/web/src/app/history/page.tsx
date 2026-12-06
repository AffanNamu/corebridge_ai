'use client';

import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { AssetDialog } from '@/components/AssetDialog';
import { Shell } from '@/components/Shell';
import { ACTIVE, callFn, type Job } from '@/lib/api';
import { RequireAuth, useAuth } from '@/lib/auth';
import { firebase } from '@/lib/firebase';
import { MessageSquare } from 'lucide-react';
import { JobStateGlyph } from '@/components/Icons';

export default function HistoryPage() {
  const { user } = useAuth();
  const [tab, setTab] = useState<'chats' | 'jobs'>('chats');
  const [chats, setChats] = useState<{ id: string; title: string; updatedAt: number }[]>([]);
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    if (!user) return;
    const q = query(collection(firebase().db, 'conversations'), where('ownerId', '==', user.uid), orderBy('updatedAt', 'desc'), limit(200));
    return onSnapshot(q, (s) => setChats(s.docs.map((d) => ({ id: d.id, title: d.data().title || 'New conversation', updatedAt: d.data().updatedAt }))));
  }, [user]);
  const loadJobs = useCallback(() => callFn<{ jobs: Job[] }>('aro-jobs', 'job_list', { limit: 100 }).then((r) => setJobs(r.jobs)).catch(() => setJobs([])), []);
  useEffect(() => { if (tab === 'jobs') loadJobs(); }, [tab, loadJobs]);
  return (
    <RequireAuth>
      <Shell>
        <div className="mx-auto max-w-3xl p-6">
          <h1 className="text-4xl font-bold">History</h1>
          <div className="mt-4 inline-flex rounded-full border border-border p-1">
            {(['chats', 'jobs'] as const).map((t) => <button key={t} onClick={() => setTab(t)} className={`rounded-full px-4 py-1.5 text-sm ${tab === t ? 'bg-button text-on-accent' : 'text-text-secondary'}`}>{t === 'chats' ? 'Chats' : 'Jobs'}</button>)}
          </div>
          <div className="mt-4 space-y-2">
            {tab === 'chats' && (chats.length === 0 ? <p className="text-text-muted">No conversations yet.</p> : chats.map((c) => (
              <Link key={c.id} href={`/chat/?c=${c.id}`} className="card flex items-center gap-3 p-4 hover:border-accent/60">
                <MessageSquare size={18} className="text-accent-text" aria-hidden /><span className="flex-1 truncate">{c.title}</span><span className="text-xs text-text-muted">{new Date(c.updatedAt).toLocaleDateString()}</span>
              </Link>
            )))}
            {tab === 'jobs' && (!jobs ? <p className="text-text-muted">Loading…</p> : jobs.length === 0 ? <p className="text-text-muted">No background jobs yet. Ask ARO for a research report, or to make a song or a video, and approve the plan.</p> : jobs.map((j) => (
              <div key={j.id} className="card flex items-center gap-3 p-4">
                <JobStateGlyph state={j.state} />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-semibold">{j.title}</div>
                  <div className={`text-xs ${j.state === 'failed' ? 'text-error' : 'text-text-muted'}`}>{j.state === 'failed' ? j.error_message : ACTIVE.has(j.state) ? j.stage : j.state} · {new Date(j.created_at).toLocaleDateString()}</div>
                </div>
                {j.asset_id && <button className="text-sm text-accent-text" onClick={() => setOpen(j.asset_id)}>Open result</button>}
                {ACTIVE.has(j.state) && <button className="text-sm text-text-secondary" onClick={() => callFn('aro-jobs', 'job_cancel', { id: j.id }).then(loadJobs)}>Cancel</button>}
              </div>
            )))}
          </div>
        </div>
        {open && <AssetDialog assetId={open} onClose={() => setOpen(null)} />}
      </Shell>
    </RequireAuth>
  );
}
