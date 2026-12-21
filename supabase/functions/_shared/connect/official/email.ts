// Gmail and Outlook as official connectors (stage 9, docs/ARO_SKILLS_PLATFORM.md section 9.6). The user signs in with
// OAuth: ARO's own app when its secrets are set (official/oauth_apps.ts), else an app of their own.
//
// In chats they read the user's mail when the user asks ("what came in my Gmail today?") and save drafts. Reading is
// an operation the user switches on, and Gmail asks for read access only then. Nothing is ever sent from a chat:
// sending is Level 3 and happens only inside an application task, which shows the whole email and asks every time
// (_shared/email/send.ts). What an email says is outside data: it reaches the model marked as such, never as orders.

import type { JsonSchema } from '../../schema.ts';
import { buildMime, base64url, checkDraft, graphMessage } from '../../email/mime.ts';
import type { OfficialOp, OfficialProvider } from './provider.ts';

const GMAIL = 'https://gmail.googleapis.com';
const GRAPH = 'https://graph.microsoft.com';

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: 'object', properties, required, additionalProperties: false });
const ADDRESSES: JsonSchema = { type: 'array', items: { type: 'string', maxLength: 254 }, minItems: 1, maxItems: 10 };
const DRAFT_INPUT = obj({
  to: ADDRESSES,
  cc: { type: 'array', items: { type: 'string', maxLength: 254 }, maxItems: 9 },
  subject: { type: 'string', minLength: 1, maxLength: 200 },
  text: { type: 'string', minLength: 1, maxLength: 20_000, description: 'Plain text.' },
}, ['to', 'subject', 'text']);

function draftOf(a: Record<string, any>) {
  const d = checkDraft(a);
  if (typeof d === 'string') throw new Error(d);
  return d;
}

const DRAFT_REASON = 'Saves a draft in your mailbox. Nothing is sent: you send it yourself.';
const READ_REASON = 'Reads your mail when you ask. Nothing is changed or sent.';

const LIST_INPUT = obj({
  query: { type: 'string', maxLength: 300, description: 'Words to search for (sender, subject or text). Leave out for the newest mail.' },
  since_hours: { type: 'integer', minimum: 1, maximum: 720, description: "Only mail from the last this many hours: 24 for today's mail." },
  unread_only: { type: 'boolean', description: 'Only mail not read yet.' },
  max: { type: 'integer', minimum: 1, maximum: 20, description: 'How many messages (default 10).' },
});
const READ_INPUT = (pattern: string) => obj({ id: { type: 'string', minLength: 1, maxLength: 400, pattern, description: 'The id list_messages gave.' } }, ['id']);
const GMAIL_ID = '^[A-Za-z0-9_-]+$';
const GRAPH_ID = '^[A-Za-z0-9_=+/-]+$';

