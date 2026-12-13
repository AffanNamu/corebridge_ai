// Encrypts small secrets (a user's GitHub token for a background build) before they are stored.
// AES-256-GCM with a random 96-bit nonce. The key is the Supabase secret ARO_SECRETS_KEY (32 bytes, base64).
// `context` (the job id) is bound in as additional data, so a sealed value only opens for the job it was made for.
// Rotation: set the new key as ARO_SECRETS_KEY and the old one as ARO_SECRETS_KEY_PREVIOUS. Values sealed with the old
// key still open (openAny) and are sealed again with the new one when used; remove the old key after the longest build.

const VERSION = 'v1';

function b64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}

function unb64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

/** The key from ARO_SECRETS_KEY (or another secret), or null when it is missing or not 32 bytes. */
export async function secretKey(env: (name: string) => string | undefined, name = 'ARO_SECRETS_KEY'): Promise<CryptoKey | null> {
  const raw = env(name)?.trim();
  if (!raw) return null;
  let bytes: Uint8Array;
  try {
    bytes = unb64(raw);
  } catch {
    return null;
  }
  if (bytes.length !== 32) return null;
  return await crypto.subtle.importKey('raw', bytes as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function seal(key: CryptoKey, plain: string, context: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(context) },
    key,
    new TextEncoder().encode(plain),
  ));
  return `${VERSION}.${b64(iv)}.${b64(ct)}`;
}

/** The plain text, or null when the value is damaged, was sealed with another key, or for another context. */
export async function open(key: CryptoKey, sealed: string, context: string): Promise<string | null> {
  const [v, iv, ct] = sealed.split('.');
  if (v !== VERSION || !iv || !ct) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: unb64(iv) as BufferSource, additionalData: new TextEncoder().encode(context) },
      key,
      unb64(ct) as BufferSource,
    );
    return new TextDecoder().decode(plain);
  } catch {
    return null;
  }
}

/** Opens with the current key, else the previous one (during a rotation). `rotated` says the previous key was needed. */
export async function openAny(env: (name: string) => string | undefined, sealed: string, context: string): Promise<{ plain: string; rotated: boolean } | null> {
  const current = await secretKey(env);
  const plain = current ? await open(current, sealed, context) : null;
  if (plain !== null) return { plain, rotated: false };
  const previous = await secretKey(env, 'ARO_SECRETS_KEY_PREVIOUS');
  const old = previous ? await open(previous, sealed, context) : null;
  return old === null ? null : { plain: old, rotated: true };
}
