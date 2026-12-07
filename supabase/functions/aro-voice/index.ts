// Supabase Edge Function entry point: aro-voice (ARO Voice: Read aloud, voices, watermark checks).

import { verifyFirebaseToken } from '../_shared/firebase-auth.ts';
import { handleRequest } from './handler.ts';

Deno.serve((req) => handleRequest(req, { verify: verifyFirebaseToken }));
