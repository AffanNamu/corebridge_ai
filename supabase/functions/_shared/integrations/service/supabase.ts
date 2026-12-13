// The user's own Supabase projects, through the Management API (api.supabase.com) with their personal access token
// (docs/SERVICE_CONNECTIONS.md). ARO reads with the read-only SQL endpoint, and changes the database or auth settings
// only after the user approved the exact SQL or settings.

import { kindFromStatus, ProviderError } from '../errors.ts';
import type { CapabilityReport } from '../types.ts';

export const SUPABASE_API = 'https://api.supabase.com';
/** A project reference (the xxxx in xxxx.supabase.co). */
export const PROJECT_REF = /^[a-z0-9]{10,40}$/;

export interface ServiceProject {
  id: string;
  name: string;
  region?: string;
  status?: string;
}

export interface ServiceViewer {
  login: string;
  id: string;
  scopes: string[];
}

export class SupabaseError extends ProviderError {
  constructor(message: string, status: number) {
    super(message, {
      provider: 'supabase',
      kind: kindFromStatus(status),
      status,
      fix: status === 401
        ? 'The Supabase access token is invalid or was revoked. Connect Supabase again with a new token.'
        : status === 403
        ? 'This token\'s account has no access to that project. Use a token from an account that is a member of it.'
        : undefined,
    });
  }
}

/** Auth settings that hold secrets: never shown to the model and never changed by ARO (set them in the dashboard). */
export const SECRET_SETTING = /(secret|pass|password|token|_key$|api_key|private|_sid$|signing)/i;

export class SupabaseService {
  readonly provider = 'supabase';
  constructor(private readonly token: string, private readonly fetchImpl: typeof fetch = fetch) {}

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    let res: Response;
    try {
      res = await this.fetchImpl(`${SUPABASE_API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.token}`,
          Accept: 'application/json',
          'User-Agent': 'aro-ai-agent',
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
      });
    } catch {
      throw new SupabaseError("ARO couldn't reach Supabase. Try again shortly.", 0);
    }
    const text = await res.text().catch(() => '');
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = null;
    }
    if (!res.ok) {
      const raw = typeof data?.message === 'string' ? data.message : typeof data?.error === 'string' ? data.error : text.slice(0, 300);
      const message = raw.replace(/^Failed to run sql query:\s*/i, '').trim() || `Supabase answered ${res.status}.`;
      throw new SupabaseError(res.status === 401 ? 'Supabase refused the access token.' : message.slice(0, 1_500), res.status);
    }
    return data;
  }

  /** Who the token belongs to: its organizations (a token covers every project in them). */
  async viewer(): Promise<ServiceViewer> {
    const orgs = await this.request('GET', '/v1/organizations') as { id: string; name: string }[];
    if (!Array.isArray(orgs)) throw new SupabaseError('Supabase sent an unexpected answer.', 502);
    const ids = orgs.map((o) => String(o.id)).sort();
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ids.join(','))));
    return {
      login: orgs.map((o) => o.name).join(', ').slice(0, 200) || 'Supabase account',
      id: [...digest.slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join(''),
      scopes: ['projects'],
    };
  }

  capabilities(): CapabilityReport {
    return {
      'db.read': { status: 'yes' },
      'db.write': { status: 'yes' },
      'settings.write': { status: 'yes' },
    };
  }

  async projects(): Promise<ServiceProject[]> {
    const list = await this.request('GET', '/v1/projects') as any[];
    return (Array.isArray(list) ? list : []).slice(0, 100).map((p) => ({
      id: String(p.id ?? p.ref), name: String(p.name ?? ''), region: p.region, status: p.status,
    }));
  }

  /** Runs SQL. `readOnly` uses the endpoint that refuses any change. Rows come back as JSON. */
  async query(ref: string, sql: string, readOnly: boolean): Promise<unknown[]> {
    if (!PROJECT_REF.test(ref)) throw new SupabaseError('That is not a Supabase project reference.', 400);
    const out = await this.request('POST', `/v1/projects/${ref}/database/query${readOnly ? '/read-only' : ''}`, { query: sql });
    return Array.isArray(out) ? out : [];
  }

  /** Auth settings, with every secret left out. */
  async authSettings(ref: string): Promise<Record<string, unknown>> {
    if (!PROJECT_REF.test(ref)) throw new SupabaseError('That is not a Supabase project reference.', 400);
    const all = (await this.request('GET', `/v1/projects/${ref}/config/auth`) ?? {}) as Record<string, unknown>;
    return Object.fromEntries(Object.entries(all).filter(([k]) => !SECRET_SETTING.test(k)));
  }

  async updateAuthSettings(ref: string, patch: Record<string, unknown>): Promise<void> {
    if (!PROJECT_REF.test(ref)) throw new SupabaseError('That is not a Supabase project reference.', 400);
    const secret = Object.keys(patch).filter((k) => SECRET_SETTING.test(k));
    if (secret.length) throw new SupabaseError(`ARO doesn't set secrets (${secret.join(', ')}). Set them in the Supabase dashboard.`, 400);
    await this.request('PATCH', `/v1/projects/${ref}/config/auth`, patch);
  }
}
