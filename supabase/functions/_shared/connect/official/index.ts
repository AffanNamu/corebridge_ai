// The official connectors ARO offers (phase F). Each one's operations are defined in code; see provider.ts.

import type { OfficialProvider } from './provider.ts';
import { AWS } from './aws.ts';
import { GMAIL_PROVIDER, OUTLOOK_PROVIDER } from './email.ts';
import { hasAroApp } from './oauth_apps.ts';
import { RUNPOD } from './runpod.ts';

type Env = (name: string) => string | undefined;

export const OFFICIAL: OfficialProvider[] = [RUNPOD, AWS, GMAIL_PROVIDER, OUTLOOK_PROVIDER];

export const officialById = (id: unknown): OfficialProvider | undefined => OFFICIAL.find((p) => p.id === id);

/** What the app lists: no operations' code, only what they are. */
export function officialList(env?: Env) {
  return OFFICIAL.map((p) => ({
    id: p.id, title: p.title, description: p.description, auth: p.auth, key_help: p.keyHelp,
    // OAuth: whether ARO's own app is ready there; if not, the user connects with an app of their own.
    ...(p.oauth ? { sign_in_host: new URL(p.oauth.authorizationUrl).host, aro_app: env ? hasAroApp(env, p.oauth.authorizationUrl) : false } : {}),
    ops: p.ops.map((o) => ({ op: o.id, summary: o.summary, cls: o.cls, priced: !!o.quote })),
  }));
}
