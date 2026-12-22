# Keeping ARO AI's costs under control

ARO AI pays for three things:
- **GPU time** for ARO's own models (serving and training)
- **the backup API**, if one is configured (`ARO_FALLBACK_*`)
- **Supabase**

Requests made with a user's own Claude, ChatGPT, Gemini or Qwen key are billed to that key. We still rate-limit them and record their tokens.

Every control below is enforced on the server (Postgres + Edge Functions), never in the app. All of them can be changed from the admin dashboard API without a deploy.

| Area | What we do | Where |
|---|---|---|
| Model tiering | ARO 1.5 by default; a specialist only when the request needs it; vision only with images | `_shared/aro.ts` |
| Prompt caching | Claude `cache_control`, automatic caching on OpenAI-compatible providers, vLLM prefix caching | `llm/chat_stream.ts`, `llm/tool_chat.ts`, endpoint env |
| Response cache | Repeated single-turn ARO questions answered from Postgres, no GPU | `aro_cache_*`, `_shared/cost.ts` |
| Agent caps | Steps, tokens and time per run (per plan); a loop breaker; transcript fitted to the model | `aro-agent/handler.ts`, `state.ts` |
| Context pruning | Chats fitted to ARO's window (newest first) | `fitToContext` |
| Answer length | `max_tokens` per plan | `aro_plans.max_output_tokens` |
| Rate limits | Per user, per minute and per hour, by plan, for every provider | `aro_gate` |
| Quotas | Daily requests per model per plan, credits, purchases (already in place) | `aro_authorize` |
| Serving | RunPod Serverless, scales to zero, billed per second | `training/serverless/aro-models.endpoint.json` |
| Training | The pod stops itself when done; resumable on spot pods; evaluation batched | `scripts/runpod_train.sh`, `train.py`, `evaluate.py` |
| Quantization | FP8 is opt-in and must pass the same quality gate | `serve.py`, `evaluate.py --current-base-url` |
| Tracing | One row per model call: trace id, user, model, tokens, latency, cost | `aro_usage_events` |
| Budget | Daily GPU budget with alerts at 50/80/100% and a circuit breaker | `aro_cost_settings`, `aro_log_usage`, `aro_gate` |

## 1. Model routing and caching

**Tiering.** With *ARO (Auto)*, the central router (`routeAroModel`) picks the model:
- **ARO 1.5** answers by default.
- **The coding, research or translation capability** is used only when the request clearly calls for it.
- **Vision** (planned) would be used only when the message has an image.

All four text models are LoRA adapters on one Qwen3-4B. A specialist costs the same GPU second as ARO 1.5; the credit prices only differ to reflect value. The paid backup API is used only when ARO's server fails before answering.

