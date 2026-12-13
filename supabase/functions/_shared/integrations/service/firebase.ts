// The user's own Firebase project: security rules for Cloud Firestore and Cloud Storage, through the Firebase Rules
// API with a service account key the user made for ARO (docs/SERVICE_CONNECTIONS.md). Every release is compiled by
// Firebase first, shown to the user as a diff against what is live, and only published after they approve. The
// ruleset that was live before is kept by Firebase, so a release can be rolled back.

import { kindFromStatus, ProviderError } from '../errors.ts';
import type { CapabilityReport } from '../types.ts';
import type { ServiceViewer } from './supabase.ts';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const RULES_API = 'https://firebaserules.googleapis.com/v1';
const SCOPES = 'https://www.googleapis.com/auth/firebase https://www.googleapis.com/auth/cloud-platform';
export const FIREBASE_PROJECT = /^[a-z][a-z0-9-]{4,29}$/;
const DATABASE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const BUCKET = /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/;
export const MAX_RULES_CHARS = 256_000;

export class FirebaseError extends ProviderError {
  constructor(message: string, status: number) {
    super(message, {
      provider: 'firebase',
      kind: kindFromStatus(status),
      status,
      fix: status === 401
        ? 'The service account key was deleted or disabled. Make a new key and connect Firebase again.'
        : status === 403
        ? 'Give the service account the Firebase Rules Admin role (Google Cloud console → IAM), or use the Firebase Admin SDK service account.'
        : undefined,
    });
  }
}

/** The parts of a service account key ARO keeps (the rest of the file isn't needed). */
export interface ServiceAccountKey {
  project_id: string;
  client_email: string;
  private_key: string;
  private_key_id?: string;
}

/** Reads a pasted service account JSON file. Returns the key, or what's wrong with it. */
export function parseServiceAccount(raw: string): ServiceAccountKey | string {
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {
    return 'Paste the whole service account key file (JSON).';
  }
  if (data?.type !== 'service_account') return 'That is not a service account key. In Firebase: Project settings → Service accounts → Generate new private key.';
  const project = String(data.project_id ?? '');
  const email = String(data.client_email ?? '');
  const key = String(data.private_key ?? '');
  if (!FIREBASE_PROJECT.test(project)) return 'The key has no valid project_id.';
  if (!/^[a-z0-9-]{1,100}@[a-z0-9-]{1,100}\.iam\.gserviceaccount\.com$/.test(email)) return 'The key has no valid client_email.';
  if (!/-----BEGIN PRIVATE KEY-----[\s\S]+-----END PRIVATE KEY-----/.test(key) || key.length > 8_000) return 'The key has no valid private_key.';
  return {
    project_id: project, client_email: email, private_key: key,
    ...(typeof data.private_key_id === 'string' && /^[a-f0-9]{1,100}$/.test(data.private_key_id) ? { private_key_id: data.private_key_id } : {}),
  };
}

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlText = (s: string) => b64url(new TextEncoder().encode(s));

function pemToDer(pem: string): ArrayBuffer {
  const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, '').replace(/\s+/g, '');
  return Uint8Array.from(atob(body), (c) => c.charCodeAt(0)).buffer as ArrayBuffer;
}

/** Which rules: Cloud Firestore (a database) or Cloud Storage (a bucket). */
export interface RulesTarget {
  service: 'firestore' | 'storage';
  /** Firestore database id; "(default)" when left out. */
  database?: string;
  /** Storage bucket name. */
  bucket?: string;
}

/** The release that serves a target's rules, e.g. cloud.firestore or firebase.storage/my-app.appspot.com. */
export function releaseId(t: RulesTarget): string {
  if (t.service === 'firestore') {
    const db = t.database && t.database !== '(default)' ? t.database : '';
    if (db && !DATABASE.test(db)) throw new FirebaseError('That is not a Firestore database id.', 400);
    return db ? `cloud.firestore/${db}` : 'cloud.firestore';
  }
  if (!t.bucket || !BUCKET.test(t.bucket)) throw new FirebaseError('Name the Storage bucket (for example my-app.appspot.com).', 400);
  return `firebase.storage/${t.bucket}`;
}

export const rulesFileName = (t: RulesTarget) => (t.service === 'firestore' ? 'firestore.rules' : 'storage.rules');

export interface RulesIssue {
  severity: string;
  line?: number;
  column?: number;
  description: string;
}

export class FirebaseService {
  readonly provider = 'firebase';
  readonly project: string;
  private token: { value: string; expires: number } | null = null;

  constructor(private readonly key: ServiceAccountKey, private readonly fetchImpl: typeof fetch = fetch, private readonly now = () => Date.now()) {
    this.project = key.project_id;
  }

