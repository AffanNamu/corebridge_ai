// Supabase Edge Function entry point: ai-router. Logic lives in handler.ts
// so it can be unit-tested without a network or a Firebase project.

import { verifyFirebaseToken } from '../_shared/firebase-auth.ts';
import { handleRequest } from './handler.ts';

// Lets a message whose reader left still be given back (Supabase Edge Runtime background tasks).
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;
const background = (p: Promise<unknown>) => {
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(p);
};

// The runtime's wall-clock limit counts from when this worker booted, and a worker serves many requests.
const bootedAt = Date.now();

Deno.serve((req) => handleRequest(req, { verify: verifyFirebaseToken, requireTerms: true, background, bootedAt }));
