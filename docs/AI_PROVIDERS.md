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

**Tested only with fake providers so far.** No real OpenRouter, Bedrock or other key has been used yet. Known
endpoint answers to a made-up key (2026-12-20): 401 from OpenRouter, Groq, Together, Fireworks, DeepSeek, Mistral,
Cerebras, Moonshot, Bedrock, Felo, Vercel, DeepInfra, Nebius, Hyperbolic and Z.ai; 403 from Requesty and Novita
(`/v3/user`); 400 from xAI.

Not added yet, because a key can't be checked without spending money: NVIDIA (`integrate.api.nvidia.com`), SambaNova
and SiliconFlow answer `/models` without a key and have no free key check. MiniMax and Cohere's compatibility API were
not confirmed to list models.

## 2. ARO's own OpenRouter account

With an OpenRouter key set as a Supabase secret, ARO's models can be answered through OpenRouter instead of (or as a
backup to) ARO's own GPU server. Users still see "ARO 1.5"; plans, token allowances, rate limits and the daily budget work
as for any ARO call.

**Setup (the owner does this; never paste the key in chat):**

1. Migration `supabase/migrations/20270111000000_aro_more_providers.sql` (applied 2026-12-20). It lets the keys table hold the new
   providers and makes the cost log use OpenRouter's own price. Without it, ARO-on-OpenRouter calls are logged at $0
   and new provider keys can't be saved.
2. On openrouter.ai, make a key for ARO **with a credit limit** (for example the daily budget × 30).
3. Supabase → Edge Functions → Secrets: set `ARO_OPENROUTER_API_KEY`.
4. Optional secrets:

| Secret | Default | Effect |
|---|---|---|
| `ARO_OPENROUTER_MODEL` | `qwen/qwen3.8-flash` | The OpenRouter model for ARO's text models |
| `ARO_OPENROUTER_VISION_MODEL` | the text model, if it reads pictures | The model for messages with pictures |
| `ARO_OPENROUTER_MODELS` | none | JSON, a model per ARO model, e.g. `{"aro-code":"<model id>"}` |
| `ARO_OPENROUTER_ORDER` | first | `backup`: use ARO's own server first, OpenRouter only if it fails |
| `ARO_SITE_URL` | none | An `https://` site address sent to OpenRouter as `HTTP-Referer` |
| `ARO_OPENROUTER_ZDR` | off | `true`: Zero Data Retention endpoints only |

Every request also sends `X-OpenRouter-Title: ARO AI` and `provider: {"data_collection": "deny"}`, so OpenRouter uses
only hosts that don't collect the data (the privacy policy, section 3, promises this). Set `ARO_OPENROUTER_ZDR=true` to
also ask for Zero Data Retention endpoints only. Both can make some models unavailable; ARO then falls back to the next
endpoint. A user's own OpenRouter key is not changed: that user's own OpenRouter privacy settings apply.

**Cost:** OpenRouter puts the price of each answer in `usage.cost`. The cost log records it (`served_by =
'openrouter'`), so the daily budget and its alerts see the real spend. `qwen/qwen3.8-flash` was $0.15 per million input
tokens and $0.47 per million output tokens on 2026-12-20. Check the current price on OpenRouter before relying on it.

Code: `aroOpenRouter` and `aroEndpoints` in `supabase/functions/_shared/aro.ts`. Tests:
`supabase/functions/tests/more_providers_test.ts`.