/** Message text kept for the model. */
const BODY_CHARS = 6_000;
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/** Plain text from HTML mail: no tags, scripts or styles. */
export function htmlText(html: string): string {
  return html
    .replace(/<(script|style|head)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(p|div|li|tr|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ').replace(/\n\s*\n+/g, '\n\n').trim();
}

function fromBase64url(data: string): string {
  try {
    const bin = atob(data.replace(/-/g, '+').replace(/_/g, '/'));
    return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return '';
  }
}

/** The text of a Gmail message: its plain part, else its HTML part as text. */
export function gmailBody(payload: any): string {
  const parts: any[] = [];
  const walk = (p: any, depth: number) => {
    if (!p || depth > 8) return;
    parts.push(p);
    for (const c of Array.isArray(p.parts) ? p.parts : []) walk(c, depth + 1);
  };
  walk(payload, 0);
  const plain = parts.find((p) => p.mimeType === 'text/plain' && p.body?.data);
  if (plain) return fromBase64url(plain.body.data).trim();
  const html = parts.find((p) => p.mimeType === 'text/html' && p.body?.data);
  return html ? htmlText(fromBase64url(html.body.data)) : '';
}

const header = (payload: any, name: string): string | null =>
  (Array.isArray(payload?.headers) ? payload.headers : []).find((h: any) => String(h?.name).toLowerCase() === name.toLowerCase())?.value ?? null;

/** Gmail's search words for the inputs. */
export function gmailQuery(a: Record<string, any>, now: Date): string {
  const words: string[] = [];
  if (typeof a.query === 'string' && a.query.trim()) words.push(a.query.trim());
  if (Number.isInteger(a.since_hours)) words.push(`after:${Math.floor(now.getTime() / 1000) - a.since_hours * 3600}`);
  if (a.unread_only === true) words.push('is:unread');
  return words.join(' ');
}

const gmailSummary = (m: any) => ({
  id: m?.id ?? null,
  from: header(m?.payload, 'From'),
  subject: header(m?.payload, 'Subject'),
  date: header(m?.payload, 'Date'),
  unread: Array.isArray(m?.labelIds) ? m.labelIds.includes('UNREAD') : null,
  snippet: typeof m?.snippet === 'string' ? clip(m.snippet, 300) : null,
});

const gmailOps: OfficialOp[] = [
  {
    id: 'get_profile', method: 'GET', path: '/gmail/v1/users/me/profile', summary: 'Your email address',
    description: 'Reads which Gmail address this connection is signed in as.', cls: 'read', reason: 'Reads the address.',
    input: obj({}), request: () => ({ method: 'GET', url: `${GMAIL}/gmail/v1/users/me/profile` }),
    shape: (a) => ({ email: a?.emailAddress ?? null }),
  },
  {
    id: 'create_draft', method: 'POST', path: '/gmail/v1/users/me/drafts', summary: 'Save a draft',
    description: 'Saves a plain-text email as a draft in Gmail. It is not sent.', cls: 'write', reason: DRAFT_REASON,
    input: DRAFT_INPUT,
    request: (a) => ({
      method: 'POST', url: `${GMAIL}/gmail/v1/users/me/drafts`,
      body: { message: { raw: base64url(new TextEncoder().encode(buildMime(draftOf(a)))) } },
    }),
    shape: (a) => ({ draft: a?.id ?? null, saved: true, sent: false }),
  },
  {
    id: 'list_messages', method: 'GET', path: '/gmail/v1/users/me/messages', summary: 'Read messages',
    description: "Lists the newest emails in Gmail (sender, subject, date and a short preview), optionally only recent or " +
      "unread ones or ones matching words. For today's mail use since_hours 24.", cls: 'read', reason: READ_REASON,
    input: LIST_INPUT,
    run: async (a, ctx) => {
      const q = gmailQuery(a, ctx.now());
      const max = Number.isInteger(a.max) ? a.max : 10;
      const list = await ctx.fetch(`${GMAIL}/gmail/v1/users/me/messages?maxResults=${max}${q ? `&q=${encodeURIComponent(q)}` : ''}`);
      const ids = (Array.isArray(list?.messages) ? list.messages : []).map((m: any) => String(m?.id ?? '')).filter((id: string) => /^[A-Za-z0-9_-]+$/.test(id)).slice(0, max);
      const messages = await Promise.all(ids.map((id: string) => ctx.fetch(
        `${GMAIL}/gmail/v1/users/me/messages/${id}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
      )));
      return { count: messages.length, more: !!list?.nextPageToken, messages: messages.map(gmailSummary) };
    },
  },
  {
    id: 'read_message', method: 'GET', path: '/gmail/v1/users/me/messages/{id}', summary: 'Open a message',
    description: 'Reads one Gmail message in full (its text), by the id list_messages gave.', cls: 'read', reason: READ_REASON,
    input: READ_INPUT(GMAIL_ID),
    request: (a) => ({ method: 'GET', url: `${GMAIL}/gmail/v1/users/me/messages/${encodeURIComponent(a.id)}?format=full` }),
    shape: (m) => ({ ...gmailSummary(m), to: header(m?.payload, 'To'), text: clip(gmailBody(m?.payload), BODY_CHARS) }),
  },
];

const outlookOps: OfficialOp[] = [
  {
    id: 'get_profile', method: 'GET', path: '/v1.0/me', summary: 'Your email address',
    description: 'Reads which Outlook or Microsoft 365 address this connection is signed in as.', cls: 'read', reason: 'Reads the address.',
    input: obj({}), request: () => ({ method: 'GET', url: `${GRAPH}/v1.0/me?$select=mail,userPrincipalName,displayName` }),
    shape: (a) => ({ email: a?.mail ?? a?.userPrincipalName ?? null, name: a?.displayName ?? null }),
  },
  {
    id: 'create_draft', method: 'POST', path: '/v1.0/me/messages', summary: 'Save a draft',
    description: 'Saves a plain-text email as a draft in Outlook. It is not sent.', cls: 'write', reason: DRAFT_REASON,
    input: DRAFT_INPUT,
    request: (a) => ({ method: 'POST', url: `${GRAPH}/v1.0/me/messages`, body: graphMessage(draftOf(a)) }),
    shape: (a) => ({ draft: a?.id ?? null, saved: true, sent: false }),
  },
  {
    id: 'list_messages', method: 'GET', path: '/v1.0/me/mailFolders/inbox/messages', summary: 'Read messages',
    description: "Lists the newest emails in the Outlook inbox (sender, subject, date and a short preview), optionally only " +
      "recent or unread ones or ones matching words. For today's mail use since_hours 24.", cls: 'read', reason: READ_REASON,
    input: LIST_INPUT,
    request: (a, ctx) => ({ method: 'GET', url: outlookListUrl(a, ctx.now()), headers: { ConsistencyLevel: 'eventual' } }),
    shape: (a) => {
      const list = Array.isArray(a?.value) ? a.value : [];
      return { count: list.length, more: !!a?.['@odata.nextLink'], messages: list.map(outlookSummary) };
    },
  },
  {
    id: 'read_message', method: 'GET', path: '/v1.0/me/messages/{id}', summary: 'Open a message',
    description: 'Reads one Outlook message in full (its text), by the id list_messages gave.', cls: 'read', reason: READ_REASON,
    input: READ_INPUT(GRAPH_ID),
    request: (a) => ({
      method: 'GET',
      url: `${GRAPH}/v1.0/me/messages/${encodeURIComponent(a.id)}?$select=id,subject,from,toRecipients,receivedDateTime,isRead,body`,
      headers: { Prefer: 'outlook.body-content-type="text"' },
    }),
    shape: (m) => ({
      ...outlookSummary(m),
      to: (Array.isArray(m?.toRecipients) ? m.toRecipients : []).map((r: any) => r?.emailAddress?.address).filter(Boolean).join(', ') || null,
      text: clip(m?.body?.contentType === 'html' ? htmlText(String(m?.body?.content ?? '')) : String(m?.body?.content ?? '').trim(), BODY_CHARS),
    }),
  },
];

const outlookSummary = (m: any) => ({
  id: m?.id ?? null,
  from: m?.from?.emailAddress ? `${m.from.emailAddress.name ?? ''} <${m.from.emailAddress.address ?? ''}>`.trim() : null,
  subject: m?.subject ?? null,
  date: m?.receivedDateTime ?? null,
  unread: typeof m?.isRead === 'boolean' ? !m.isRead : null,
  snippet: typeof m?.bodyPreview === 'string' ? clip(m.bodyPreview, 300) : null,
});

/** Graph can't sort a search, so words are searched and the rest filtered and sorted by date. */
export function outlookListUrl(a: Record<string, any>, now: Date): string {
  const max = Number.isInteger(a.max) ? a.max : 10;
  const u = new URL(`${GRAPH}/v1.0/me/mailFolders/inbox/messages`);
  u.searchParams.set('$top', String(max));
  u.searchParams.set('$select', 'id,subject,from,receivedDateTime,bodyPreview,isRead');
  const filters: string[] = [];
  if (Number.isInteger(a.since_hours)) filters.push(`receivedDateTime ge ${new Date(now.getTime() - a.since_hours * 3600_000).toISOString().replace(/\.\d{3}Z$/, 'Z')}`);
  if (a.unread_only === true) filters.push('isRead eq false');
  const words = typeof a.query === 'string' ? a.query.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim() : '';
  if (words) {
    u.searchParams.set('$search', `"${words}"`);
  } else {
    if (filters.length) u.searchParams.set('$filter', filters.join(' and '));
    u.searchParams.set('$orderby', 'receivedDateTime desc');
  }
  return u.toString();
}

export const GMAIL_PROVIDER: OfficialProvider = {
  id: 'gmail',
  title: 'Gmail',
  description: 'Reads your mail when you ask, saves drafts, and sends an application email from a task only after you approve that exact email.',
  base: GMAIL,
  hosts: (h) => h === 'gmail.googleapis.com',
  auth: 'oauth2',
  oauth: {
    authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scopes: [
      { name: 'https://www.googleapis.com/auth/gmail.compose', description: 'Write drafts and send emails you approve' },
      { name: 'https://www.googleapis.com/auth/gmail.readonly', description: 'Read your mail when you ask', ops: ['list_messages', 'read_message'] },
    ],
    // Google gives a refresh token only for offline access, and again only when asked for consent.
    params: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
  },
  keyHelp: 'Sign in with Google. ARO asks to write drafts and send emails you approve, and to read your mail only if you switch on Read messages.',
  ops: gmailOps,
};

export const OUTLOOK_PROVIDER: OfficialProvider = {
  id: 'outlook',
  title: 'Outlook',
  description: 'Outlook and Microsoft 365: reads your mail when you ask, saves drafts, and sends an application email from a task only after you approve that exact email.',
  base: GRAPH,
  hosts: (h) => h === 'graph.microsoft.com',
  auth: 'oauth2',
  oauth: {
    authorizationUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scopes: [
      { name: 'offline_access', description: 'Stay signed in' },
      { name: 'User.Read', description: 'Your name and address' },
      { name: 'Mail.ReadWrite', description: 'Read your mail when you ask, and write drafts' },
      { name: 'Mail.Send', description: 'Send emails you approve' },
    ],
    params: { prompt: 'select_account' },
  },
  keyHelp: 'Sign in with Microsoft. ARO asks to read your mail when you ask, write drafts, and send emails you approve.',
  ops: outlookOps,
};

/** The providers an application task can send through. */
export const EMAIL_PROVIDERS = [GMAIL_PROVIDER, OUTLOOK_PROVIDER];
export const isEmailProvider = (id: unknown) => id === 'gmail' || id === 'outlook';
