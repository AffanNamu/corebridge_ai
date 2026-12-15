'use client';

import { ShortsMaker } from '@/components/ShortsMaker';
import { Shell } from '@/components/Shell';
import { RequireAuth } from '@/lib/auth';

/** Video Studio → Make shorts. */
export default function ShortsPage() {
  return (
    <RequireAuth>
      <Shell>
        <ShortsMaker />
      </Shell>
    </RequireAuth>
  );
}
