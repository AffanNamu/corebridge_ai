// Supabase Edge Function entry point: aro-connect (connected accounts on code hosts and deploy platforms).

import { verifyFirebaseToken } from '../_shared/firebase-auth.ts';
import { handleRequest } from './handler.ts';

Deno.serve((req) => handleRequest(req, { verify: verifyFirebaseToken }));
