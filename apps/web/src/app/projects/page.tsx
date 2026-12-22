'use client';

import { alert, prompt } from '@/lib/pidgin';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Shell } from '@/components/Shell';
import { callFn, type Project } from '@/lib/api';
import { RequireAuth } from '@/lib/auth';
import { Folder } from 'lucide-react';

export default function ProjectsPage() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => callFn<{ projects: Project[] }>('aro-assets', 'project_list').then((r) => { setProjects(r.projects); setError(null); }).catch((e) => setError(String(e.message ?? e))), []);
  useEffect(() => { load(); }, [load]);
  const create = async () => {
    const name = prompt('Project name');
    if (!name?.trim()) return;
    const description = prompt('Description (optional)') ?? '';
    try {
      await callFn('aro-assets', 'project_save', { name: name.trim(), description: description.trim() });
      load();
    } catch (e) {
      alert(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <RequireAuth>
      <Shell>
        <div className="mx-auto max-w-4xl p-6">
          <div className="flex items-center"><h1 className="flex-1 text-4xl font-bold">Projects</h1><button className="btn-primary" onClick={create}>＋ New</button></div>
          <p className="mt-2 text-text-secondary">Group your chats and creations by what you are working on.</p>
          <div className="mt-5 space-y-3">
            {error && <p className="text-error">{error}</p>}
            {projects?.length === 0 && <p className="py-10 text-center text-text-muted">No projects yet.</p>}
            {projects?.map((p) => (
              <Link key={p.id} href={`/project/?id=${p.id}`} className="card flex items-center gap-4 p-4 hover:border-accent/60">
                <span className="flex h-12 w-12 items-center justify-center rounded-xl bg-surface-soft"><Folder size={22} aria-hidden className="text-accent-text" /></span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold">{p.name}</span>
                  <span className="block truncate text-sm text-text-muted">{p.asset_count} asset{p.asset_count === 1 ? '' : 's'}{p.description ? ` · ${p.description}` : ''}</span>
                </span>
                <span className="text-text-muted">›</span>
              </Link>
            ))}
          </div>
        </div>
      </Shell>
    </RequireAuth>
  );
}
