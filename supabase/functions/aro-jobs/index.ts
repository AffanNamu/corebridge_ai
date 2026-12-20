// Supabase Edge Function entry point: aro-jobs (background jobs: plans, approval, progress, the runner).
// Logic lives in handler.ts so it can be unit-tested offline.

import { verifyFirebaseToken } from '../_shared/firebase-auth.ts';
import { handleRequest } from './handler.ts';

// Keeps the runner going after the response is sent (Supabase Edge Runtime background tasks).
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;
const background = (p: Promise<unknown>) => {
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(p);
};

// The runtime's wall-clock limit counts from when this worker booted, and a worker serves many requests.
const bootedAt = Date.now();

Deno.serve((req) => handleRequest(req, { verify: verifyFirebaseToken, background, bootedAt, requireTerms: true }));
