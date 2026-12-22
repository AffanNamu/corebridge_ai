'use client';

import { SpeechPanel } from '@/components/Speech';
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
  BEDROCK_REGIONS,
  chosenModels,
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

/** One key, many models: the same list as the server's (_shared/llm/catalog.ts) and the app's. */
const HUB_FIELDS: ProviderField[] = [
  { key: 'openrouter', label: 'OpenRouter', placeholder: 'sk-or-v1-...', helpUrl: 'https://openrouter.ai/keys',
    blurb: 'One key for hundreds of models: Claude, GPT, Gemini, Grok, DeepSeek, Qwen, Llama and more.' },
  { key: 'felo', label: 'Felo API', placeholder: 'API key', helpUrl: 'https://openapi.felo.ai/console/api-keys', blurb: 'One key for 100+ chat models (Claude, GPT, Gemini, DeepSeek, GLM and open models), billed per call.' },
  { key: 'relace', label: 'Relace', placeholder: 'rlc-...', helpUrl: 'https://app.relace.ai', blurb: 'Low-priced open models with a very long memory: DeepSeek, GLM and Kimi. Prompts are not kept.' },
  { key: 'bedrock', label: 'Amazon Bedrock', placeholder: 'Amazon Bedrock API key', helpUrl: 'https://console.aws.amazon.com/bedrock/home#/api-keys',
    blurb: 'An Amazon Bedrock API key and its AWS region.', regions: BEDROCK_REGIONS },
  { key: 'requesty', label: 'Requesty', placeholder: 'API key', helpUrl: 'https://app.requesty.ai', blurb: 'A model router: one key for many providers.' },
  { key: 'vercel', label: 'Vercel AI Gateway', placeholder: 'API key', helpUrl: 'https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai%2Fapi-keys', blurb: 'One AI Gateway key for models from many providers.' },
  { key: 'huggingface', label: 'Hugging Face', placeholder: 'hf_...', helpUrl: 'https://huggingface.co/settings/tokens',
    blurb: 'Open models from many hosts with one Hugging Face token.' },
  { key: 'together', label: 'Together AI', placeholder: 'API key', helpUrl: 'https://api.together.ai/settings/api-keys',
    blurb: 'Open models: Llama, DeepSeek, Qwen, Kimi, GLM and more.' },
  { key: 'fireworks', label: 'Fireworks AI', placeholder: 'fw_...', helpUrl: 'https://fireworks.ai/account/api-keys', blurb: 'Fast open models.' },
  { key: 'deepinfra', label: 'DeepInfra', placeholder: 'API key', helpUrl: 'https://deepinfra.com/dash/keys', blurb: 'Open models: Llama, DeepSeek, Qwen, Kimi, GLM, Gemma and more.' },
  { key: 'novita', label: 'Novita AI', placeholder: 'API key', helpUrl: 'https://novita.ai/settings/key-management', blurb: 'Open models at low prices.' },
  { key: 'nebius', label: 'Nebius Token Factory', placeholder: 'API key', helpUrl: 'https://tokenfactory.nebius.com', blurb: 'Open models hosted in Europe and the US.' },
  { key: 'hyperbolic', label: 'Hyperbolic', placeholder: 'API key', helpUrl: 'https://app.hyperbolic.ai/settings', blurb: 'Open models on GPUs priced by the token.' },
  { key: 'groq', label: 'Groq', placeholder: 'gsk_...', helpUrl: 'https://console.groq.com/keys', blurb: 'Very fast answers from open models.' },
  { key: 'cerebras', label: 'Cerebras', placeholder: 'csk-...', helpUrl: 'https://cloud.cerebras.ai', blurb: 'Very fast answers from open models.' },
  { key: 'deepseek', label: 'DeepSeek', placeholder: 'sk-...', helpUrl: 'https://platform.deepseek.com/api_keys', blurb: "DeepSeek's own models." },
  { key: 'mistral', label: 'Mistral AI', placeholder: 'API key', helpUrl: 'https://console.mistral.ai/api-keys', blurb: "Mistral's own models." },
  { key: 'xai', label: 'xAI (Grok)', placeholder: 'xai-...', helpUrl: 'https://console.x.ai', blurb: "xAI's Grok models." },
  { key: 'moonshot', label: 'Moonshot AI (Kimi)', placeholder: 'sk-...', helpUrl: 'https://platform.moonshot.ai/console/api-keys', blurb: "Moonshot's Kimi models." },
  { key: 'zai', label: 'Z.ai (GLM)', placeholder: 'API key', helpUrl: 'https://z.ai/manage-apikey/apikey-list', blurb: "Z.ai's GLM models." },
];

