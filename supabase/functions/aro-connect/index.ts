// Supabase Edge Function entry point: aro-connect (connected accounts on code hosts and deploy platforms).

import { verifyFirebaseToken } from '../_shared/firebase-auth.ts';
import { handleRequest } from './handler.ts';

// Keeps the catalogue review going after the response is sent (Supabase Edge Runtime background tasks).
declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;
const background = (p: Promise<unknown>) => {
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(p);
};

Deno.serve((req) => handleRequest(req, { verify: verifyFirebaseToken, background }));
