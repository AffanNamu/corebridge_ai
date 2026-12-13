// ARO's own GitHub App (docs/GITHUB_APP.md): one-tap "Connect GitHub". The user taps Connect, GitHub asks them which
// repositories ARO may use and to allow it, and they come back connected. No token to make or paste, and no workflow
// file in their repositories: @aro mentions arrive as webhooks (aro-github).
//
// The app is registered once by whoever runs ARO, from a manifest (one click on GitHub), and its credentials are kept
// as Supabase secrets: GITHUB_APP_ID, GITHUB_APP_SLUG, GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET,
// GITHUB_APP_PRIVATE_KEY, GITHUB_APP_WEBHOOK_SECRET.
//
// A user's connection holds a user access token (ghu_…) and its refresh token (ghr_…): ARO acts as the user, only on
// the repositories they gave the app, with the app's permissions. Tokens are refreshed on the server when they are
// about to expire.

import { ProviderError } from './errors.ts';

export interface GitHubAppConfig {
  appId: string;
  slug: string;
  clientId: string;
  clientSecret: string;
  /** PKCS#1 or PKCS#8 PEM. */
  privateKey: string;
  webhookSecret: string;
}

/** The app's settings, or null when it isn't set up yet (then GitHub falls back to pasting a token). */
export function githubAppConfig(env: (name: string) => string | undefined): GitHubAppConfig | null {
  const get = (n: string) => (env(n) ?? '').trim();
  const cfg = {
    appId: get('GITHUB_APP_ID'),
    slug: get('GITHUB_APP_SLUG'),
    clientId: get('GITHUB_APP_CLIENT_ID'),
    clientSecret: get('GITHUB_APP_CLIENT_SECRET'),
    privateKey: normalizePem(get('GITHUB_APP_PRIVATE_KEY')),
    webhookSecret: get('GITHUB_APP_WEBHOOK_SECRET'),
  };
  if (!/^\d{1,12}$/.test(cfg.appId) || !/^[a-z0-9-]{1,100}$/.test(cfg.slug) || !cfg.clientId || !cfg.clientSecret) return null;
  return cfg;
}

/** A key pasted with literal "\n", or base64 of the whole PEM, becomes a normal PEM. */
export function normalizePem(raw: string): string {
  let s = raw.trim();
  if (!s) return '';
  if (!s.includes('-----BEGIN')) {
    try {
      s = atob(s.replace(/\s+/g, ''));
    } catch {
      return '';
    }
  }
  return s.replace(/\\n/g, '\n');
}

/** Where GitHub sends people and events back to: the aro-connect and aro-github functions. */
export function functionsBase(env: (name: string) => string | undefined): string {
  return (env('ARO_PUBLIC_FUNCTIONS_URL') || `${(env('SUPABASE_URL') ?? '').replace(/\/+$/, '')}/functions/v1`).replace(/\/+$/, '');
}

export const CALLBACK_PATH = '/aro-connect/github/callback';

/** What the app may do. The user sees these on GitHub before they allow it, and picks the repositories. */
export const APP_PERMISSIONS = {
  contents: 'write', // read code, push ARO's branch
  pull_requests: 'write', // open and merge pull requests
  issues: 'write', // answer @aro in issues
  administration: 'write', // create repositories for the user
  workflows: 'write', // commits that touch .github/workflows (only with the user's approval)
  checks: 'read',
  statuses: 'read',
  actions: 'read', // CI results and logs
  metadata: 'read',
} as const;

export const APP_EVENTS = ['issue_comment', 'issues', 'pull_request_review', 'pull_request_review_comment'];

/** The manifest GitHub creates the app from (https://docs.github.com/apps/sharing-github-apps/registering-a-github-app-from-a-manifest). */
export function appManifest(env: (name: string) => string | undefined, name: string) {
  const base = functionsBase(env);
  return {
    name,
    url: env('ARO_WEB_URL') || 'https://github.com/AffanNamu/corebridge_ai',
    description: 'ARO AI works in your repositories: it reads the code, pushes to its own branch, opens pull requests, and answers @aro.',
    hook_attributes: { url: `${base}/aro-github`, active: true },
    redirect_url: `${base}/aro-connect/github/app-created`,
    callback_urls: [`${base}${CALLBACK_PATH}`],
    public: true,
    request_oauth_on_install: true,
    default_permissions: APP_PERMISSIONS,
    default_events: APP_EVENTS,
  };
}

// ------------------------------------------------------------------ the user's tokens

/** What a GitHub App connection keeps (sealed). Times are epoch ms; null = doesn't expire. */
export interface AppCredential {
  v: 1;
  type: 'github_app';
  access: string;
  refresh: string | null;
  expiresAt: number | null;
  refreshExpiresAt: number | null;
}

export function parseAppCredential(raw: string): AppCredential | null {
  if (!raw.startsWith('{')) return null;
  try {
    const c = JSON.parse(raw);
    return c?.type === 'github_app' && typeof c.access === 'string' ? c as AppCredential : null;
  } catch {
    return null;
  }
}

function credentialFrom(data: any, now: number): AppCredential {
  return {
    v: 1,
    type: 'github_app',
    access: String(data.access_token),
    refresh: typeof data.refresh_token === 'string' ? data.refresh_token : null,
    expiresAt: Number(data.expires_in) > 0 ? now + Number(data.expires_in) * 1000 : null,
    refreshExpiresAt: Number(data.refresh_token_expires_in) > 0 ? now + Number(data.refresh_token_expires_in) * 1000 : null,
  };
}

