// ARO's own registered apps at sign-in servers that don't let apps register themselves (Google, Microsoft). Their
// client ID and secret live only in the server's secrets; when they are missing, the user can still connect with an
// app of their own (client ID and secret entered when connecting), as for any web API.

import type { OAuthClient } from '../oauth.ts';

type Env = (name: string) => string | undefined;

/** Sign-in server origin → the names of the secrets that hold ARO's app there. */
export const ARO_APPS: Record<string, { id: string; secret: string; label: string }> = {
  'https://accounts.google.com': { id: 'ARO_GOOGLE_CLIENT_ID', secret: 'ARO_GOOGLE_CLIENT_SECRET', label: 'Google' },
  'https://login.microsoftonline.com': { id: 'ARO_MICROSOFT_CLIENT_ID', secret: 'ARO_MICROSOFT_CLIENT_SECRET', label: 'Microsoft' },
};

const originOf = (issuer: string) => {
  try {
    return new URL(issuer).origin;
  } catch {
    return '';
  }
};

/** ARO's own app at this sign-in server, when its secrets are set; else null. */
export function aroAppClient(env: Env, issuer: string): OAuthClient | null {
  const names = ARO_APPS[originOf(issuer)];
  if (!names) return null;
  const id = env(names.id)?.trim();
  const secret = env(names.secret)?.trim();
  if (!id || !secret) return null;
  return { clientId: id, secret, authMethod: 'client_secret_post', method: 'preregistered' };
}

/** Whether ARO has its own app ready at this sign-in address (for the app's connect screen). */
export const hasAroApp = (env: Env, authorizationUrl: string) => aroAppClient(env, authorizationUrl) !== null;
