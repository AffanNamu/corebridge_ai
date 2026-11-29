// Supabase Edge Function entry point: aro-keys (ARO API keys for @aro on GitHub).

import { verifyFirebaseToken } from '../_shared/firebase-auth.ts';
import { handleRequest } from './handler.ts';

Deno.serve((req) => handleRequest(req, { verify: verifyFirebaseToken }));
