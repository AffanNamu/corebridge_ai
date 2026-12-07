'use client';

import { callFn } from './api';

/** One of the user's computers connected through ARO Bridge (aro-bridge function). */
export interface Computer {
  id: string;
  name: string;
  online: boolean;
  last_seen: string | null;
  tools: { server: string; name: string }[];
}

export interface Pairing {
  code: string;
  expires_at: string;
  commands: { mac_linux: string; windows: string; script_url: string };
}

export const pairStart = () => callFn<Pairing>('aro-bridge', 'pair_start');
export const listComputers = () => callFn<{ bridges: Computer[] }>('aro-bridge', 'list').then((r) => r.bridges ?? []);
export const removeComputer = (id: string) => callFn('aro-bridge', 'revoke', { id });

/** "blender (5), files (3)" */
export function serversOf(c: Computer): string {
  const counts = new Map<string, number>();
  for (const t of c.tools ?? []) counts.set(t.server, (counts.get(t.server) ?? 0) + 1);
  return [...counts].map(([s, n]) => `${s} (${n})`).join(', ');
}
