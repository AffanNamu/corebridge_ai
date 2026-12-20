'use client';

import { callFn, functionsUrl, TermsRequiredError } from './api';
import { firebase } from './firebase';
import { browserCountry } from './model3d';

/** A published legal text (supabase/functions/_shared/legal_texts.ts, generated from docs/legal/). */
export interface LegalDoc {
  id: string;
  title: string;
  version: string;
  format: 'markdown' | 'text';
  body: string;
  /** Only when signed in: whether this user accepted this version. */
  accepted?: boolean;
}

/** Reads a legal document. Works without signing in (the public /legal pages); signed in, it also says if it was accepted. */
export async function getTerms(doc: string): Promise<LegalDoc> {
  let user = null;
  try {
    user = firebase().auth.currentUser;
  } catch {
    // no Firebase settings: the public page still shows the terms
  }
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (user) headers.Authorization = `Bearer ${await user.getIdToken()}`;
  const res = await fetch(`${functionsUrl()}/aro-jobs`, { method: 'POST', headers, body: JSON.stringify({ action: 'terms_get', doc }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Couldn't load the terms (${res.status})`);
  return body.doc as LegalDoc;
}

/** The terms that confirm the user is 18 or older: ARO AI is for adults only. */
export const ADULT_DOC = 'aro-ai-terms';

/** Records the acceptance. The ARO AI terms also need `adult`: the user ticked "I am 18 or older". */
export async function acceptTerms(doc: string, version: string, adult = false): Promise<void> {
  await callFn('aro-jobs', 'terms_accept', { doc, version, ...(adult ? { adult: true } : {}), ...(browserCountry() ? { country: browserCountry() } : {}) });
}

/**
 * Runs `action`; when the server asks for terms first, `ask` shows them (resolving true once accepted) and `action` runs
 * again. Not accepted: the TermsRequiredError is rethrown, and its message says what is needed.
 */
export async function withTerms<T>(action: () => Promise<T>, ask: (doc: string) => Promise<boolean>): Promise<T> {
  try {
    return await action();
  } catch (e) {
    if (!(e instanceof TermsRequiredError)) throw e;
    if (!(await ask(e.doc))) throw e;
    return action();
  }
}
