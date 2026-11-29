'use client';

import { Shell } from '@/components/Shell';
import { RequireAuth } from '@/lib/auth';

/** Video Studio editor: the LYRICS Studio web editor (public/video-editor, synced by tool/sync_video_studio.sh). */
export default function VideoStudioPage() {
  return (
    <RequireAuth>
      <Shell>
        <div className="flex h-[calc(100vh-57px)] flex-col lg:h-screen">
          <div className="flex items-center gap-3 border-b border-border px-4 py-2 text-sm">
            <span className="font-semibold">🎬 Video Studio</span>
            <span className="text-text-muted">Runs in your browser. Exported videos download to this computer; add them to your Library from the Library page.</span>
          </div>
          <iframe src="/video-editor/index.html" title="Video Studio editor" className="w-full flex-1 border-0" allow="autoplay; clipboard-write" />
        </div>
      </Shell>
    </RequireAuth>
  );
}
