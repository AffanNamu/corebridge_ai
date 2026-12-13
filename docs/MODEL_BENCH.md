# ARO Code model test

The model test answers one question: **which model should power ARO Code, and can a plan make money with it?**

It runs the real ARO Code agent (`aro-agent/handler.ts`) with each model you want to compare. Every model gets the same
six small coding tasks on made-up projects. A script then checks each result. The report gives, for each model:

- how many tasks it got right
- how many it finished at all
- how long a task took on average
- what a task cost on average, and what each *correct* task cost
- how many tasks a monthly plan can include and still keep your chosen profit

No real repository is read and nothing the model writes is ever run. The "GitHub" the agent sees is an in-memory fake
(`_shared/fake_github.ts`). Only calls to the model provider leave the server.

## The six tasks

| Task | What the model must do | How it is checked |
|---|---|---|
| `fix-bug` | Fix a cart total that skips the first item | The loop starts at the first item and the rest of the file is intact |
| `readme` | Write a README for a small notes app | It explains install, dev and test using the real script names |
| `rename` | Rename `getUser` to `fetchUser` in three files | The old name is gone everywhere and the new one is used |
| `add-function` | Add `slugify` to a Python file, with a test | The function and a test for it exist |
| `config` | Change the port from 3000 to 8080 | Both the config file and the deploy guide say 8080 |
| `explain` | Explain a small to-do API | It answers in words and commits nothing |

The tasks live in `supabase/functions/aro-jobs/bench_tasks.ts`.

## Before the first run: add a key

Model keys go **only** in Supabase secrets. Never put them in the app, in chat or in a file.

1. Open the Supabase dashboard for the project, then **Edge Functions → Secrets**.
2. Add the secret for the service you want to test:

| Service | Secret name | Notes |
|---|---|---|
| OpenRouter | `BENCH_OPENROUTER_KEY` | Many models with one key. Reports the real cost of every call. |
| AgentRouter | `BENCH_AGENTROUTER_KEY` | Test use only. Its tasks are made up, so no private code is sent. |
| Anthropic | `BENCH_ANTHROPIC_KEY` | Claude models. Prices are known, so cost is exact. |
| ARO 1.5 | none | Uses the RunPod endpoint ARO already has. |

You can delete a `BENCH_*` secret at any time; only the model test uses them.

## Running a test

In the app: **Models & Plan → Admin → Model tests** (the Admin button shows only for the ARO admin).

1. Pick a service and type the model name exactly as that service spells it (for example `qwen/qwen3-coder` on
   OpenRouter, or `claude-haiku-5-5` on Anthropic). Add up to six models.
2. Optional: type the price per million input and output tokens. Without it the test uses the cost the service reports
   (OpenRouter), Anthropic's list price for Claude models, or says "unknown".
3. For ARO 1.5, optional: the GPU price per second, so the report can put a cost on it. The current figures are in
   `docs/COSTS.md` (RTX 4090 about $0.00031/s, 24 GB Ampere about $0.00019/s).
4. Set the plan maths: plan price per month (default $10), the share lost to app stores and payments (default 15%) and
   the profit you want to keep (default 50%).
5. Press **Run test** and confirm. The test runs in the background; pull down on the list to refresh. Each model takes
   a few minutes.

Only the ARO admin can start a test. The server refuses everyone else and hides it from their list of job types.

## What a run costs

A run makes real model calls, billed by each service to the key you added. Six tasks usually use between 50,000 and
300,000 tokens per model, depending on how much the model reads and retries. At Claude Haiku 5.5 prices ($0.10 in,
$0.50 out per million) that is a few cents per model; at Claude Opus 5.5 prices ($4 in, $20 out) it can be over a
dollar per model. ARO 1.5 spends RunPod GPU time from the RunPod balance.

## Reading the report

`tasks per month` is worked out as

```
plan price × (1 − fees) × (1 − profit) ÷ average cost per task
```

So with a $10 plan, 15% fees and 50% profit, there is $4.25 a month to spend on model calls. A model that costs $0.03
a task gives 141 tasks a month. Pick the model with the best mix of right answers and tasks per month, then set it as
ARO Code's hosted model with the `ARO_AGENT_BASE_URL`, `ARO_AGENT_MODEL` and `ARO_AGENT_API_KEY` secrets.

## For developers

- Engine: `supabase/functions/aro-jobs/bench_engine.ts` (`bench.models`, one agent round per job step, so long runs
  survive the function's time limit).
- Job input: `{ candidates: [{ provider, model?, label?, base_url?, key_env?, price?, usd_per_second? }], tasks?,
  plan_usd?, fees?, margin? }`. `provider` is `openrouter`, `agentrouter`, `anthropic`, `custom` or `aro`. A `custom`
  provider needs a public `https` `base_url` and a `key_env` named `BENCH_…`.
- Output: `{ results, summary, settings, report }`, plus a Markdown asset with the report.
- Tests: `cd supabase/functions && deno test -A tests/bench_engine_test.ts`; app: `flutter test test/model_tests_test.dart`.
- Database row: `supabase/migrations/20261219000000_aro_bench_engine.sql`.
