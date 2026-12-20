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

/** The browser's site rules (aro-bridge `sites`): allow, ask, read or block. ARO's own list can only be made stricter. */
export type SiteRule = 'allow' | 'ask' | 'read' | 'block';
export const SITE_RULES: SiteRule[] = ['allow', 'ask', 'read', 'block'];
export interface SiteList {
  mine: { host: string; rule: SiteRule }[];
  aro: { host: string; rule: SiteRule; reason: string | null }[];
  max: number;
}

export const listSites = () => callFn<SiteList>('aro-bridge', 'sites');
export const setSite = (host: string, rule: SiteRule) => callFn<{ ok: boolean; host: string }>('aro-bridge', 'site_set', { host, rule });
export const removeSite = (host: string) => callFn('aro-bridge', 'site_remove', { host });

export const SITE_RULE_LABEL: Record<SiteRule, string> = { allow: 'Allowed', ask: 'Ask every step', read: 'Read only', block: 'Blocked' };
export const SITE_RULE_MEANING: Record<SiteRule, string> = {
  allow: 'Opens without asking. Sending, uploads and declarations still ask every time.',
  ask: 'Asks you before every step, even filling in a field.',
  read: 'Only looks and follows links. Never types, presses buttons or sends.',
  block: 'Never opened or used.',
};
