// Supabase Edge Function entry point: aro-preview (one-time links to live-test outputs).

import { dbFromEnv } from '../_shared/db.ts';
import { storageFromEnv } from '../_shared/storage.ts';
import { handleRequest } from './handler.ts';

const env = (name: string) => Deno.env.get(name);
Deno.serve((req) => handleRequest(req, { db: dbFromEnv(env), storage: storageFromEnv(env) }));
