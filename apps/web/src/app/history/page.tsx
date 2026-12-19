'use client';

import { collection, deleteDoc, doc, getDocs, limit, onSnapshot, orderBy, query, updateDoc, where, writeBatch } from 'firebase/firestore';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { AssetDialog } from '@/components/AssetDialog';
import { type Chat, HistoryView, type Tab, type Task } from '@/components/HistoryView';
import { Shell } from '@/components/Shell';
import { callFn, type Job } from '@/lib/api';
import { RequireAuth, useAuth } from '@/lib/auth';
import { firebase } from '@/lib/firebase';

// History in the glass design (same as the app): search, Chats / Code / Jobs, items grouped by day with a count, and
// a ••• menu on chats to rename, archive, pin to the top or delete.
export default function HistoryPage() {
  const { user } = useAuth();
  const router = useRouter();
  const [tab, setTab] = useState<Tab>('chats');
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [tasks, setTasks] = useState<Task[] | null>(null);
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!user) return;
    const cq = query(collection(firebase().db, 'conversations'), where('ownerId', '==', user.uid), orderBy('updatedAt', 'desc'), limit(300));
    return onSnapshot(cq, (s) => setChats(s.docs.map((d) => {
      const x = d.data();
      return { id: d.id, title: x.title || 'New conversation', updatedAt: x.updatedAt ?? 0, pinned: x.pinned === true, archived: x.archived === true };
    })), () => setChats([]));
  }, [user]);
  useEffect(() => {
    if (!user || tab !== 'code') return;
    const tq = query(collection(firebase().db, 'agentSessions'), where('ownerId', '==', user.uid), limit(200));
    return onSnapshot(tq, (s) => setTasks(s.docs.map((d) => {
      const x = d.data();
      return { id: d.id, title: x.title || 'Task', repo: x.kind === 'workspace' ? '' : x.repoFullName || '', status: x.status || 'idle', updatedAt: x.updatedAt ?? 0 };
    }).sort((a, b) => b.updatedAt - a.updatedAt)), () => setTasks([]));
  }, [user, tab]);
  const loadJobs = useCallback(() => callFn<{ jobs: Job[] }>('aro-jobs', 'job_list', { limit: 100 }).then((r) => setJobs(r.jobs)).catch(() => setJobs([])), []);
  useEffect(() => { if (tab === 'jobs') loadJobs(); }, [tab, loadJobs]);

  const save = (id: string, change: Partial<Pick<Chat, 'title' | 'pinned' | 'archived'>>) =>
    updateDoc(doc(firebase().db, 'conversations', id), change).catch(() => setError("Couldn't save that change. Check your connection and try again."));
  const remove = async (c: Chat) => {
    try {
      // Messages first: the security rules check the parent conversation, so once it is gone they can't be deleted.
      const ref = doc(firebase().db, 'conversations', c.id);
      for (;;) {
        const items = await getDocs(query(collection(ref, 'items'), limit(400)));
        if (items.empty) break;
        const batch = writeBatch(firebase().db);
        items.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
      await deleteDoc(ref);
    } catch {
      setError("Couldn't delete that chat. Check your connection and try again.");
    }
  };


  return (
    <RequireAuth>
      <Shell>
        <HistoryView tab={tab} onTab={setTab} chats={chats} tasks={tasks} jobs={jobs} error={error}
          onNewChat={() => router.push('/chat/')} onSave={save} onDelete={remove} onOpenAsset={setOpen}
          onCancelJob={(j) => callFn('aro-jobs', 'job_cancel', { id: j.id }).then(loadJobs)} />
        {open && <AssetDialog assetId={open} onClose={() => setOpen(null)} />}
      </Shell>
    </RequireAuth>
  );
}
