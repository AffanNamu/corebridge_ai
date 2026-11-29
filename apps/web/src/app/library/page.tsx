'use client';

import { AssetBrowser } from '@/components/AssetBrowser';
import { Shell } from '@/components/Shell';
import { RequireAuth } from '@/lib/auth';

export default function LibraryPage() {
  return (
    <RequireAuth>
      <Shell>
        <div className="mx-auto max-w-5xl p-6">
          <h1 className="mb-4 text-4xl font-bold">Library</h1>
          <AssetBrowser emptyText="Nothing here yet. Artifacts you save, files you upload and what ARO makes for you appear here." />
        </div>
      </Shell>
    </RequireAuth>
  );
}
