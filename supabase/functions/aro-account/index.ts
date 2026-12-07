// Supabase Edge Function entry point: aro-account (delete my account, contact us). Logic in handler.ts.

import { verifyFirebaseToken } from '../_shared/firebase-auth.ts';
import { handleRequest } from './handler.ts';

Deno.serve((req) => handleRequest(req, { verify: verifyFirebaseToken }));
