// Supabase Edge Function entry point: aro-studio (ARO Code Workspace mode: create with tools). Logic in handler.ts.

import { verifyFirebaseToken } from '../_shared/firebase-auth.ts';
import { handleRequest } from './handler.ts';

Deno.serve((req) => handleRequest(req, { verify: verifyFirebaseToken, requireTerms: true }));
