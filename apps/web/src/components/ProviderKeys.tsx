'use client';

// One AI provider in Settings: connect a key, or see the saved one (last four characters only), replace or remove it.

import { confirm } from '@/lib/pidgin';
import { useState } from 'react';
import { isFreeModel, type KeyProvider, removeProviderKey, saveProviderKey, type SavedProviderKey } from '@/lib/provider_keys';

export interface ProviderField {
  key: KeyProvider;
  label: string;
  placeholder: string;
  helpUrl: string;
  /** One line about the provider (the many-model providers). */
  blurb?: string;
  /** Amazon Bedrock: the AWS regions to choose from. */
  regions?: string[];
}

export function ProviderRow({ field, saved, model, disabled, onSaved, onRemoved, onModel }: {
  field: ProviderField;
  saved?: SavedProviderKey;
  /** The model chosen for this key (else the first one the provider listed). */
  model?: string;
  disabled: boolean;
  onSaved: (k: SavedProviderKey) => Promise<void>;
  onRemoved: () => Promise<void>;
  /** Choosing another of the listed models. */
  onModel?: (model: string) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [region, setRegion] = useState(field.regions?.[0] ?? '');
  const open = editing || !saved;
  const listed = saved?.profile.models ?? [];
  const current = model || listed[0] || '';
  const named = saved?.profile.free ?? [];
  const free = listed.filter((m) => isFreeModel(m, named));
  const paid = listed.filter((m) => !isFreeModel(m, named));

  const choose = async (m: string) => {
    if (!onModel || m === current) return;
    setBusy(true);
    setError('');
    try {
      await onModel(m);
      setNote(`Using ${m}.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save the model.");
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!value.trim()) return;
    setBusy(true);
    setError('');
    try {
      const k = await saveProviderKey(field.key, value.trim(), field.regions ? region : undefined);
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
    if (!confirm(`Remove your ${field.label} key? You will need to add it again to use this provider.`)) return;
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
      {field.blurb && !saved && <p className="mt-1 text-xs text-text-secondary">{field.blurb}</p>}
      {saved && (
        <p className="mt-1 break-words text-xs text-text-secondary">
          Key •••• {saved.hint}
          {saved.profile.region ? ` · ${saved.profile.region}` : ''}
          {current && !(onModel && listed.length > 1) ? ` · Model: ${current}` : ''}
        </p>
      )}
      {saved && onModel && listed.length > 1 && (
        <label className="mt-3 flex flex-col gap-1 text-xs text-text-secondary">
          <span>
            Model{free.length > 0 ? ' · free ones cost nothing and allow a limited number of messages a day' : ''}
          </span>
          <select
            aria-label={`${field.label} model`}
            value={listed.includes(current) ? current : ''}
            onChange={(e) => void choose(e.target.value)}
            className="input"
            disabled={disabled || busy}
          >
            {!listed.includes(current) && <option value="">{current || 'Choose a model'}</option>}
            {free.length > 0 ? (
              <>
                <optgroup label="Free">
                  {free.map((m) => <option key={m} value={m}>{m} (Free)</option>)}
                </optgroup>
                <optgroup label="Paid">
                  {paid.map((m) => <option key={m} value={m}>{m}</option>)}
                </optgroup>
              </>
            ) : listed.map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
      )}
      {open ? (
        <div className="mt-3 flex flex-col gap-2 sm:flex-row">
          {field.regions && (
            <select
              aria-label={`${field.label} region`}
              value={region}
              onChange={(e) => setRegion(e.target.value)}
              className="input sm:w-40"
              disabled={disabled || busy}
            >
              {field.regions.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          )}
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
