'use client';

import { useState } from 'react';
import { CONTACT_TOPICS, deleteAccount, sendContact } from '@/lib/account';
import { firebase } from '@/lib/firebase';

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** "Contact us": a message to the ARO team (privacy requests, account, billing, bugs). Answers go by email. */
export function ContactCard() {
  const [topic, setTopic] = useState('privacy');
  const [text, setText] = useState('');
  const [email, setEmail] = useState(() => {
    try {
      return firebase().auth.currentUser?.email ?? '';
    } catch {
      return '';
    }
  });
  const [state, setState] = useState<'idle' | 'busy' | 'sent'>('idle');
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    if (text.trim().length < 5) return setError('Please write a little more.');
    setState('busy');
    setError(null);
    try {
      await sendContact(topic, text.trim(), email);
      setText('');
      setState('sent');
    } catch (e) {
      setError(message(e));
      setState('idle');
    }
  };

  return (
    <section className="card mt-6 p-5" aria-labelledby="contact">
      <h2 id="contact" className="text-lg font-semibold text-text-primary">Contact us</h2>
      <p className="mt-1 text-sm text-text-secondary">Questions about your data, your account, plans, or something that is not working.</p>
      <label className="mt-4 block text-sm font-medium text-text-primary" htmlFor="contact-topic">About</label>
      <select id="contact-topic" className="input mt-1" value={topic} onChange={(e) => setTopic(e.target.value)}>
        {Object.entries(CONTACT_TOPICS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
      <label className="mt-3 block text-sm font-medium text-text-primary" htmlFor="contact-message">Your message</label>
      <textarea id="contact-message" className="input mt-1 min-h-28" maxLength={5000} value={text} onChange={(e) => { setText(e.target.value); setState('idle'); }} />
      <label className="mt-3 block text-sm font-medium text-text-primary" htmlFor="contact-email">Reply to (email)</label>
      <input id="contact-email" type="email" className="input mt-1" value={email} onChange={(e) => setEmail(e.target.value)} />
      {error && <p className="mt-2 text-sm text-error">{error}</p>}
      {state === 'sent' && <p className="mt-2 text-sm text-success">Sent. We reply by email, usually within a few days.</p>}
      <button className="btn-primary mt-4" disabled={state === 'busy'} onClick={send}>{state === 'busy' ? 'Sending…' : 'Send'}</button>
    </section>
  );
}

/** "Delete my account": everything goes, after DELETE is typed. */
export function DeleteAccountCard() {
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setNote(null);
    try {
      await deleteAccount();
      window.location.href = '/login/';
    } catch (e) {
      const code = (e as { code?: string })?.code;
      if (code === 'auth/requires-recent-login') {
        setNote('Your data has been deleted. To delete the sign-in itself, sign out, sign in again, and choose Delete my account once more.');
      } else {
        setNote(`Couldn't finish deleting your account: ${message(e)}. Please try again; a second try finishes what is left.`);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card mt-6 border-error/40 p-5" aria-labelledby="delete-account">
      <h2 id="delete-account" className="text-lg font-semibold text-error">Delete my account</h2>
      <p className="mt-1 text-sm text-text-secondary">
        This permanently deletes your account and everything in it: chats, projects, Library files, 3D models, videos, memory, API keys,
        credits and plans. It cannot be undone, and unused credits are lost.
      </p>
      <label className="mt-4 block text-sm font-medium text-text-primary" htmlFor="delete-confirm">Type DELETE to confirm</label>
      <input id="delete-confirm" className="input mt-1" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
      {note && <p className="mt-2 text-sm text-error" role="alert">{note}</p>}
      <button className="btn-ghost mt-4 text-error" disabled={busy || typed.trim() !== 'DELETE'} onClick={run}>
        {busy ? 'Deleting…' : 'Delete my account'}
      </button>
    </section>
  );
}
