'use client';

// One AI provider in Settings: connect a key, or see the saved one (last four characters only), replace or remove it.

import { useState } from 'react';
import { type KeyProvider, removeProviderKey, saveProviderKey, type SavedProviderKey } from '@/lib/provider_keys';

export interface ProviderField {
  key: KeyProvider;
  label: string;
  placeholder: string;
  helpUrl: string;
}

export function ProviderRow({ field, saved, disabled, onSaved, onRemoved }: {
  field: ProviderField;
  saved?: SavedProviderKey;
  disabled: boolean;
  onSaved: (k: SavedProviderKey) => Promise<void>;
  onRemoved: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const open = editing || !saved;

  const save = async () => {
    if (!value.trim()) return;
    setBusy(true);
    setError('');
    try {
      const k = await saveProviderKey(field.key, value.trim());
      await onSaved(k);
      setValue('');
      setEditing(false);
      setNote(k.profile.models?.[0] ? `Key saved. Using ${k.profile.models[0]}.` : 'Key saved.');
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save the key.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(`Remove your ${field.label} key? You will need to add it again to use this provider.`)) return;
    setBusy(true);
    setError('');
    try {
      await removeProviderKey(field.key);
      await onRemoved();
      setNote('');
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't remove the key.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-border bg-surface p-4" data-testid={`provider-${field.key}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium text-text-primary">{field.label}</span>
        {saved ? (
          <span className="text-xs font-medium text-success">Connected</span>
        ) : (
          <a href={field.helpUrl} target="_blank" rel="noreferrer" className="text-xs text-accent-text hover:underline">Get a key</a>
        )}
      </div>
      {saved && (
        <p className="mt-1 break-words text-xs text-text-secondary">
          Key •••• {saved.hint}
          {saved.profile.models?.[0] ? ` · Model: ${saved.profile.models[0]}` : ''}
        </p>
      )}
      {open ? (
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          <input
            id={`key-${field.key}`}
            aria-label={`${field.label} API key`}
            type="password"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void save(); }}
            placeholder={saved ? 'Paste a new key' : field.placeholder}
            className="input min-w-0 flex-1"
            autoComplete="off"
            spellCheck={false}
            disabled={disabled || busy}
          />
          <div className="flex gap-2">
            <button onClick={save} disabled={disabled || busy || !value.trim()} className="btn-primary">{busy ? 'Checking…' : 'Save'}</button>
            {saved && <button onClick={() => { setEditing(false); setValue(''); setError(''); }} className="btn-ghost">Cancel</button>}
          </div>
        </div>
      ) : (
        <div className="mt-3 flex gap-2">
          <button onClick={() => { setEditing(true); setNote(''); }} disabled={disabled || busy} className="btn-ghost">Replace key</button>
          <button onClick={remove} disabled={disabled || busy} className="btn-ghost text-error">Remove</button>
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-sm text-error">{error}</p>}
      {note && !error && <p role="status" className="mt-2 text-sm text-success">{note}</p>}
    </div>
  );
}
