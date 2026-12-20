// Supabase Edge Function entry point: aro-agent (GitHub coding agent).
// Logic lives in handler.ts so it can be unit-tested offline.
// Signed in with Firebase (the app) or an ARO API key (the @aro GitHub Action).

import { verifyFirebaseOrKey } from '../_shared/api_keys.ts';
import { dbFromEnv } from '../_shared/db.ts';
import { verifyFirebaseToken } from '../_shared/firebase-auth.ts';
import { handleRequest } from './handler.ts';

const verify = verifyFirebaseOrKey(verifyFirebaseToken, () => dbFromEnv((name) => Deno.env.get(name)));
Deno.serve((req) => handleRequest(req, { verify, requireTerms: true }));
