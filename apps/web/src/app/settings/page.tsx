'use client';

import { useEffect, useState } from 'react';
import { ContactCard, DeleteAccountCard } from '@/components/AccountCards';
import { onAuthStateChanged } from 'firebase/auth';
import { Shell } from '@/components/Shell';
import { ToolsButton } from '@/components/ToolServers';
import { RequireAuth } from '@/lib/auth';
import { firebase } from '@/lib/firebase';
import { ThemePicker } from '@/lib/theme';
import { type ProviderField, ProviderRow } from '@/components/ProviderKeys';
import {
  type KeyProvider,
  listProviderKeys,
  moveProviderKeys,
  type SavedProviderKey,
  setServerHint,
} from '@/lib/provider_keys';

const PROVIDER_FIELDS: ProviderField[] = [
  {
    key: 'claude',
    label: 'Anthropic (Claude)',
    placeholder: 'sk-ant-...',
    helpUrl: 'https://console.anthropic.com/settings/keys',
  },
  {
    key: 'openai',
    label: 'OpenAI',
    placeholder: 'sk-...',
    helpUrl: 'https://platform.openai.com/api-keys',
  },
  {
    key: 'gemini',
    label: 'Google Gemini',
    placeholder: 'AIza...',
    helpUrl: 'https://aistudio.google.com/apikey',
  },
  {
    key: 'qwen',
    label: 'Qwen (Alibaba)',
    placeholder: 'sk-...',
    helpUrl: 'https://modelstudio.console.alibabacloud.com',
  },
];

export default function SettingsPage() {
  const [uid, setUid] = useState<string | null>(null);
  const [saved, setSaved] = useState<Partial<Record<KeyProvider, SavedProviderKey>>>({});
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState('');

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(firebase().auth, async (user) => {
      if (!user) {
        return;
      }
      setUid(user.uid);
      try {
        // Keys from before they were kept on the server move there once, and leave Firestore.
        await moveProviderKeys(user.uid).catch(() => []);
        const keys = await listProviderKeys();
        setSaved(Object.fromEntries(keys.map((k) => [k.provider, k])));
      } catch (e) {
        setLoadError(e instanceof Error ? e.message : "Couldn't load your keys.");
      } finally {
        setLoaded(true);
      }
    });

    return unsubscribe;
  }, []);

  return (
    <RequireAuth>
      <Shell>
        <div className="mx-auto max-w-2xl p-6 sm:p-8">
          <h1 className="text-3xl font-bold text-text-primary">Settings</h1>

          <section className="card mt-6 p-5" aria-labelledby="appearance">
            <h2 id="appearance" className="text-lg font-semibold text-text-primary">Appearance</h2>
            <p className="mt-1 text-sm text-text-secondary">
              System default follows your device. Your choice is saved and follows your account to the app and your other devices.
            </p>
            <div className="mt-4"><ThemePicker /></div>
          </section>

          <section className="card mt-6 p-5" aria-labelledby="legal">
            <h2 id="legal" className="text-lg font-semibold text-text-primary">Terms and privacy</h2>
            <ul className="mt-2 space-y-1 text-sm text-text-secondary">
              <li><a className="text-accent-text hover:underline" href="/legal/terms" target="_blank" rel="noreferrer">Terms of service</a>: the rules for using ARO AI.</li>
              <li><a className="text-accent-text hover:underline" href="/legal/privacy" target="_blank" rel="noreferrer">Privacy policy</a>: what ARO AI collects, who it shares it with, and your rights.</li>
              <li><a className="text-accent-text hover:underline" href="/legal/aro-3d" target="_blank" rel="noreferrer">ARO 3D terms of use</a>: the terms for 3D models, including what the open models they are built on allow.</li>
            </ul>
          </section>

          <section className="card mt-6 p-5" aria-labelledby="tools">
            <h2 id="tools" className="text-lg font-semibold text-text-primary">Connected tools</h2>
            <p className="mt-1 mb-4 text-sm text-text-secondary">
              Your own tools (MCP servers) that ARO can use in Code: sign in to Linear, Notion, Sentry and others, or add a server with a key. You choose
              which tools ARO may use.
            </p>
            <ToolsButton />
          </section>

          <ContactCard />

          <DeleteAccountCard />

          <section className="card mt-6 p-5" aria-labelledby="providers">
            <h2 id="providers" className="text-lg font-semibold text-text-primary">AI providers</h2>
            <p className="mt-1 text-sm text-text-secondary">
              Use your own key for any of these providers. Each key is checked with its provider, then kept encrypted on ARO&apos;s
              server. It is never shown again or sent back to your browser; ARO opens it only to call the provider you chose.
            </p>
            {loadError && <p role="alert" className="mt-3 text-sm text-error">{loadError}</p>}
            <div className="mt-5 space-y-3">
              {PROVIDER_FIELDS.map((field) => (
                <ProviderRow
                  key={field.key}
                  field={field}
                  saved={saved[field.key]}
                  disabled={!uid || !loaded}
                  onSaved={async (k) => {
                    setSaved((prev) => ({ ...prev, [field.key]: k }));
                    if (uid) await setServerHint(uid, field.key, k.hint, k.profile.models?.[0] ?? '').catch(() => {});
                  }}
                  onRemoved={async () => {
                    setSaved((prev) => ({ ...prev, [field.key]: undefined }));
                    if (uid) await setServerHint(uid, field.key, '', '').catch(() => {});
                  }}
                />
              ))}
            </div>
          </section>
        </div>
      </Shell>
    </RequireAuth>
  );
}