export default function SettingsPage() {
  const [uid, setUid] = useState<string | null>(null);
  const [saved, setSaved] = useState<Partial<Record<KeyProvider, SavedProviderKey>>>({});
  const [models, setModels] = useState<Partial<Record<KeyProvider, string>>>({});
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
        setModels(await chosenModels(user.uid).catch(() => ({})));
      } catch (e) {
        setLoadError(e instanceof Error ? e.message : "Couldn't load your keys.");
      } finally {
        setLoaded(true);
      }
    });

    return unsubscribe;
  }, []);

  const row = (field: ProviderField) => (
    <ProviderRow
      key={field.key}
      field={field}
      saved={saved[field.key]}
      model={models[field.key]}
      disabled={!uid || !loaded}
      onModel={async (m) => {
        const k = saved[field.key];
        if (!uid || !k) return;
        await setServerHint(uid, field.key, k.hint, m);
        setModels((prev) => ({ ...prev, [field.key]: m }));
      }}
      onSaved={async (k) => {
        setSaved((prev) => ({ ...prev, [field.key]: k }));
        setModels((prev) => ({ ...prev, [field.key]: k.profile.models?.[0] ?? '' }));
        if (uid) await setServerHint(uid, field.key, k.hint, k.profile.models?.[0] ?? '').catch(() => {});
      }}
      onRemoved={async () => {
        setSaved((prev) => ({ ...prev, [field.key]: undefined }));
        if (uid) await setServerHint(uid, field.key, '', '').catch(() => {});
      }}
    />
  );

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

          <section className="card mt-6 p-5" aria-labelledby="speech">
            <h2 id="speech" className="text-lg font-semibold text-text-primary">Language and voice</h2>
            <p className="mt-1 text-sm text-text-secondary">How ARO talks to you, in the chat and in ARO Live.</p>
            <SpeechPanel />
          </section>

          <section className="card mt-6 p-5" aria-labelledby="legal">
            <h2 id="legal" className="text-lg font-semibold text-text-primary">Terms and privacy</h2>
            <ul className="mt-2 space-y-1 text-sm text-text-secondary">
              <li><a className="text-accent-text hover:underline" href="/legal/terms" target="_blank" rel="noreferrer">Terms of service</a>: the rules for using ARO AI.</li>
              <li><a className="text-accent-text hover:underline" href="/legal/privacy" target="_blank" rel="noreferrer">Privacy policy</a>: what ARO AI collects, who it shares it with, and your rights.</li>
              <li><a className="text-accent-text hover:underline" href="/legal/aro-3d" target="_blank" rel="noreferrer">ARO 3D terms of use</a>: the terms for 3D models, including what the open models they are built on allow.</li>
            </ul>
          </section>

          <section className="card mt-6 p-5" aria-labelledby="profile">
            <h2 id="profile" className="text-lg font-semibold text-text-primary">Your profile &amp; applications</h2>
            <p className="mt-1 mb-4 text-sm text-text-secondary">
              Details ARO may use for job, funding and other applications. A task asks you first and uses only what you tick. The Applications
              list shows what ARO applied for, and whether the site confirmed it.
            </p>
            <a className="btn-ghost inline-flex" href="/profile">Open your profile</a>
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
              {PROVIDER_FIELDS.map(row)}
            </div>
            <h3 className="mt-8 text-base font-semibold text-text-primary">One key, many models</h3>
            <p className="mt-1 text-sm text-text-secondary">
              OpenRouter, Amazon Bedrock and other providers that give one key for many models. Bring your own key: you pay the provider directly.
            </p>
            <div className="mt-4 space-y-3">
              {HUB_FIELDS.map(row)}
            </div>
          </section>
        </div>
      </Shell>
    </RequireAuth>
  );
}
