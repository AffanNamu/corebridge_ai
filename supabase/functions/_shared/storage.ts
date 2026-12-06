// Supabase Storage through its REST API with the service-role key: signed
// upload and download links, and deletes. Clients never get storage keys;
// they upload and download only through short-lived signed URLs.

export interface StorageApi {
  /** A one-time upload URL for `bucket/path` (PUT the file body to it). */
  signedUploadUrl(bucket: string, path: string): Promise<string>;
  /** A download URL valid for `expiresIn` seconds. */
  signedDownloadUrl(bucket: string, path: string, expiresIn?: number): Promise<string>;
  remove(bucket: string, paths: string[]): Promise<void>;
  /** Stores bytes at `bucket/path` (server side, overwriting). */
  upload(bucket: string, path: string, body: Uint8Array, contentType: string): Promise<void>;
  /** Reads `bucket/path` (server side). Refuses files larger than `maxBytes`. */
  download(bucket: string, path: string, maxBytes?: number): Promise<{ body: Uint8Array; contentType: string }>;
  /** Files directly inside `prefix/` (not recursive), newest name first. */
  list(bucket: string, prefix: string, limit?: number): Promise<{ name: string }[]>;
}

export class SupabaseStorage implements StorageApi {
  constructor(
    private readonly url: string,
    private readonly serviceKey: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private get base(): string {
    return `${this.url.replace(/\/+$/, '')}/storage/v1`;
  }

  private headers(): Record<string, string> {
    return { apikey: this.serviceKey, Authorization: `Bearer ${this.serviceKey}`, 'content-type': 'application/json' };
  }

  private static encode(path: string): string {
    return path.split('/').map(encodeURIComponent).join('/');
  }

  private async post(route: string, body: unknown): Promise<any> {
    const res = await this.fetchImpl(`${this.base}${route}`, { method: 'POST', headers: this.headers(), body: JSON.stringify(body) });
    const text = await res.text();
    if (!res.ok) throw new Error(`Storage error (${res.status}): ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : {};
  }

  async signedUploadUrl(bucket: string, path: string): Promise<string> {
    const out = await this.post(`/object/upload/sign/${bucket}/${SupabaseStorage.encode(path)}`, {});
    if (typeof out.url !== 'string') throw new Error('Storage did not return an upload link.');
    return `${this.base}${out.url}`;
  }

  async signedDownloadUrl(bucket: string, path: string, expiresIn = 3600): Promise<string> {
    const out = await this.post(`/object/sign/${bucket}/${SupabaseStorage.encode(path)}`, { expiresIn });
    const signed = out.signedURL ?? out.signedUrl;
    if (typeof signed !== 'string') throw new Error('Storage did not return a download link.');
    return `${this.base}${signed}`;
  }

  async upload(bucket: string, path: string, body: Uint8Array, contentType: string): Promise<void> {
    const res = await this.fetchImpl(`${this.base}/object/${bucket}/${SupabaseStorage.encode(path)}`, {
      method: 'POST',
      headers: { apikey: this.serviceKey, Authorization: `Bearer ${this.serviceKey}`, 'content-type': contentType, 'x-upsert': 'true' },
      body: body as BodyInit,
    });
    if (!res.ok) throw new Error(`Storage error (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }

  async download(bucket: string, path: string, maxBytes = 50_000_000): Promise<{ body: Uint8Array; contentType: string }> {
    const res = await this.fetchImpl(`${this.base}/object/${bucket}/${SupabaseStorage.encode(path)}`, {
      headers: { apikey: this.serviceKey, Authorization: `Bearer ${this.serviceKey}` },
    });
    if (!res.ok) throw new Error(res.status === 400 || res.status === 404 ? 'The file was not found.' : `Storage error (${res.status}).`);
    const declared = Number(res.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > maxBytes) {
      await res.body?.cancel();
      throw new Error(`The file is larger than ${Math.round(maxBytes / 1_000_000)} MB.`);
    }
    const body = new Uint8Array(await res.arrayBuffer());
    if (body.length > maxBytes) throw new Error(`The file is larger than ${Math.round(maxBytes / 1_000_000)} MB.`);
    return { body, contentType: res.headers.get('content-type') ?? 'application/octet-stream' };
  }

  async list(bucket: string, prefix: string, limit = 100): Promise<{ name: string }[]> {
    const out = await this.post(`/object/list/${bucket}`, { prefix, limit, offset: 0, sortBy: { column: 'name', order: 'desc' } });
    return Array.isArray(out) ? out.filter((o) => typeof o?.name === 'string' && o.id) : [];
  }

  async remove(bucket: string, paths: string[]): Promise<void> {
    if (!paths.length) return;
    const res = await this.fetchImpl(`${this.base}/object/${bucket}`, {
      method: 'DELETE',
      headers: this.headers(),
      body: JSON.stringify({ prefixes: paths }),
    });
    if (!res.ok) throw new Error(`Storage error (${res.status}): ${(await res.text()).slice(0, 200)}`);
  }
}

export function storageFromEnv(env: (name: string) => string | undefined, fetchImpl?: typeof fetch): StorageApi | null {
  const url = env('SUPABASE_URL');
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  return url && key ? new SupabaseStorage(url, key, fetchImpl) : null;
}
