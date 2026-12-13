// Supabase Edge Function entry point: aro-github, the webhook of ARO's GitHub App (@aro in issues and pull requests).
// GitHub signs every delivery with the app's webhook secret; there is no other sign-in. Deploy with --no-verify-jwt.

import { handleWebhook } from './handler.ts';

declare const EdgeRuntime: { waitUntil(p: Promise<unknown>): void } | undefined;
const waitUntil = (p: Promise<unknown>) => {
  if (typeof EdgeRuntime !== 'undefined') EdgeRuntime.waitUntil(p);
};

// The runtime's wall-clock limit counts from when this worker booted, and a worker serves many requests.
const bootedAt = Date.now();

Deno.serve((req) => handleWebhook(req, { waitUntil, bootedAt }));
