// One error type for every code host and deploy platform (docs/DEVELOPER_PLATFORM_INTEGRATIONS.md, 3.8).
// Each adapter maps its own HTTP answers to these kinds, so the agent, background jobs and the app handle every
// provider the same way, and the user always gets plain words plus what they can do about it.

export type ProviderErrorKind =
  | 'auth' // the credential is invalid, expired or revoked
  | 'forbidden' // valid credential, but not allowed (role, scope, protected branch, policy)
  | 'not_found' // doesn't exist, or the credential can't see it
  | 'conflict' // the state moved (branch head changed, name taken, empty repository)
  | 'rate_limited' // too many requests: wait and retry
  | 'unsupported' // the platform or this account can't do this at all
  | 'invalid' // the request itself is wrong
  | 'unavailable' // the platform is down or unreachable: retry later
  | 'quota'; // a plan or billing limit

export class ProviderError extends Error {
  readonly provider: string;
  readonly kind: ProviderErrorKind;
  readonly status?: number;
  readonly retryAfterSeconds?: number;
  /** What the user can do about it, in plain words. */
  readonly fix?: string;

  constructor(
    message: string,
    opts: { provider: string; kind?: ProviderErrorKind; status?: number; retryAfterSeconds?: number; fix?: string },
  ) {
    super(message);
    this.name = 'ProviderError';
    this.provider = opts.provider;
    this.status = opts.status;
    this.kind = opts.kind ?? kindFromStatus(opts.status);
    this.retryAfterSeconds = opts.retryAfterSeconds;
    this.fix = opts.fix;
  }

  /** Worth trying again later without changing anything. */
  get transient(): boolean {
    return this.kind === 'rate_limited' || this.kind === 'unavailable';
  }
}

/** The usual meaning of an HTTP status. Adapters refine it where their platform differs. */
export function kindFromStatus(status: number | undefined): ProviderErrorKind {
  if (status === undefined || status === 0) return 'unavailable';
  if (status === 401) return 'auth';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409 || status === 422) return 'conflict';
  if (status === 429) return 'rate_limited';
  if (status === 402) return 'quota';
  if (status === 501) return 'unsupported';
  if (status >= 500) return 'unavailable';
  return 'invalid';
}

/** Hides every credential in a text (error messages, logs) before it is saved or shown. */
export function redact(text: string, secrets: (string | undefined | null)[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 8) out = out.split(s).join('[hidden]');
  return out;
}