  /** A short-lived access token for the service account (signed JWT exchanged at Google). */
  private async accessToken(): Promise<string> {
    if (this.token && this.token.expires > this.now() + 60_000) return this.token.value;
    let signingKey: CryptoKey;
    try {
      signingKey = await crypto.subtle.importKey('pkcs8', pemToDer(this.key.private_key), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    } catch {
      throw new FirebaseError("The service account's private key can't be read. Make a new key and connect Firebase again.", 400);
    }
    const iat = Math.floor(this.now() / 1000);
    const header = b64urlText(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(this.key.private_key_id ? { kid: this.key.private_key_id } : {}) }));
    const claims = b64urlText(JSON.stringify({ iss: this.key.client_email, scope: SCOPES, aud: TOKEN_URL, iat, exp: iat + 3600 }));
    const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signingKey, new TextEncoder().encode(`${header}.${claims}`)));
    let res: Response;
    try {
      res = await this.fetchImpl(TOKEN_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${header}.${claims}.${b64url(signature)}` }),
        redirect: 'manual',
      });
    } catch {
      throw new FirebaseError("ARO couldn't reach Google. Try again shortly.", 0);
    }
    const data = await res.json().catch(() => ({})) as { access_token?: string; expires_in?: number };
    if (!res.ok || !data.access_token) {
      throw new FirebaseError('Google refused the service account key (it may have been deleted or disabled).', res.status >= 500 ? res.status : 401);
    }
    this.token = { value: data.access_token, expires: this.now() + Math.min(data.expires_in ?? 3600, 3600) * 1000 };
    return data.access_token;
  }

  private async request(method: string, path: string, body?: unknown): Promise<any> {
    const token = await this.accessToken();
    let res: Response;
    try {
      res = await this.fetchImpl(`${RULES_API}/${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
      });
    } catch {
      throw new FirebaseError("ARO couldn't reach Firebase. Try again shortly.", 0);
    }
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const message = String(data?.error?.message ?? `Firebase answered ${res.status}.`).slice(0, 1_000);
      throw new FirebaseError(
        res.status === 403 ? `The service account isn't allowed to manage rules in ${this.project}: ${message}` : message,
        res.status,
      );
    }
    return data;
  }

  private get base(): string {
    return `projects/${this.project}`;
  }

  /** Checks the key works and can see this project's rules. */
  async viewer(): Promise<ServiceViewer> {
    await this.request('GET', `${this.base}/releases?pageSize=1`);
    return { login: `${this.key.client_email.split('@')[0]} · ${this.project}`, id: `${this.project}:${this.key.client_email}`.slice(0, 200), scopes: ['rules'] };
  }

  capabilities(): CapabilityReport {
    return { 'rules.read': { status: 'yes' }, 'rules.deploy': { status: 'yes' } };
  }

  /** Every release in the project (which databases and buckets have rules). */
  async releases(): Promise<{ id: string; ruleset: string }[]> {
    const out = await this.request('GET', `${this.base}/releases?pageSize=100`);
    const prefix = `${this.base}/releases/`;
    return ((out?.releases ?? []) as { name: string; rulesetName: string }[])
      .filter((r) => r.name?.startsWith(prefix))
      .map((r) => ({ id: r.name.slice(prefix.length), ruleset: r.rulesetName }));
  }

  /** The live rules for a target, or null when it has none yet. */
  async liveRules(t: RulesTarget): Promise<{ ruleset: string; source: string } | null> {
    let release: any;
    try {
      release = await this.request('GET', `${this.base}/releases/${releaseId(t)}`);
    } catch (err) {
      if (err instanceof FirebaseError && err.kind === 'not_found') return null;
      throw err;
    }
    const ruleset = String(release?.rulesetName ?? '');
    if (!ruleset.startsWith(`${this.base}/rulesets/`)) return null;
    return { ruleset, source: await this.rulesetSource(ruleset) };
  }

  async rulesetSource(ruleset: string): Promise<string> {
    if (!new RegExp(`^${this.base}/rulesets/[A-Za-z0-9-]{1,100}$`).test(ruleset)) throw new FirebaseError('That is not a ruleset of this project.', 400);
    const out = await this.request('GET', ruleset);
    const files = (out?.source?.files ?? []) as { name: string; content: string }[];
    return files.map((f) => f.content).join('\n');
  }

  /** Firebase's own compile check. Errors mean the rules would be rejected. */
  async test(t: RulesTarget, source: string): Promise<RulesIssue[]> {
    const out = await this.request('POST', `${this.base}:test`, { source: { files: [{ name: rulesFileName(t), content: source }] } });
    return ((out?.issues ?? []) as any[]).map((i) => ({
      severity: String(i.severity ?? 'ERROR'), line: i.sourcePosition?.line, column: i.sourcePosition?.column,
      description: String(i.description ?? '').slice(0, 500),
    }));
  }

  /** Publishes rules: a new ruleset, then the release points at it. Returns the new and the previous ruleset. */
  async release(t: RulesTarget, source: string): Promise<{ ruleset: string; previous: string | null }> {
    const created = await this.request('POST', `${this.base}/rulesets`, { source: { files: [{ name: rulesFileName(t), content: source }] } });
    const ruleset = String(created?.name ?? '');
    if (!ruleset) throw new FirebaseError('Firebase did not save the rules.', 502);
    return { ruleset, previous: await this.point(t, ruleset) };
  }

  /** Points a target at an existing ruleset (a rollback). Returns the ruleset it replaced. */
  async point(t: RulesTarget, ruleset: string): Promise<string | null> {
    const id = releaseId(t);
    const name = `${this.base}/releases/${id}`;
    const live = await this.request('GET', name).catch((err) => {
      if (err instanceof FirebaseError && err.kind === 'not_found') return null;
      throw err;
    });
    if (live) await this.request('PATCH', name, { release: { name, rulesetName: ruleset } });
    else await this.request('POST', `${this.base}/releases`, { name, rulesetName: ruleset });
    return live?.rulesetName ?? null;
  }
}
