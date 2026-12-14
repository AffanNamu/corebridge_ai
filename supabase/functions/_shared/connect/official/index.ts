// The official connectors ARO offers (phase F). Each one's operations are defined in code; see provider.ts.

import type { OfficialProvider } from './provider.ts';
import { AWS } from './aws.ts';
import { RUNPOD } from './runpod.ts';

export const OFFICIAL: OfficialProvider[] = [RUNPOD, AWS];

export const officialById = (id: unknown): OfficialProvider | undefined => OFFICIAL.find((p) => p.id === id);

/** What the app lists: no operations' code, only what they are. */
export function officialList() {
  return OFFICIAL.map((p) => ({
    id: p.id, title: p.title, description: p.description, auth: p.auth, key_help: p.keyHelp,
    ops: p.ops.map((o) => ({ op: o.id, summary: o.summary, cls: o.cls, priced: !!o.quote })),
  }));
}
