// Who may add and use dynamic connectors (docs/ARO_CONNECT.md, section 14, decision 1). Dynamic connectors are the
// ones ARO learns at connect time: MCP servers, OpenAPI and GraphQL APIs, custom connectors. Official connectors
// (RunPod, AWS) and code hosts aren't affected.
//
// ARO_CONNECT_DYNAMIC (a function secret):
//   all      everyone (the default, and what ARO did before this switch existed)
//   curated  only the tool servers in ARO's catalogue; no typed addresses, no APIs
//   off      none; connections already made are kept but not used
// ARO_CONNECT_TESTERS: user ids (comma or space separated) who always get `all`.
// Any other value of ARO_CONNECT_DYNAMIC counts as `curated`, so a typo never opens more than intended.

import { CATALOG } from './catalog.ts';

type Env = (name: string) => string | undefined;
export type DynamicMode = 'all' | 'curated' | 'off';

export function dynamicMode(env: Env): DynamicMode {
  const raw = (env('ARO_CONNECT_DYNAMIC') ?? '').trim().toLowerCase();
  if (raw === '' || raw === 'all') return 'all';
  if (raw === 'off') return 'off';
  if (raw !== 'curated') console.warn(`ARO_CONNECT_DYNAMIC="${raw}" isn't all, curated or off: using curated`);
  return 'curated';
}

const norm = (u: string) => {
  try {
    const x = new URL(u);
    return `${x.protocol}//${x.host}${x.pathname.replace(/\/+$/, '')}`.toLowerCase();
  } catch {
    return '';
  }
};
const CURATED = new Set(CATALOG.map((e) => norm(e.url)));

/** Whether an address is one of the catalogue's tool servers. */
export const isCurated = (url: string) => CURATED.has(norm(url));

export interface DynamicAccess {
  mode: DynamicMode;
  /** May this user connect or use the MCP server at this address? */
  mcp(url: string): boolean;
  /** May this user connect or use web APIs and custom connectors? */
  api(): boolean;
  /** What to tell the user when something isn't allowed. */
  message: string;
}

export function dynamicAccess(env: Env, user: string): DynamicAccess {
  const testers = (env('ARO_CONNECT_TESTERS') ?? '').split(/[\s,]+/).filter(Boolean);
  const mode: DynamicMode = testers.includes(user) ? 'all' : dynamicMode(env);
  return {
    mode,
    mcp: (url) => mode === 'all' || (mode === 'curated' && isCurated(url)),
    api: () => mode === 'all',
    message: mode === 'curated'
      ? 'For now ARO connects only the tools in its list of popular tools. Connecting other tool servers and APIs is coming.'
      : 'Connecting your own tool servers and APIs is paused for now.',
  };
}
