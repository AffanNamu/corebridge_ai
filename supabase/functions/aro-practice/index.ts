// Supabase Edge Function entry point: aro-practice (ARO Live Conversations: practising a real conversation with an avatar). Logic in handler.ts.

import { verifyFirebaseToken } from '../_shared/firebase-auth.ts';
import { handleRequest } from './handler.ts';

Deno.serve((req) => handleRequest(req, { verify: verifyFirebaseToken, requireTerms: true }));
