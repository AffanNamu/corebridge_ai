'use client';

import { collection, limit, onSnapshot, query, where } from 'firebase/firestore';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState } from 'react';
import { CodeChat } from '@/components/CodeChat';
import { ComputersCard } from '@/components/ComputersCard';
import { StudioGlyph } from '@/components/Icons';
import { Shell } from '@/components/Shell';
import { RequireAuth, useAuth } from '@/lib/auth';
import { type Repo, repoName } from '@/lib/code';
import { firebase } from '@/lib/firebase';
import { handOff } from '@/lib/open_repo';
import { FolderGit2, MessageSquare, Plus } from 'lucide-react';

interface Task { id: string; title: string; repo: string; status: string; updatedAt: number }

const STATUS: Record<string, string> = { paused: 'Paused', awaiting_confirmation: 'Waiting for your approval', awaiting_input: 'Waiting for your answer', error: 'Stopped with an error' };

/** ?chat=new&repo=owner/name&branch=main opens a new code chat (&open=1: opened from another chat, see lib/open_repo.ts);
 *  ?chat=<id> a saved one; nothing: the Code Studio home. */
function chatHref(repo: Repo | null): string {
  return repo ? `/code-studio/?chat=new&repo=${encodeURIComponent(repoName(repo))}&branch=${encodeURIComponent(repo.defaultBranch)}` : '/code-studio/?chat=new';
}

function CodeStudio() {
  const params = useSearchParams();
  const router = useRouter();
  const chat = params?.get('chat');
  // A new chat gets its id when it is first saved. It stays the same chat on screen then: a long job goes on by
  // itself and waiting messages stay (a new `key` would start it over from what was saved).
  const open = useRef({ url: '', key: 0, savedId: '' });
  if (chat) {
    const [owner, name] = (params?.get('repo') ?? '').split('/');
    const repo: Repo | null = owner && name ? { owner, name, defaultBranch: params?.get('branch') || 'main', private: false, canPush: true } : null;
    const url = `${chat}:${params?.get('repo') ?? ''}:${params?.get('open') ?? ''}`;
    if (url !== open.current.url) open.current = { url, key: open.current.key + (chat === open.current.savedId ? 0 : 1), savedId: '' };
    return (
      <div className="h-[calc(100vh-57px)] lg:h-screen">
        <CodeChat
          key={open.current.key}
          sessionId={chat === 'new' ? null : chat}
          repo={repo}
          onRepoChange={(r) => router.push(chatHref(r))}
          onSaved={(id) => { open.current.savedId = id; router.replace(`/code-studio/?chat=${id}`); }}
          opened={params?.get('open') === '1'}
          onOpenRepo={(req) => router.push(handOff(req))}
        />
      </div>
    );
  }
  return <Home />;
}

/** Code Studio: start a new workspace, or carry on with a recent code chat. */
function Home() {
  const { user } = useAuth();
  const [tasks, setTasks] = useState<Task[] | null>(null);
  useEffect(() => {
    if (!user) return;
    // Equality filter only (no composite index needed); newest first, sorted here.
    const q = query(collection(firebase().db, 'agentSessions'), where('ownerId', '==', user.uid), limit(200));
    return onSnapshot(q, (s) => setTasks(s.docs.map((d) => {
      const x = d.data();
      return { id: d.id, title: x.title || 'Task', repo: x.kind === 'workspace' ? '' : x.repoFullName || '', status: x.status || 'idle', updatedAt: x.updatedAt ?? 0 };
    }).sort((a, b) => b.updatedAt - a.updatedAt)), () => setTasks([]));
  }, [user]);
  return (
    <div className="mx-auto max-w-3xl p-6">
      <h1 className="flex items-center gap-3 text-3xl font-bold"><StudioGlyph id="code" size={30} />Code Studio</h1>
      <p className="mt-1 text-text-secondary">Tell ARO what to build or fix. Pick a GitHub repository at the top of the chat, or work without one.</p>
      <Link href={chatHref(null)} className="btn-primary mt-5 inline-flex items-center gap-2"><Plus size={18} aria-hidden />New workspace</Link>
      {tasks && tasks.length > 0 && (
        <>
          <h2 className="mb-2 mt-8 text-xl font-semibold">Recent</h2>
          <div className="divide-y divide-border">
            {tasks.slice(0, 30).map((t) => (
              <Link key={t.id} href={`/code-studio/?chat=${t.id}`} className="flex items-center gap-3 py-3 hover:bg-raised">
                {t.repo ? <FolderGit2 size={18} aria-hidden className="shrink-0 text-text-muted" /> : <MessageSquare size={18} aria-hidden className="shrink-0 text-text-muted" />}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-text-primary">{t.title}</span>
                  <span className="block truncate text-xs text-text-muted">{t.repo || 'No repository'} · {STATUS[t.status] ?? 'Done'} · {t.updatedAt ? new Date(t.updatedAt).toLocaleDateString() : ''}</span>
                </span>
              </Link>
            ))}
          </div>
        </>
      )}
      <details className="mt-8">
        <summary className="cursor-pointer text-sm text-text-secondary">Tools &amp; computers</summary>
        <ComputersCard />
      </details>
    </div>
  );
}

export default function CodeStudioPage() {
  return <RequireAuth><Shell><Suspense><CodeStudio /></Suspense></Shell></RequireAuth>;
}
