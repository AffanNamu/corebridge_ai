// Sending an application email through the user's connected Gmail or Outlook (stage 9). Only an application task calls
// this, and only after the user approved that exact email (aro-jobs/browser_engine.ts). One request, never retried:
// when the provider's answer is lost, the email is recorded as "may have been sent" and not sent again.

import type { Db } from '../db.ts';
import { type Connection, listConnections, openConnection } from '../integrations/connections.ts';
import { apiOpsOf } from '../connect/mcp_store.ts';
import { serverConfigOf } from '../connect/mcp_oauth.ts';
import { guardedFetch, type NetDeps } from '../connect/net.ts';
import { cleanText } from '../connect/firewall.ts';
import { redact } from '../integrations/errors.ts';
import { base64url, buildMime, type EmailDraft, graphMessage } from './mime.ts';

type Env = (name: string) => string | undefined;
export type MailProvider = 'gmail' | 'outlook';

export interface MailAccount {
  id: string;
  provider: MailProvider;
  /** The connection's name, e.g. "Gmail". */
  name: string;
  status: Connection['status'];
}

/** The user's connected email accounts, newest first. */
export async function mailAccounts(db: Db, user: string): Promise<MailAccount[]> {
  const conns = await listConnections(db, user, 'api').catch(() => [] as Connection[]);
  const out: MailAccount[] = [];
  for (const c of conns) {
    if (c.kind !== 'api') continue;
    const api = await apiOpsOf(db, user, c.id).catch(() => null);
    if (api?.way === 'official' && (api.official === 'gmail' || api.official === 'outlook')) {
      out.push({ id: c.id, provider: api.official, name: c.login, status: c.status });
    }
  }
  return out.sort((a, b) => (a.status === 'ok' ? 0 : 1) - (b.status === 'ok' ? 0 : 1));
}

export class MailError extends Error {
  /** 'failed': the provider refused, nothing was sent. 'unknown': no answer, it may have been sent. */
  constructor(message: string, readonly outcome: 'failed' | 'unknown', readonly signIn = false) {
    super(message);
  }
}

const TIMEOUT_MS = 30_000;
const TITLE: Record<MailProvider, string> = { gmail: 'Gmail', outlook: 'Outlook' };

async function authorised(db: Db, env: Env, user: string, account: MailAccount, net: NetDeps): Promise<Record<string, string>> {
  const conn = await openConnection(db, env, user, account.id).catch(() => null);
  if (!conn) throw new MailError(`Your ${TITLE[account.provider]} connection is gone. Connect it again in Connections.`, 'failed', true);
  const config = await serverConfigOf(db, env, user, conn, net);
  if (!config?.headers?.Authorization) throw new MailError(`Your ${TITLE[account.provider]} sign-in has ended. Sign in again in Connections.`, 'failed', true);
  return { Authorization: config.headers.Authorization };
}

async function call(url: string, init: RequestInit, account: MailAccount, net: NetDeps): Promise<Response> {
  try {
    return await guardedFetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) }, net);
  } catch (_err) {
    // The request may have reached the provider: never sent again.
    throw new MailError(`${TITLE[account.provider]} didn't answer, so ARO can't tell whether the email was sent.`, 'unknown');
  }
}

async function refusal(res: Response, account: MailAccount, secrets: string[]): Promise<MailError> {
  const raw = await res.text().catch(() => '');
  let said = raw;
  try {
    // Gmail and Graph both answer { error: { message } }.
    const j = JSON.parse(raw);
    if (typeof j?.error?.message === 'string') said = j.error.message;
  } catch { /* not JSON */ }
  const text = cleanText(redact(said, secrets), 300);
  if (res.status === 401 || res.status === 403) {
    return new MailError(`${TITLE[account.provider]} refused the sign-in (${res.status}). Sign in again in Connections. Nothing was sent.`, 'failed', true);
  }
  if (res.status >= 500) return new MailError(`${TITLE[account.provider]} had a problem (${res.status}), so the email may or may not have been sent.`, 'unknown');
  return new MailError(`${TITLE[account.provider]} refused the email (${res.status})${text ? `: ${text}` : ''}. Nothing was sent.`, 'failed');
}

/** The address the account sends from, for the approval card. Null when it can't be read. */
export async function mailFrom(db: Db, env: Env, user: string, account: MailAccount, net: NetDeps): Promise<string | null> {
  try {
    const auth = await authorised(db, env, user, account, net);
    const url = account.provider === 'gmail'
      ? 'https://gmail.googleapis.com/gmail/v1/users/me/profile'
      : 'https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName';
    const res = await guardedFetch(url, { headers: { ...auth, Accept: 'application/json' }, signal: AbortSignal.timeout(15_000) }, net);
    if (!res.ok) return null;
    const j = await res.json();
    const e = account.provider === 'gmail' ? j?.emailAddress : (j?.mail ?? j?.userPrincipalName);
    return typeof e === 'string' && e.length <= 254 ? e : null;
  } catch {
    return null;
  }
}

/** Sends the approved email once. Returns the provider's message id when it gives one. */
export async function sendMail(
  db: Db, env: Env, user: string, account: MailAccount, draft: EmailDraft, net: NetDeps,
): Promise<{ id: string | null }> {
  const auth = await authorised(db, env, user, account, net);
  const secrets = [auth.Authorization.replace(/^Bearer /, '')];
  const headers = { ...auth, 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': 'ARO-AI-Connect/1.0' };
  if (account.provider === 'gmail') {
    const raw = base64url(new TextEncoder().encode(buildMime(draft)));
    const res = await call('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', { method: 'POST', headers, body: JSON.stringify({ raw }) }, account, net);
    if (!res.ok) throw await refusal(res, account, secrets);
    const j = await res.json().catch(() => null);
    return { id: typeof j?.id === 'string' ? j.id.slice(0, 100) : null };
  }
  const res = await call('https://graph.microsoft.com/v1.0/me/sendMail', {
    method: 'POST', headers, body: JSON.stringify({ message: graphMessage(draft), saveToSentItems: true }),
  }, account, net);
  if (!res.ok) throw await refusal(res, account, secrets);
  return { id: null };
}
