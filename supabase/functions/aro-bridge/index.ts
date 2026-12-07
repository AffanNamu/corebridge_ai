// Supabase Edge Function entry point: aro-bridge (connect your computer). Logic in handler.ts.

import { verifyFirebaseToken } from '../_shared/firebase-auth.ts';
import { handleRequest } from './handler.ts';

Deno.serve((req) => handleRequest(req, { verify: verifyFirebaseToken }));