**Prompt caching.**
- **Claude (the user's key):** the agent marks the tool list and system prompt with an explicit `cache_control` breakpoint. Chat and the agent also set top-level automatic caching, so each new turn or step re-reads the earlier ones at about a tenth of the price. Claude only caches prompts above a model-dependent minimum size, so short chats simply don't cache.
- **OpenAI-compatible providers:** they cache long prefixes automatically.
- **ARO (vLLM):** `ENABLE_PREFIX_CACHING=true`. The system prompt and earlier turns are computed once per worker, which matters most for the agent, which re-sends a growing transcript each step.

**Response cache.** An ARO request is answered from `aro_response_cache` if all of these hold:
- it is one user message of up to 2,000 characters
- thinking is off
- the identical question (case and whitespace ignored) was answered by the same ARO model within `cache_ttl_seconds` (default 6 h)

The key is a SHA-256 of the model, the system prompt and the question. A hit:
- still counts toward the user's daily limit
- is logged with `status = 'cache_hit'` and costs $0

The app can send `cache: false` to force a fresh answer. Set `cache_ttl_seconds = 0` to turn caching off; this also empties the cache. Only answers from ARO itself are stored, never backup or bring-your-own-key answers.

**Semantic caching is deferred.** Matching *similar* questions needs:
- an embedding model on every request (more cost and latency)
- pgvector
- a similarity threshold

A wrong match returns a confidently wrong answer to a different question, and in a chat app most traffic is multi-turn, which no prompt cache can reuse anyway. Revisit it once `aro_usage_events` shows a large share of repeated single-turn questions that the exact-match cache misses.

## 2. Agent loop and context guardrails

Per run (one request to `aro-agent`), from the user's plan:

| | Free | Pro | Premium |
|---|---|---|---|
| `agent_max_steps` (model calls) | 15 | 25 | 40 |
| `agent_max_tokens` (input + output, all steps) | 150k | 600k | 1.5M |
| Time per run | 110 s (`AGENT_TIME_BUDGET_MS`) | same | same |

When a cap is hit, the run **pauses** and the user can tap *Continue*. That starts a new run, which is counted and rate-limited again. Nothing is lost: the state comes back to the app.

**Loop breaker.** If the model asks for exactly the same tool calls three times in a row, they aren't run again and the run pauses with a message.

**Context pruning.**
- **Agent:** old tool output is shortened. For ARO, the transcript is cut to fit its 32k window, dropping the oldest exchanges first, then shortening the largest file reads.
- **Chat:** ARO conversations are fitted to `ARO_CONTEXT_TOKENS` minus the answer budget. The newest messages are kept; if the last message alone is too long, its middle is removed. The meta frame reports `trimmed` when that happens.

**Token allowances (migration `20261207000000_aro_token_allowance`).** Plans can cap ARO tokens instead of counting requests:

| Free | Allowance |
|---|---|
| Every 3 hours (the window starts with the first message and refreshes 3 hours later) | 1.5M input, 0.5M output, 2M total |
| Per UTC day | 8M |
| Per calendar month | 60M |
| ARO Code tasks at once | 2 |
| Context window | 128K (capped by the model's own window: ARO 1.5 serves 32K today) |

Free has no daily request count on its models any more; per-answer length is 4,096 tokens, and long answers continue automatically. Only ARO's own models count: chats with the user's own Claude, ChatGPT, Gemini or Qwen key, and cached answers, are free. Tokens are counted by a trigger on `aro_usage_events`; `aro_token_check` runs before each ARO request (chat, ARO Code, jobs). When a cap is reached, the user is told which one and when it refreshes (HTTP 429 with `retry-after`). The Usage page shows the three meters. Pro and Premium have no token caps yet (set the columns on `aro_plans` to add them). The per-minute and per-hour request limits stay as spam protection.

**Admins (`ADMIN_UIDS`) have no limits:** no rate limits, no budget stop, no token allowance, no daily request counts (`aro_admin_authorize`; requests are still counted for the stats), no cap on ARO Code tasks at once, the model's full context window, and long answers continue for up to 20 rounds.

**Answer length.** ARO's `max_tokens` comes from `aro_plans.max_output_tokens`: Free 1,024, Pro 4,096, Premium 8,192. This cap is per model call, not per answer. When an answer reaches it (the provider reports `length`, `max_tokens` or `MAX_TOKENS`), ai-router asks the same model to continue from the last word and streams the continuation into the same message, up to 4 more times (`CONTINUE_ROUNDS`) and only within 100 s of the request. So a Free answer can be about 5,000 tokens long. Past that, the answer ends with "Say **continue** to get the rest." instead of stopping mid-sentence. The **Short answers** mode never continues. The extra calls count as one request toward the plan's daily limits.

**Rate limits.** These apply to every provider, so a single user can't flood the functions:

| Plan | Per minute | Per hour |
|---|---|---|
| Free | 6 | 60 |
| Pro | 20 | 400 |
| Premium | 40 | 1,000 |

Over the limit, the request gets a 429 with `Retry-After` before any model or quota is touched. Admins (`ADMIN_UIDS`) skip rate limits and the budget breaker and get the largest caps. The counters are fixed windows in Postgres (`aro_rate_counters`), safe under concurrency. If the database is unreachable, bring-your-own-key requests still go through; ARO's own models stay closed.

## 3. GPU and compute

**Serving: serverless, scale to zero.** The ARO models run on RunPod Serverless. The settings are in `training/serverless/aro-models.endpoint.json`.

| Setting | Value | Why |
|---|---|---|
| GPUs | 24 GB pools `AMPERE_24` (L4/A5000/3090), `ADA_24` (4090) | Qwen3-4B bf16 + 32k context fits; two pools for availability |
| Workers | min 0, max 2 | **$0 when idle**; at most 2 GPUs even under a spike |
| Idle timeout | 30 s | a worker stays warm for follow-up messages, then stops billing |
| FlashBoot + compile cache on the volume | on | cold start was 155 s the very first time; later cold starts skip the compile |
| Weights and adapters | on the network volume | no download per cold start |

Prices while a worker runs (flex):
- **24 GB Ampere:** about $0.00019/s ($0.68/h)
- **RTX 4090:** about $0.00031/s ($1.12/h)

The old 24/7 pod cost $0.89/h, about **$21/day**, even with no users. With serverless, the cost follows traffic. For example, 1,000 ARO replies a day at about 3 s of GPU each comes to roughly $1/day, plus cold starts.

The trade-off is the **first reply after a quiet period**. It waits for a cold start, from tens of seconds up to about 2 minutes. Ways to reduce it:
- **wake it while the user types** (on): the app and web call ai-router `{ action: 'warm' }` when a chat or Code Studio
  opens and when the user starts typing. If no worker is up, ai-router queues a one-token job so a worker starts
  while the message is still being written (`_shared/warm.ts`). It does nothing when a worker is already up or
  starting, when the endpoint is not RunPod Serverless, or when the balance is under `ARO_MODEL_MIN_BALANCE_USD`.
  It runs at most once per 20 s per endpoint (the clients also wait 25 s between calls). Cost: the worker starts a
  few seconds earlier than it would for the real message, plus one token.
- set `workers.min = 1` during busy hours (billed continuously)
- raise the idle timeout: with 30 s, a pause of more than 30 s between messages means another cold start. With
  300 s, a 24 GB GPU (about $0.7–1.1/h) costs up to about $0.06–0.09 extra after each burst of chat

**Batching.** vLLM batches concurrent requests on one GPU (continuous batching). `MAX_CONCURRENCY=30` lets one worker take 30 requests before the autoscaler adds a second. The evaluation step also sends its test questions in parallel (`ARO_EVAL_CONCURRENCY`, default 8), so a training run rents the GPU for minutes of evaluation, not the sum of every answer. Use `--concurrency 1` when you need clean latency numbers.

**Training pods.**
- `runpod_train.sh` no longer serves from the pod when it finishes. It copies the accepted adapters to `/workspace/aro/live` on the network volume, which the serverless endpoint reads at its next cold start. It then **stops the pod** with `runpodctl pod stop $RUNPOD_POD_ID`.
  - `ARO_AUTOSTOP=0` keeps the pod running.
  - `ARO_SERVE_AFTER=1` restores serving from the pod.
- A model with nothing new to learn is skipped. Before this change, a re-run retrained on yesterday's file.
- **Spot (interruptible) pods** are much cheaper and now safe. Training saves a checkpoint every `ARO_SAVE_STEPS` (default 100). Running the script again resumes an interrupted model from its last checkpoint. Create the pod as interruptible on the network volume's data center (EU-RO-1).
- A newly accepted model, for example the first coding adapter that beats ARO 1.5's general capability, must be added to the endpoint's `VLLM_EXTRA_ARGS` (`--lora-modules aro-code=/runpod-volume/aro/live/aro-code`). Until then the router answers with ARO 1.5.

**Quantization (opt-in, gated).** FP8 weights roughly halve memory and speed up decoding on Ada and Hopper GPUs (4090, L4, H100). That allows more concurrent requests per worker, or a smaller GPU. Try it like this:

```bash
# bf16 server on :8000 (as today), FP8 server on :8001
ARO_PORT=8001 ARO_QUANTIZATION=fp8 ARO_KV_CACHE_DTYPE=fp8 ./scripts/serve_vllm.sh &
python -m aro_training.evaluate --model aro-1.5 \
  --base-url http://localhost:8001/v1 --current-base-url http://localhost:8000/v1 \
  --candidate aro-1.5 --current aro-1.5 --api-key "$ARO_MODEL_API_KEY"
```

Adopt it only if the evaluation does **not** say "KEEP CURRENT" for a quality loss on any model. FP8 needs a tie or better, and no critical item may fail. To adopt it, set `QUANTIZATION`/`KV_CACHE_DTYPE` on the endpoint.

INT4 (AWQ/GPTQ) saves more memory but needs a quantized copy of the base model, and the LoRA adapters were trained on a different 4-bit format. Treat it as a separate experiment with the same gate. At 4B parameters the gain is small: the model already fits a 24 GB GPU with room for 32k context.

## 4. Cost monitoring and alerts

**Per-trace logging.** Every model call writes one row to `aro_usage_events`:
- `trace_id`: one per chat request or agent run; the app receives it in the `meta` frame and the agent's `usage` event
- user, surface (chat or agent), provider, model, served by, ARO model
- input, output and cached tokens, latency
- estimated cost to us
- status: `ok`, `error`, `cache_hit` or `stopped`

Prompts and answers are **never** stored there.

How the cost is estimated:
- **ARO (`served_by = 'aro'`):** latency × `gpu_usd_per_second`. This is an upper bound, because batching shares a GPU between requests.
- **Backup API:** tokens × `fallback_usd_per_mtok_in/out`. Set these to your backup provider's prices.
- **ARO's own OpenRouter (`served_by = 'openrouter'`, provider `aro`):** the exact price OpenRouter reports in the answer
  (`usage.cost`, in US dollars). If an answer has no price, tokens × `fallback_usd_per_mtok_in/out`. Needs migration
  `20270111000000`. See `docs/AI_PROVIDERS.md`.
- **ARO's own Felo, Relace and Amazon Bedrock (`served_by = 'felo'` / `'relace'` / `'bedrock'`, provider `aro`):** tokens × the price in
  `ARO_FELO_…`, `ARO_RELACE_…` or `ARO_BEDROCK_USD_PER_MTOK_IN/_OUT` (the default model's price when not set). If no price
  is known, tokens × `fallback_usd_per_mtok_in/out`. Needs migration `20270112000000`
  (Relace: `20270120000000`); before it, these calls log $0.
- **Bring-your-own-key** (including a user's own OpenRouter, Bedrock or other key): $0 to us, since the user's key pays;
  tokens are still recorded.

`aro_spend_daily` keeps the running total for each UTC day.

**Budget, alerts and circuit breaker** (`aro_cost_settings`):

| Setting | Default | Effect |
|---|---|---|
| `daily_budget_usd` | 5 | at this spend, Free-plan requests to ARO's models get a friendly 429 ("at capacity today"); paid plans continue |
| `hard_budget_usd` | 10 | every ARO request is refused until midnight UTC; bring-your-own-key is never blocked |
| `alert_thresholds` | 0.5, 0.8, 1.0 | each fires once per day: logged, and POSTed to `ARO_ALERT_WEBHOOK_URL` (Slack `text` / Discord `content`) |
| `gpu_usd_per_second` | 0.00031 | RTX 4090 flex rate; lower it if workers mostly land on the 24 GB Ampere pool ($0.00019) |
| `cache_ttl_seconds` | 21600 | response cache lifetime; 0 = off |

**Two more safety nets, outside the app:**
- the endpoint's `workers.max = 2` caps GPU spend at about $2.24/h whatever happens
- RunPod's account spend limit and low-balance notifications (billing page)

**Admin API** (`aro-admin`):
- `costs { days }` returns spend per day, per model and served-by, the heaviest users, cache hits and alerts.
- `updateCostSettings { patch }` changes the budget and rates.
- `upsertPlan` now also takes `requests_per_minute`, `requests_per_hour`, `max_output_tokens`, `agent_max_steps` and `agent_max_tokens`.

**Langfuse, Helicone and OpenTelemetry are deferred.** `aro_usage_events` already holds what those tools would show for cost: tokens, latency and cost per trace and per user. It lives in our own database, with no prompt contents leaving it. A hosted tracer would receive prompts and answers too, which needs a privacy review and a data processing agreement first. If you want one later, export `aro_usage_events` (or add an OpenTelemetry exporter in `logUsage`), keyed by the same `trace_id`.

## 5. Videos (ARO Video 1.1)

Videos render in the same CPU sandbox as code checks (RunPod Serverless, idle = $0). The sandbox runs a ready-made image
(`ghcr.io/affannamu/aro-sandbox`, public, pinned by digest) with Chromium, ffmpeg, HyperFrames and the fonts already inside, so
a render installs nothing. A 20 s 1080p video takes about 1–2 minutes of CPU time, including a cold start. That is
**under $0.01 per video** (measured 2026-12-06: a 20 s remake cost $0.008), plus one ARO 1.5 call for the storyboard.
A remake in another shape reuses the storyboard, so it makes no model call at all.
The engine is free for users (`aro_engines.credits_per_job = 0`). If videos become popular, set a credit price there.

**Storage that costs money while idle.** The network volume `aro-training` (80 GB, EU-RO-1) is billed every day, whether or not
anything runs: about **$0.19 per day, about $5.60 per month**. It is the largest steady cost on the RunPod account today.
Keep it while it holds training data or model weights you still need; delete it in the RunPod console once those are saved
elsewhere (for example on Hugging Face). On a prepaid account, RunPod can remove volumes when the balance reaches zero.

See docs/VIDEO_PIPELINE.md.

## 6. 3D models (ARO 3D 1.0)

Each model runs on a RunPod Serverless GPU (`aro-worker`, idle = $0). The cost is about **$0.065 on a warm worker**, and up to
**about $0.18** when the worker has to start cold (the 20 GB image loads first). Failed jobs return the user's credits, so their
GPU time is unpaid; with a 15% failure rate the worst case is about $0.20 a model.

The price is **80 credits** (`aro_engines.credits_per_job`). After payment fees that brings in ₦614–788, against a worst-case cost
of about ₦340 at ₦1,700/$. That is a 45% margin in the worst case and 82% warm. Never price it below 50 credits. The full
calculation is in docs/ARO_3D.md, "Price and profit".

## 7. Shorts from a video (ARO Clips 1.0)

ARO Clips runs in the same CPU sandbox (idle = $0). Finding the moments reads the whole video once: speech recognition
(Whisper small, int8) and face detection take roughly a quarter to a half of the video's length in CPU time, spread
over three workers at a time, so a 10-minute video costs about **$0.02**, plus one text-model call to choose the moments.
Each short is a 15–60 s encode of about 20–40 seconds: **under $0.005**. These are estimates from a local run; the first
paid live test will measure them.

The price is **20 credits** to find the moments plus **5 credits per short** (`aro_engines.credits_per_job` for
`video.clips` and `video.clip`), so 35 credits for three shorts. Failed steps return their credits. See docs/ARO_CLIPS.md.

## What you set once

- Supabase secrets:
  - `ARO_MODEL_BASE_URL = https://api.runpod.ai/v2/21xvi4emhujk1r/openai/v1`
  - `ARO_MODEL_API_KEY` = a RunPod API key restricted to the `aro-models` endpoint
  - optionally `ARO_ALERT_WEBHOOK_URL` (a Slack or Discord webhook)
- `ARO_CONTEXT_TOKENS`: leave it unset (32768) unless you change the endpoint's `MAX_MODEL_LEN`; the two must match.
- Budget: set `daily_budget_usd` and `hard_budget_usd` to what you're willing to spend.
