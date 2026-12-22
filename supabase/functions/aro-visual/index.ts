// Supabase Edge Function entry point: aro-visual (ARO Vision: help with real things through photos). Logic in handler.ts.

import { verifyFirebaseToken } from '../_shared/firebase-auth.ts';
import { handleRequest } from './handler.ts';

Deno.serve((req) => handleRequest(req, { verify: verifyFirebaseToken, requireTerms: true }));
