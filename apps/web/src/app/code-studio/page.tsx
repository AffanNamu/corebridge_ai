'use client';

import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import { useEffect, useState } from 'react';
import { Shell } from '@/components/Shell';
import { RequireAuth, useAuth } from '@/lib/auth';
import { firebase } from '@/lib/firebase';
import { StudioGlyph } from '@/components/Icons';
import { ComputersCard } from '@/components/ComputersCard';

interface Task { id: string; title: string; repo: string; status: string; pr: string | null; commits: number; updatedAt: number; workspace: boolean }

const STATUS: Record<string, string> = { paused: 'Paused', awaiting_confirmation: 'Waiting for your approval', awaiting_input: 'Waiting for your answer', error: 'Stopped with an error' };

export default function CodeStudioPage() {
  const { user } = useAuth();
  const [tasks, setTasks] = useState<Task[] | null>(null);
  useEffect(() => {
    if (!user) return;
    // Equality filter only (no composite index needed); newest first, sorted here.
    const q = query(collection(firebase().db, 'agentSessions'), where('ownerId', '==', user.uid), limit(200));
    return onSnapshot(q, (s) => setTasks(s.docs.map((d) => {
      const x = d.data();
      return { id: d.id, title: x.title || 'Task', repo: x.repoFullName || '', status: x.status || 'idle', pr: x.pullRequestUrl ?? null, commits: x.commitCount ?? 0, updatedAt: x.updatedAt ?? 0, workspace: x.kind === 'workspace' };
    }).sort((a, b) => b.updatedAt - a.updatedAt)), () => setTasks([]));
  }, [user]);
  return (
    <RequireAuth>
      <Shell>
        <div className="mx-auto max-w-3xl p-6">
          <h1 className="flex items-center gap-3 text-3xl font-bold"><StudioGlyph id="code" size={30} />Code Studio</h1>
          <p className="mt-1 text-text-secondary">ARO Code works inside your GitHub repositories (it plans, edits, runs tests and opens pull requests), and creates with your tools, like Blender.</p>
          <ComputersCard />
          <div className="card mt-4 p-4 text-sm text-text-secondary">ℹ️ Starting a task works in the ARO AI app for now (Code Studio). Your tasks and what they changed are shown here.</div>
          <h2 className="mb-3 mt-6 text-xl font-semibold">Your tasks</h2>
          {!tasks && <p className="text-text-muted">Loading…</p>}
          {tasks?.length === 0 && <p className="text-text-muted">No tasks yet.</p>}
          <div className="space-y-3">
            {tasks?.map((t) => (
              <div key={t.id} className="card p-4">
                <div className="font-semibold">{t.title}</div>
                <div className="text-sm text-text-muted">
                  {t.workspace ? 'Workspace (create with tools)' : `${t.repo} · ${t.commits} commit${t.commits === 1 ? '' : 's'}`} · {STATUS[t.status] ?? 'Done'} · {t.updatedAt ? new Date(t.updatedAt).toLocaleDateString() : ''}
                </div>
                {t.pr && <a href={t.pr} target="_blank" rel="noreferrer" className="mt-1 inline-block text-sm text-accent-text underline">Pull request</a>}
              </div>
            ))}
          </div>
        </div>
      </Shell>
    </RequireAuth>
  );
}
