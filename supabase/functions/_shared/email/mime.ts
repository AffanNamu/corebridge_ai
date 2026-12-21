// Email messages ARO writes (stage 9): checked addresses, no header injection, plain text bodies, and attachments from
// the user's Library. Used for Gmail (an RFC 5322 message, base64url) and Outlook (Microsoft Graph JSON).

export interface EmailFile {
  name: string;
  type: string;
  bytes: Uint8Array;
}

export interface EmailDraft {
  to: string[];
  cc?: string[];
  subject: string;
  text: string;
  files?: EmailFile[];
}

export const EMAIL_LIMITS = { recipients: 10, subject: 200, text: 20_000, files: 5, bytes: 3_000_000 };

const EMAIL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
export const isEmail = (v: unknown): v is string => typeof v === 'string' && v.length <= 254 && EMAIL.test(v) && !v.includes('..');

/** A checked draft, or the problem in plain words. */
export function checkDraft(raw: { to?: unknown; cc?: unknown; subject?: unknown; text?: unknown }): Omit<EmailDraft, 'files'> | string {
  const list = (v: unknown, what: string): string[] | string => {
    const arr = v === undefined || v === null ? [] : Array.isArray(v) ? v : [v];
    const out: string[] = [];
    for (const x of arr) {
      const e = typeof x === 'string' ? x.trim() : '';
      if (!isEmail(e)) return `${what}: "${String(x).slice(0, 80)}" isn't an email address.`;
      if (!out.some((o) => o.toLowerCase() === e.toLowerCase())) out.push(e);
    }
    return out;
  };
  const to = list(raw.to, 'To');
  if (typeof to === 'string') return to;
  if (!to.length) return 'Say who the email goes to.';
  const cc = list(raw.cc, 'Cc');
  if (typeof cc === 'string') return cc;
  if (to.length + cc.length > EMAIL_LIMITS.recipients) return `At most ${EMAIL_LIMITS.recipients} recipients.`;
  const subject = typeof raw.subject === 'string' ? raw.subject.replace(/\s+/g, ' ').trim() : '';
  if (!subject) return 'The email needs a subject.';
  if (subject.length > EMAIL_LIMITS.subject) return `The subject is too long (at most ${EMAIL_LIMITS.subject} characters).`;
  const text = typeof raw.text === 'string' ? raw.text.replace(/\r\n?/g, '\n').trim() : '';
  if (!text) return 'The email needs some text.';
  if (text.length > EMAIL_LIMITS.text) return `The email is too long (at most ${EMAIL_LIMITS.text} characters).`;
  return { to, ...(cc.length ? { cc } : {}), subject, text };
}

/** Checks the files' count and size. */
export function filesProblem(files: EmailFile[]): string | null {
  if (files.length > EMAIL_LIMITS.files) return `At most ${EMAIL_LIMITS.files} attachments.`;
  const total = files.reduce((n, f) => n + f.bytes.length, 0);
  if (total > EMAIL_LIMITS.bytes) return `The attachments are too large together (${(total / 1e6).toFixed(1)} MB; at most 3 MB).`;
  return null;
}

const B64_CHUNK = 0x8000;
export function base64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += B64_CHUNK) s += String.fromCharCode(...bytes.subarray(i, i + B64_CHUNK));
  return btoa(s);
}
export const base64url = (bytes: Uint8Array) => base64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const wrap76 = (s: string) => s.replace(/.{1,76}/g, '$&\r\n');
const ascii = (s: string) => /^[\x20-\x7e]*$/.test(s);
/** RFC 2047 for a header value with non-ASCII text. */
const headerText = (s: string) => ascii(s) ? s : `=?UTF-8?B?${base64(new TextEncoder().encode(s))}?=`;
/** A file name for Content-Disposition: quoted ASCII, else RFC 2231. */
function fileParam(name: string): string {
  const clean = name.replace(/[\r\n"\\]/g, '_').slice(0, 150) || 'file';
  return ascii(clean) ? `filename="${clean}"` : `filename*=UTF-8''${encodeURIComponent(clean)}`;
}
const mimeType = (t: string) => /^[a-z]+\/[a-z0-9.+-]{1,80}$/i.test(t) ? t : 'application/octet-stream';

/** The message as RFC 5322 text (for Gmail). `from` is left to the provider unless given. */
export function buildMime(d: EmailDraft, opts: { from?: string; boundary?: string; date?: Date } = {}): string {
  const head = [
    ...(opts.from && isEmail(opts.from) ? [`From: ${opts.from}`] : []),
    `To: ${d.to.join(', ')}`,
    ...(d.cc?.length ? [`Cc: ${d.cc.join(', ')}`] : []),
    `Subject: ${headerText(d.subject)}`,
    `Date: ${(opts.date ?? new Date()).toUTCString()}`,
    'MIME-Version: 1.0',
  ];
  const body = wrap76(base64(new TextEncoder().encode(d.text)));
  const textPart = ['Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64', '', body].join('\r\n');
  if (!d.files?.length) return [...head, textPart].join('\r\n');
  const b = opts.boundary ?? `aro-${crypto.randomUUID()}`;
  const parts = [textPart, ...d.files.map((f) => [
    `Content-Type: ${mimeType(f.type)}`, 'Content-Transfer-Encoding: base64', `Content-Disposition: attachment; ${fileParam(f.name)}`, '', wrap76(base64(f.bytes)),
  ].join('\r\n'))];
  return [...head, `Content-Type: multipart/mixed; boundary="${b}"`, '', ...parts.map((p) => `--${b}\r\n${p}`), `--${b}--`, ''].join('\r\n');
}

/** The message as Microsoft Graph wants it. */
export function graphMessage(d: EmailDraft) {
  const people = (list: string[] = []) => list.map((address) => ({ emailAddress: { address } }));
  return {
    subject: d.subject,
    body: { contentType: 'Text', content: d.text },
    toRecipients: people(d.to),
    ...(d.cc?.length ? { ccRecipients: people(d.cc) } : {}),
    ...(d.files?.length
      ? { attachments: d.files.map((f) => ({ '@odata.type': '#microsoft.graph.fileAttachment', name: f.name.slice(0, 150), contentType: mimeType(f.type), contentBytes: base64(f.bytes) })) }
      : {}),
  };
}
