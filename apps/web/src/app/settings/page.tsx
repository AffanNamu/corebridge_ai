'use client';

import { useEffect, useState } from 'react';
import { ContactCard, DeleteAccountCard } from '@/components/AccountCards';
import { onAuthStateChanged } from 'firebase/auth';
import { Shell } from '@/components/Shell';
import { ToolsButton } from '@/components/ToolServers';
import { RequireAuth } from '@/lib/auth';
import { firebase } from '@/lib/firebase';
import { ThemePicker } from '@/lib/theme';
import {
  getUserApiKeys,
  saveUserApiKeys,
  type UserApiKeys,
} from '@/data/repositories_impl/user-settings-repository';

interface ProviderField {
  key: keyof UserApiKeys;
  label: string;
  placeholder: string;
  helpUrl: string;
}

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
  const [apiKeys, setApiKeys] = useState<UserApiKeys>({});
  const [isSaving, setIsSaving] = useState(false);
  const [savedMessage, setSavedMessage] = useState(false);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(firebase().auth, async (user) => {
      if (!user) {
        return;
      }
      setUid(user.uid);
      const keys = await getUserApiKeys(user.uid);
      setApiKeys(keys);
    });

    return unsubscribe;
  }, []);

  const handleSave = async () => {
    if (!uid) {
      return;
    }

    setIsSaving(true);

    try {
      await saveUserApiKeys(uid, apiKeys);
      setSavedMessage(true);
      setTimeout(() => setSavedMessage(false), 2000);
    } finally {
      setIsSaving(false);
    }
  };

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
              Add your own API keys for each provider you want to use. Keys are stored privately on your account and sent only to
              that provider when you chat.
            </p>
            <div className="mt-5 space-y-5">
              {PROVIDER_FIELDS.map((field) => (
                <div key={field.key}>
                  <label htmlFor={`key-${field.key}`} className="mb-1 flex items-center justify-between text-sm font-medium text-text-primary">
                    {field.label}
                    <a href={field.helpUrl} target="_blank" rel="noreferrer" className="text-xs font-normal text-accent-text hover:underline">
                      Get a key
                    </a>
                  </label>
                  <input
                    id={`key-${field.key}`}
                    type="password"
                    value={apiKeys[field.key] ?? ''}
                    onChange={(e) => {
                      const value = e.target.value;
                      setApiKeys((prev) => ({ ...prev, [field.key]: value }));
                    }}
                    placeholder={field.placeholder}
                    className="input"
                    autoComplete="off"
                    spellCheck={false}
                  />
                </div>
              ))}
            </div>
            <div className="mt-6 flex items-center gap-3">
              <button onClick={handleSave} disabled={isSaving || !uid} className="btn-primary">
                {isSaving ? 'Saving…' : 'Save keys'}
              </button>
              {savedMessage && <span role="status" className="text-sm text-success">Saved.</span>}
            </div>
          </section>
        </div>
      </Shell>
    </RequireAuth>
  );
}
