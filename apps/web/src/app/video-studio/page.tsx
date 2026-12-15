'use client';

import { useEffect, useState } from 'react';
import { Shell } from '@/components/Shell';
import { RequireAuth } from '@/lib/auth';
import Link from 'next/link';
import { Mic, Scissors } from 'lucide-react';
import { StudioGlyph } from '@/components/Icons';

/** Video Studio editor: the LYRICS Studio web editor (public/video-editor, synced by tool/sync_video_studio.sh). */
export default function VideoStudioPage() {
  const [lyrics, setLyrics] = useState(false);
  useEffect(() => setLyrics(new URLSearchParams(window.location.search).has('lyrics')), []);
  return (
    <RequireAuth>
      <Shell>
        <div className="flex h-[calc(100vh-57px)] flex-col lg:h-screen">
          <div className="flex items-center gap-3 border-b border-border px-4 py-2 text-sm">
            <span className="flex items-center gap-2 font-semibold"><StudioGlyph id="video" size={18} />Video Studio</span>
            <span className="flex-1 text-text-muted">Runs in your browser. Exported videos download to this computer; add them to your Library from the Library page.</span>
            <Link href="/video-studio/shorts/" className="btn-primary shrink-0"><Scissors size={14} aria-hidden className="mr-1.5 inline -mt-0.5" />Make shorts</Link>
          </div>
          {lyrics && (
            <div className="flex items-center gap-3 border-b border-border bg-raised px-4 py-2 text-sm">
              <Mic size={16} aria-hidden className="shrink-0 text-accent-text" /><span className="flex-1">Your lyrics are copied. In the editor: open or create a project, add your song, then open Lyrics and paste them.</span>
              <button className="text-accent-text" onClick={() => setLyrics(false)}>Got it</button>
            </div>
          )}
          <iframe src="/video-editor/index.html" title="Video Studio editor" className="w-full flex-1 border-0" allow="autoplay; clipboard-write" />
        </div>
      </Shell>
    </RequireAuth>
  );
}
