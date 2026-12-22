'use client';

import { confirm } from '@/lib/pidgin';
import { collection, limit, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Shell } from '@/components/Shell';
import { callFn, type Project } from '@/lib/api';
import { RequireAuth, useAuth } from '@/lib/auth';
import { firebase } from '@/lib/firebase';
import { AssetBrowser } from '@/components/AssetBrowser';
import { MessageSquare } from 'lucide-react';

function ProjectView() {
  const id = useSearchParams()?.get('id') ?? '';
  const router = useRouter();
  const { user } = useAuth();
  const [project, setProject] = useState<Project | null | undefined>(undefined);
  const [chats, setChats] = useState<{ id: string; title: string; projectId: string | null }[]>([]);
  useEffect(() => {
    callFn<{ projects: Project[] }>('aro-assets', 'project_list').then((r) => setProject(r.projects.find((p) => p.id === id) ?? null)).catch(() => setProject(null));
  }, [id]);
  useEffect(() => {
    if (!user) return;
    const q = query(collection(firebase().db, 'conversations'), where('ownerId', '==', user.uid), orderBy('updatedAt', 'desc'), limit(200));
    return onSnapshot(q, (s) => setChats(s.docs.map((d) => ({ id: d.id, title: d.data().title || 'New conversation', projectId: d.data().projectId ?? null }))));
  }, [user]);
  if (project === undefined) return <p className="p-6 text-text-muted">Loading…</p>;
  if (project === null) return <p className="p-6">That project no longer exists.</p>;
  const mine = chats.filter((c) => c.projectId && (c.projectId === project.id || c.projectId === project.legacy_id));
  const remove = async () => {
    if (!confirm(`Delete "${project.name}"? Its assets and chats stay in your Library and History.`)) return;
    await callFn('aro-assets', 'project_delete', { id: project.id });
    router.replace('/projects/');
  };
  return (
    <div className="mx-auto max-w-5xl p-6">
      <div className="flex items-center gap-3"><h1 className="flex-1 text-3xl font-bold">{project.name}</h1><button className="btn border border-error/50 text-error" onClick={remove}>Delete</button></div>
      {project.description && <p className="mt-1 text-text-secondary">{project.description}</p>}
      <h2 className="mb-3 mt-6 text-xl font-semibold">Assets</h2>
      <AssetBrowser projectId={project.id} emptyText="No assets in this project yet. Open an item in your Library and move it here." />
      <h2 className="mb-3 mt-8 text-xl font-semibold">Chats</h2>
      {mine.length === 0 ? <p className="text-text-muted">No chats in this project yet.</p> : mine.map((c) => (
        <Link key={c.id} href={`/chat/?c=${c.id}`} className="block rounded-lg px-3 py-2 hover:bg-raised"><MessageSquare size={14} aria-hidden className="mr-2 inline -mt-0.5 text-accent-text" />{c.title}</Link>
      ))}
    </div>
  );
}

export default function ProjectPage() {
  return <RequireAuth><Shell><Suspense><ProjectView /></Suspense></Shell></RequireAuth>;
}
