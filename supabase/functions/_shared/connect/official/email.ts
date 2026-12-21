// Gmail and Outlook as official connectors (stage 9, docs/ARO_SKILLS_PLATFORM.md section 9.6). The user signs in with
// OAuth: ARO's own app when its secrets are set (official/oauth_apps.ts), else an app of their own.
//
// In chats they only read which address they are signed in as and save drafts. Nothing is ever sent from a chat:
// sending is Level 3 and happens only inside an application task, which shows the whole email and asks every time
// (_shared/email/send.ts).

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
];

export const GMAIL_PROVIDER: OfficialProvider = {
  id: 'gmail',
  title: 'Gmail',
  description: 'Saves drafts, and sends an application email from a task only after you approve that exact email.',
  base: GMAIL,
  hosts: (h) => h === 'gmail.googleapis.com',
  auth: 'oauth2',
  oauth: {
    authorizationUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scopes: [{ name: 'https://www.googleapis.com/auth/gmail.compose', description: 'Write drafts and send emails you approve' }],
    // Google gives a refresh token only for offline access, and again only when asked for consent.
    params: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
  },
  keyHelp: 'Sign in with Google. ARO asks only to write drafts and send emails you approve; it does not read your mail.',
  ops: gmailOps,
};

export const OUTLOOK_PROVIDER: OfficialProvider = {
  id: 'outlook',
  title: 'Outlook',
  description: 'Outlook and Microsoft 365: saves drafts, and sends an application email from a task only after you approve that exact email.',
  base: GRAPH,
  hosts: (h) => h === 'graph.microsoft.com',
  auth: 'oauth2',
  oauth: {
    authorizationUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    tokenUrl: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scopes: [
      { name: 'offline_access', description: 'Stay signed in' },
      { name: 'User.Read', description: 'Your name and address' },
      { name: 'Mail.ReadWrite', description: 'Write drafts' },
      { name: 'Mail.Send', description: 'Send emails you approve' },
    ],
    params: { prompt: 'select_account' },
  },
  keyHelp: 'Sign in with Microsoft. ARO asks to write drafts and send emails you approve.',
  ops: outlookOps,
};

/** The providers an application task can send through. */
export const EMAIL_PROVIDERS = [GMAIL_PROVIDER, OUTLOOK_PROVIDER];
export const isEmailProvider = (id: unknown) => id === 'gmail' || id === 'outlook';
