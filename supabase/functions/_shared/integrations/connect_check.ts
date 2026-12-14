// check_connection: ARO checks whether the user's account on a platform is connected before it works there. When it
// isn't (or the platform stopped accepting the key), the chat shows a Connect card with a button (one tap for GitHub
// when ARO's GitHub App is set up; otherwise the form for that platform). ARO then waits for the user.

import type { Db } from '../db.ts';
import { listConnections } from './connections.ts';
import { providerInfo } from './registry.ts';
import type { ProviderId } from './types.ts';
import type { ToolDefinition } from '../llm/tool_chat.ts';
import { CATALOG, catalogEntry } from '../connect/catalog.ts';

export const CONNECTABLE = ['github', 'gitlab', 'bitbucket', 'supabase', 'firebase'] as const;
export type Connectable = typeof CONNECTABLE[number];

/** Popular tool servers (MCP) the user can connect from a card. GitLab and Supabase mean ARO's own connections. */
const TOOL_SERVERS = CATALOG.map((e) => e.id).filter((id) => !(CONNECTABLE as readonly string[]).includes(id));

export const CONNECT_TOOL: ToolDefinition = {
  name: 'check_connection',
  description: "Check whether the user's account on a platform (github, gitlab, bitbucket, supabase, firebase) or a popular tool server " +
    `(${TOOL_SERVERS.join(', ')}) is connected to ARO. ` +
    'Call it before work that needs that account (creating a repository, pushing code, reading or changing their database, ' +
    'rules or settings) and before telling the user you cannot reach it. When it is not connected, the user is shown a ' +
    'Connect button in the chat; ask them to tap it and wait for them.',
  parameters: {
    type: 'object',
    properties: {
      provider: { type: 'string', enum: [...CONNECTABLE, ...TOOL_SERVERS] },
      reason: { type: 'string', description: 'What you need it for, in a few words the user will see (for example "to create the repository").' },
    },
    required: ['provider'],
    additionalProperties: false,
  },
};

/** The chat event behind the Connect card. */
export type ConnectEvent = {
  type: 'connect';
  /** 'mcp' for a popular tool server (`catalog` says which). */
  provider: Connectable | 'mcp';
  catalog?: string;
  /** For a tool server: its host (the card checks it) and whether it signs in ('oauth') or needs nothing ('none'). */
  host?: string;
  auth?: 'oauth' | 'none';
  label: string;
  /** 'missing': never connected; 'needs_reauth': connected, but the platform stopped accepting the key. */
  status: 'missing' | 'needs_reauth';
  reason?: string;
  /** GitHub through ARO's GitHub App: the button opens GitHub straight away, nothing to paste. */
  oneTap: boolean;
};

export const CONNECT_PROMPT_LINE =
  'Accounts: when the user wants something that needs their GitHub, GitLab, Supabase or Firebase account, or a popular service ' +
  '(Linear, Notion, Jira, Sentry, Vercel, Stripe and others check_connection lists) whose tools you don\'t have, call check_connection ' +
  'first (never guess and never ask them to paste a key or set up a workflow file in the chat). If it is not connected, a Connect ' +
  'button is shown in the chat: say in one sentence what tapping it does, then stop and wait for them.';

/**
 * Checks the connection. Returns what to tell the model, and the card to show when the user has to connect.
 * Never throws: when the check itself fails, the model is told so.
 */
export async function checkConnection(
  db: Db | null | undefined,
  user: string,
  args: Record<string, unknown>,
  opts: { githubApp: boolean },
): Promise<{ content: string; event?: ConnectEvent }> {
  const provider = String(args.provider ?? '').toLowerCase() as Connectable;
  if (TOOL_SERVERS.includes(provider)) return await checkToolServer(db, user, provider, args);
  if (!CONNECTABLE.includes(provider)) return { content: `Pick one of: ${[...CONNECTABLE, ...TOOL_SERVERS].join(', ')}.` };
  const label = providerInfo(provider as ProviderId)?.label ?? provider;
  const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim().slice(0, 160) : undefined;
  if (!db) return { content: `Connections are not set up on ARO's server, so ${label} can't be checked. Tell the user.` };
  let all;
  try {
    all = (await listConnections(db, user)).filter((c) => c.provider === provider);
  } catch {
    return { content: `Couldn't check the ${label} connection right now. Ask the user to try again in a moment.` };
  }
  const working = all.filter((c) => c.status === 'ok');
  if (working.length) {
    const who = working.map((c) => `@${c.login}${c.host && c.host !== providerInfo(provider as ProviderId)?.defaultHost ? ` on ${c.host}` : ''}`).join(', ');
    const how = provider === 'github' || provider === 'gitlab' || provider === 'bitbucket'
      ? 'To work in one of their repositories (or a new one), the user picks it in "Work in" at the top of the chat.'
      : 'Its tools are available when the user works in a repository chat.';
    return { content: `${label} is connected (${who}). ${how}` };
  }
  const oneTap = provider === 'github' && opts.githubApp;
  const event: ConnectEvent = {
    type: 'connect', provider, label, status: all.length ? 'needs_reauth' : 'missing', oneTap, ...(reason ? { reason } : {}),
  };
  const what = all.length ? `${label} stopped accepting ARO's key for @${all[0].login}` : `${label} is not connected`;
  const how = oneTap
    ? 'A Connect GitHub button is now shown in the chat: it opens GitHub, where the user picks repositories and taps Install & Authorize. Nothing to copy or paste.'
    : `A Connect ${label} button is now shown in the chat: it opens the form where the user connects ${label}.`;
  return { content: `${what}. ${how} Stop here and wait for the user to connect; do not ask for keys in the chat.`, event };
}

/** check_connection for a popular tool server: is a server at its address connected, and working? */
async function checkToolServer(db: Db | null | undefined, user: string, id: string, args: Record<string, unknown>): Promise<{ content: string; event?: ConnectEvent }> {
  const entry = catalogEntry(id)!;
  const label = entry.label.replace(/\s*\(.*\)$/, '');
  const host = new URL(entry.url).hostname;
  const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim().slice(0, 160) : undefined;
  if (!db) return { content: `Connections are not set up on ARO's server, so ${label} can't be checked. Tell the user.` };
  let mine;
  try {
    mine = (await listConnections(db, user, 'mcp')).filter((c) => c.host === host);
  } catch {
    return { content: `Couldn't check ${label} right now. Ask the user to try again in a moment.` };
  }
  const working = mine.find((c) => c.status === 'ok');
  if (working) {
    return { content: `${label} is connected as the tool server "${working.login}". Use its tools (the ones the user switched on); if one you need is missing, the user can switch it on in Connected tools.` };
  }
  const event: ConnectEvent = {
    type: 'connect', provider: 'mcp', catalog: id, host, auth: entry.auth, label, status: mine.length ? 'needs_reauth' : 'missing', oneTap: false,
    ...(reason ? { reason } : {}),
  };
  const how = entry.auth === 'oauth'
    ? `A Connect ${label} button is now shown in the chat: the user signs in to ${label} in their browser and chooses which tools ARO may use.`
    : `A Connect ${label} button is now shown in the chat: no account is needed; the user chooses which tools ARO may use.`;
  return { content: `${label} is ${mine.length ? 'connected, but its sign-in ended' : 'not connected'}. ${how} Stop here and wait for the user.`, event };
}