async function tokenRequest(cfg: GitHubAppConfig, params: Record<string, string>, fetchImpl: typeof fetch, now: number): Promise<AppCredential> {
  let res: Response;
  try {
    res = await fetchImpl('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: { Accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded', 'User-Agent': 'aro-ai-agent' },
      body: new URLSearchParams({ client_id: cfg.clientId, client_secret: cfg.clientSecret, ...params }),
      redirect: 'manual',
    });
  } catch {
    throw new ProviderError("ARO couldn't reach GitHub. Try again shortly.", { provider: 'github', kind: 'unavailable' });
  }
  const data = await res.json().catch(() => ({})) as Record<string, unknown>;
  if (!res.ok || typeof data.access_token !== 'string') {
    const code = String(data.error ?? res.status);
    const expired = code === 'bad_verification_code' || code === 'bad_refresh_token' || code === 'incorrect_client_credentials';
    throw new ProviderError(
      code === 'bad_refresh_token' ? 'GitHub no longer accepts ARO\'s access. Connect GitHub again.' : code === 'bad_verification_code' ? 'That GitHub sign-in expired. Tap Connect again.' : `GitHub refused the sign-in (${code}).`,
      { provider: 'github', kind: expired ? 'auth' : res.status >= 500 ? 'unavailable' : 'invalid', status: res.status },
    );
  }
  return credentialFrom(data, now);
}

/** The code GitHub sends back after the user allowed ARO, exchanged for their tokens. */
export function exchangeCode(cfg: GitHubAppConfig, code: string, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<AppCredential> {
  return tokenRequest(cfg, { code }, fetchImpl, now);
}

export function refreshCredential(cfg: GitHubAppConfig, c: AppCredential, fetchImpl: typeof fetch = fetch, now = Date.now()): Promise<AppCredential> {
  if (!c.refresh) throw new ProviderError('GitHub access ended. Connect GitHub again.', { provider: 'github', kind: 'auth' });
  return tokenRequest(cfg, { grant_type: 'refresh_token', refresh_token: c.refresh }, fetchImpl, now);
}

/** Refresh when less than this is left. */
export const REFRESH_MARGIN_MS = 10 * 60_000;
export const needsRefresh = (c: AppCredential, now = Date.now()) => c.expiresAt !== null && c.expiresAt - now < REFRESH_MARGIN_MS;

/** Where the user installed the app (their account, organisations), with the user's token. */
export async function userInstallations(token: string, fetchImpl: typeof fetch = fetch): Promise<{ id: number; account: string; accountId: number; all: boolean }[]> {
  const res = await fetchImpl('https://api.github.com/user/installations?per_page=100', {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'aro-ai-agent' },
  });
  if (!res.ok) throw new ProviderError(`GitHub answered ${res.status} for the app's installations.`, { provider: 'github', status: res.status });
  const data = await res.json() as { installations?: any[] };
  return (data.installations ?? []).map((i) => ({
    id: Number(i.id), account: String(i.account?.login ?? ''), accountId: Number(i.account?.id ?? 0), all: i.repository_selection === 'all',
  }));
}

// ------------------------------------------------------------------ acting as the app (webhooks)

/** A PKCS#1 RSA key (what GitHub gives) wrapped as PKCS#8 (what WebCrypto reads). */
export function pkcs8Der(pem: string): ArrayBuffer {
  const body = Uint8Array.from(atob(pem.replace(/-----(BEGIN|END) [A-Z ]+-----/g, '').replace(/\s+/g, '')), (c) => c.charCodeAt(0));
  if (pem.includes('BEGIN PRIVATE KEY')) return body.buffer as ArrayBuffer;
  const len = (n: number) => (n < 128 ? [n] : n < 256 ? [0x81, n] : n < 65536 ? [0x82, n >> 8, n & 255] : [0x83, n >> 16, (n >> 8) & 255, n & 255]);
  const algorithm = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  const octet = [0x04, ...len(body.length)];
  const inner = [0x02, 0x01, 0x00, ...algorithm, ...octet];
  const out = new Uint8Array([0x30, ...len(inner.length + body.length), ...inner, ...body]);
  return out.buffer as ArrayBuffer;
}

const b64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** A 9-minute JWT signed with the app's private key. */
export async function appJwt(cfg: GitHubAppConfig, now = Date.now()): Promise<string> {
  const key = await crypto.subtle.importKey('pkcs8', pkcs8Der(cfg.privateKey), { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const iat = Math.floor(now / 1000) - 60;
  const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = `${enc({ alg: 'RS256', typ: 'JWT' })}.${enc({ iat, exp: iat + 540, iss: cfg.appId })}`;
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned)));
  return `${unsigned}.${b64url(sig)}`;
}

/** A one-hour token for one installation, limited to one repository. */
export async function installationToken(cfg: GitHubAppConfig, installationId: number, repo: string | null, fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await fetchImpl(`https://api.github.com/app/installations/${installationId}/access_tokens`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${await appJwt(cfg)}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'aro-ai-agent',
      'content-type': 'application/json',
    },
    body: JSON.stringify(repo ? { repositories: [repo] } : {}),
  });
  const data = await res.json().catch(() => ({})) as { token?: string; message?: string };
  if (!res.ok || !data.token) throw new ProviderError(`GitHub didn't give ARO access to that repository (${data.message ?? res.status}).`, { provider: 'github', status: res.status });
  return data.token;
}

/** Checks a webhook's X-Hub-Signature-256 against the app's webhook secret. */
export async function verifyWebhook(secret: string, body: string, signature: string | null): Promise<boolean> {
  if (!secret || !signature?.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body)));
  const want = [...mac].map((b) => b.toString(16).padStart(2, '0')).join('');
  const got = signature.slice(7);
  if (got.length !== want.length) return false;
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ got.charCodeAt(i);
  return diff === 0;
}
