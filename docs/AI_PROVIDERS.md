# AI providers

ARO answers with its own models (ARO 1.5 and its capabilities). People can also bring their own key for another
provider. ARO itself can also use an OpenRouter account to serve its own models.

## 1. Your own key

Settings → **API Providers** (app) or **Settings** (web). A key is checked once with the provider, then kept encrypted on
the server (`aro_provider_keys`, platform stage 3). The app and web never get it back; they only see a short hint of
it. The user's key pays for the call, so it costs ARO nothing and doesn't use the plan's token allowance (rate limits
still apply).

**The model makers:** Anthropic (Claude), OpenAI, Google (Gemini), Alibaba Cloud (Qwen).

**One key, many models** (new; each uses the provider's OpenAI-compatible API at a fixed address):

| Provider | Address | Models listed from | Notes |
|---|---|---|---|
| OpenRouter | `openrouter.ai/api/v1` | `/models/user` (what the key may use) | `openrouter/auto` is the default model |
| Amazon Bedrock | `bedrock-mantle.<region>.api.aws/v1` | `/models` | Needs an Amazon Bedrock API key and its AWS Region |
| Hugging Face | `router.huggingface.co/v1` | `/models` | The key is checked with `whoami-v2` first |
| Together AI | `api.together.xyz/v1` | `/models` | Only chat models are kept |
| Fireworks AI | `api.fireworks.ai/inference/v1` | `/models` | |
| Groq | `api.groq.com/openai/v1` | `/models` | Fast |
| Cerebras | `api.cerebras.ai/v1` | `/models` | Fast |
| DeepSeek | `api.deepseek.com` | `/models` | |
| Mistral AI | `api.mistral.ai/v1` | `/models` | Only models that can chat |
| xAI (Grok) | `api.x.ai/v1` | `/models` | |
| Moonshot AI (Kimi) | `api.moonshot.ai/v1` | `/models` | |
| Felo API | `openapi.felo.ai/api/v1` | `/models` | Also lists image, video, speech and decision models; only `model_kind: chat` is kept |
| Relace | `models.relace.ai/v1` | `/models` | Low-priced open models (DeepSeek, GLM, Kimi) with a 1M-token context. Its list says which models read pictures (`input_modalities`). Free accounts: 15 requests a minute |
| Requesty | `router.requesty.ai/v1` | `/models` | A wrong key gets 403 |
| Vercel AI Gateway | `ai-gateway.vercel.sh/v1` | `/models` | |
| DeepInfra | `api.deepinfra.com/v1/openai` | `/models` | Open models |
| Novita AI | `api.novita.ai/openai/v1` | `/models` | The list is public, so the key is checked with `/v3/user` first |
| Nebius Token Factory | `api.tokenfactory.nebius.com/v1` | `/models` | Open models |
| Hyperbolic | `api.hyperbolic.xyz/v1` | `/models` | Open models |
| Z.ai (GLM) | `api.z.ai/api/paas/v4` | `/models` | |

The list lives in one place: `supabase/functions/_shared/llm/catalog.ts` (server) and
`apps/mobile/lib/core/constants/ai_providers.dart` / `apps/web/src/lib/provider_keys.ts` (screens). The server sends the
same list through `aro-keys` `provider_catalog`. When a provider is added there, add it to section 3 of the privacy
policy (`docs/legal/ARO_AI_PRIVACY.md`) first.

How it works:
- **Saving:** `aro-keys` `provider_save` lists the key's models. A 401 or 403 (or a 400 from these providers) means the key was
  refused. The newest
  models of the best-known families come first (up to 40 for OpenRouter and Bedrock). Models that can read pictures are
  stored as a separate list.
- **Bedrock:** the server stores `region|key`. Some Bedrock models are served only under `/openai/v1` or through
  `bedrock-runtime`; those don't appear in the list.
- **Chat, ARO Code and Workspace:** the saved key is used through the same router as the other providers
  (`resolveEndpoints`). Only these fixed addresses are used; a custom address is still refused (see
  `ARO_SKILLS_PLATFORM.md`, stage 3).
- **The picker** shows a provider only once its key is saved.
- **Free models, on every one-key provider** (`_shared/llm/free_listing.ts`). Each marks them its own way, checked
  against the live `/models` lists on 2026-12-21:

  | Provider | How a free model is marked | Free chat models then |
  |---|---|---|
  | OpenRouter | id ends `:free`, or `pricing.prompt`/`completion` are `"0"` | many |
  | Felo API | id ends `:free` (openapi.felo.ai/pricing: `raven-1:free`, `toolcall-fast:free`) | 2 (its free decision model isn't a chat model) |
  | Vercel AI Gateway | `pricing.input` and `pricing.output` are `"0"` (some ids also end `-free`) | 5 |
  | Requesty | `input_price` and `output_price` are 0 | 4 |
  | Novita, DeepInfra, Hugging Face | a zero price (`input_token_price_per_m`; `metadata.pricing`; every host `is_free`) | none |

  A missing price never counts as free. Free models are kept besides the best paid ones (up to 40 more) and named in
  the answer (`listModels` → `free`; the saved key's `profile.free`), so the app and web can mark them even when
  the id doesn't say. Paid models come first, except for an OpenRouter account that has never bought credit
  (`GET /api/v1/key` → `is_free_tier`), where the free ones come first so a new key gets a model it can use.
  OpenRouter's picture models are taken from `architecture.input_modalities`, so free picture models count too.
  Groq, Cerebras, Mistral and others have free plans for the whole account, with limits, not free models; they
  are listed as before.
- **Output cap:** with no cap, a router reserves the model's whole output size (65,536 tokens for some), which a small
  or empty balance can't cover. Requests through a user's OpenRouter, Felo, Requesty or Vercel key ask for at most
  8,192 tokens (16,000 with thinking) unless the caller sets a cap.
- **Plain errors:** a "no credit" answer from a connected provider (402, such as Felo's `INSUFFICIENT_CREDITS`, or
  "insufficient credits/balance/funds" in a 400 or 403) becomes "Your <provider> account doesn't have enough credit
  for …. Choose a free model (marked Free) in Settings, AI Providers, <provider>, or add credit …", and a 429 on a
  free model says the free limit was reached. In the app that message has a **Choose a free model** button that opens
  that provider's model list with **Free only** on.
- **Model host down:** when the company that runs a model is down or busy (OpenRouter's "Provider returned error …
  DEGRADED function cannot be invoked", a 500/502/503/504/529, "overloaded", "temporarily unavailable"), every
  provider's answer becomes one sentence: "\"<model>\" isn't answering on <provider> right now: <host>, which runs it
  for <provider>, reported a problem (<their words>). Try again in a minute, or choose another model …". Raw JSON,
  user ids and long function ids are never shown; a 401/403 says the key wasn't accepted and a 404 says the model
  isn't offered to the key. If the chosen model is **free** on OpenRouter, Felo, Requesty, Vercel or another one-key
  provider, chat tries up to two other free models on the same key and adds "_<model> isn't answering right now, so
  <other>, also free, answered instead._" under the answer. A paid model never switches to another model.
- **Pictures and models that can't see:** a picture never moves the chat to another model. If the chosen model can't
  read pictures (the provider's list says so), another model on the same key reads each picture first: its text exactly,
  what it shows, numbers and errors, never who a person is. The chosen model answers from that description, and the
  answer ends with "_<model> can't see pictures, so <reader> read the picture for it._" A free model only gets free
  readers; a paid model gets free readers first, then the key's paid ones. Up to 4 pictures per message are read; up
  to 3 readers are tried. If the key has no model that can read pictures, the chat says so plainly. Before this, the
  app sent picture messages to the key's best picture model, often a paid one, which gave a "no credit" error on a
  free account. (Chat only for now; ARO Code and Workspace are unchanged.)
- **Choosing a model:** app: AI Providers → ⋯ → **Choose model** (the key's models, search, Free badges, Free only,
  Type a model id). Web: Settings → the key's **Model** list (Free and Paid groups). Free models allow a limited
  number of messages a day (each provider sets the limit; OpenRouter's is lower for accounts without credit).

**Tested only with fake providers so far.** No real OpenRouter, Bedrock or other key has been used yet. Known
endpoint answers to a made-up key (2026-12-20): 401 from OpenRouter, Groq, Together, Fireworks, DeepSeek, Mistral,
Cerebras, Moonshot, Bedrock, Felo, Vercel, DeepInfra, Nebius, Hyperbolic, Z.ai and Relace (2026-12-22); 403 from Requesty and Novita
(`/v3/user`); 400 from xAI.

Not added yet, because a key can't be checked without spending money: NVIDIA (`integrate.api.nvidia.com`), SambaNova
and SiliconFlow answer `/models` without a key and have no free key check. MiniMax and Cohere's compatibility API were
not confirmed to list models.

## 2. ARO's own cloud accounts: OpenRouter, Felo, Relace and Amazon Bedrock

ARO's own models (ARO 1.5, ARO Code and the others) can be answered through ARO's own accounts at **OpenRouter**, **Felo**,
**Relace** and **Amazon Bedrock**, as well as ARO's own GPU server. Each account is turned on by a Supabase secret holding its key.
Users still see "ARO 1.5"; plans, token allowances, rate limits and the daily budget work as for any ARO call. This is
separate from section 1: there a user brings their own key and pays the provider; here ARO pays.

**Setup (the owner does this; never paste a key in chat):**

1. Migrations `20270111000000_aro_more_providers.sql` (applied 2026-12-20) and
   `20270112000000_aro_cloud_providers.sql` (applied 2026-12-20). The second makes the cost log record the price of
   ARO calls served by Felo and Bedrock. `20270120000000_aro_relace.sql` does the same for Relace: **apply it before setting
   the Relace secret**, or those calls are logged as $0 and the daily budget doesn't see them.
2. Make each key **with a spending limit** where the provider offers one (for example the daily budget × 30).
3. Supabase → Edge Functions → Secrets, one secret per account you want to use:

| Account | Key secret | Where to make the key | Default model |
|---|---|---|---|
| OpenRouter | `ARO_OPENROUTER_API_KEY` | openrouter.ai → Keys | `qwen/qwen3.8-flash` (reads pictures) |
| Felo | `ARO_FELO_API_KEY` | openapi.felo.ai → Console → API keys | `qwen3.8-flash` (reads pictures) |
| Relace | `ARO_RELACE_API_KEY` | app.relace.ai | `deepseek-ai/DeepSeek-V4.1-Flash` (text only) |
| Amazon Bedrock | `ARO_BEDROCK_API_KEY` | AWS console → Amazon Bedrock → API keys | `openai.gpt-oss-120b` (text only) |

4. Optional secrets. `<P>` is `OPENROUTER`, `FELO`, `RELACE` or `BEDROCK`:

| Secret | Default | Effect |
|---|---|---|
| `ARO_<P>_MODEL` | the default model above | The model for ARO's text models |
| `ARO_<P>_VISION_MODEL` | the text model, if it reads pictures | The model for messages with pictures |
| `ARO_<P>_MODELS` | none | JSON, a model per ARO model, e.g. `{"aro-code":"<model id>"}` |
| `ARO_<P>_USD_PER_MTOK_IN`, `ARO_<P>_USD_PER_MTOK_OUT` | the default model's price | USD per million tokens, for the cost log when the provider doesn't report a price. Set them whenever you change `ARO_<P>_MODEL`. |
| `ARO_BEDROCK_REGION` | `us-east-1` | The AWS region of the Bedrock key. An invalid region turns Bedrock off. |
| `ARO_PROVIDER_ORDER` | `openrouter,felo,relace,bedrock,own` | Which to try first. `own` is ARO's own GPU server. Unknown names are skipped; missing ones are tried last. If one fails, ARO tries the next. |
| `ARO_SITE_URL` | none | An `https://` site address sent to OpenRouter as `HTTP-Referer` |
| `ARO_OPENROUTER_ZDR` | off | `true`: OpenRouter's Zero Data Retention endpoints only |

The older `ARO_OPENROUTER_ORDER=backup` still works when `ARO_PROVIDER_ORDER` is not set: it puts ARO's own server first.

**Privacy.** Every OpenRouter request sends `X-OpenRouter-Title: ARO AI` and `provider: {"data_collection": "deny"}`, so
OpenRouter uses only hosts that don't collect the data (the privacy policy, section 3, says so). Set
`ARO_OPENROUTER_ZDR=true` to also ask for Zero Data Retention endpoints only. Both can make some models unavailable; ARO
then falls back to the next endpoint. Amazon Bedrock, by AWS's documentation, doesn't store prompts or answers and doesn't
use them to train models. Felo passes each request to a host that serves the model (for example Bedrock, Together or
Alibaba) and its API terms make no promises about training or sharing, so the privacy policy names Felo as such. A user's
own keys are not changed by any of this: that provider's own settings apply.

**Cost.** OpenRouter puts the price of each answer in `usage.cost` and the cost log records it. For Felo, Relace and Bedrock the
cost is tokens × the price above (`ARO_<P>_USD_PER_MTOK_IN/_OUT`), recorded with `served_by = 'felo'`, `'relace'` or `'bedrock'`, so
the daily budget and its alerts see the spend. Prices on 2026-12-20, per million tokens in / out: `qwen/qwen3.8-flash` on
OpenRouter $0.15 / $0.47, `qwen3.8-flash` on Felo $0.15 / $0.47, `openai.gpt-oss-120b` on Bedrock $0.15 / $0.60 (Felo's
listing of Bedrock's price). Check the current prices before relying on them.

**Relace.** Prices from docs.relace.ai on 2026-12-14, US$ per million tokens in / out:

| Model id | In | Out |
|---|---|---|
| `deepseek-ai/DeepSeek-V4.1-Flash` (default) | 0.075 | 0.30 |
| `deepseek-ai/DeepSeek-V4-Flash-0731` | 0.14 | 0.28 |
| `deepseek-ai/DeepSeek-V4-Pro` | 0.50 | 2.00 |
| `z-ai/glm-5.3` | 0.75 | 2.40 |
| `moonshotai/kimi-k3.1-pro` | 1.50 | 7.50 |

- To try Relace first: `ARO_PROVIDER_ORDER` = `relace,openrouter,felo,bedrock,own`.
- **Before customers use it, ask Relace for permission in writing.** Its Terms of Use forbid "sharing or reselling API access
  without explicit permission". Serving ARO's answers through it may or may not count as that; only Relace can say.
- Its Zero Data Retention Policy (effective 2026-09-21) says prompts and answers are not stored and not used for training. Token
  counts and times are kept for billing.
- A free account gets 15 requests a minute, too few for many users at once. ARO then tries the next account.
- Thinking tokens count towards the output limit, and no documented setting turns thinking off on this API. Not yet tested with
  a real key: how often that shortens an answer, and how good the answers are in African languages.

Code: `aroCloud`, `aroProviderOrder` and `aroEndpoints` in `supabase/functions/_shared/aro.ts`; `callCost` in
`_shared/llm/types.ts`. Tests: `supabase/functions/tests/more_providers_test.ts`.
