# Agent reliability: architecture review and roadmap

This review checks ARO's engine against five guardrail patterns: grounding, memory, plan and critique, long-horizon orchestration, and real-world feedback with strict schemas. For each pattern it records what exists today, the gap, and the order to build in. It's based on the code as of 2026-11-24.

**The engine today:**
- `ai-router`: streaming chat. It has no tools of its own.
- `aro-agent`: a GitHub coding agent with repository and web tools.
- Supabase Postgres (entitlements, usage, cost), Firestore (conversations, feedback, agent sessions), RunPod Serverless vLLM (ARO 1.5, Qwen3-4B with LoRA).

**Constraints that shape the design:**
- **Edge Functions** (Deno) stop after 150–400 s of wall time and cannot run Docker or subprocesses, so a code sandbox must be a separate service.
- **ARO 1.5 is a 4B model.** It follows long instructions poorly (the Hausa audit showed this). Guardrails must therefore be enforced by code, using vLLM guided decoding, validators and state machines, not by prompts.
- **Every extra model pass costs GPU seconds.** Planners and critics are applied selectively and stay within the existing cost guardrails (`docs/COSTS.md`).

Status: ✅ in place · 🟡 partial · ❌ missing

## 1. Grounding and verification

| Pattern | Today | Status |
|---|---|---|
| Strict RAG | **Phase 3 (done):** a real Knowledge Base. Upload PDF (text layer), Word .docx, text, Markdown, CSV, JSON or code, or paste text (`aro-knowledge`). Documents are split into ~1,800-character passages with overlap (`aro_kb_documents` / `aro_kb_chunks`, per user, service_role only). Search is hybrid: keyword search (`'simple'` text search, so Hausa, Yoruba and Igbo letters work) plus `pg_trgm`, plus `pgvector` bge-m3 vectors when `EMBEDDINGS_BASE_URL` is set, fused with reciprocal-rank fusion. A **confidence threshold** (query-word coverage, or cosine ≥ 0.5) decides what reaches the model; unrelated questions get no passages. With **"Docs only"** on and nothing relevant found, there is no model call and no charge, and ARO says it couldn't find it instead of guessing. **Product knowledge (done):** questions about ARO or the app (identity, plans and limits, chat features, Knowledge Base, Memory, the coding agent, privacy, provider keys, errors) get verified help articles from `_shared/aro_help.ts`, plus the user's live plan, prices, limits and usage today for plan questions (`aro_user_overview`). Narrow triggers, tested against ordinary questions that must not match; ARO chats only. **Still open:** re-embedding documents uploaded before embeddings were switched on. | 🟡 |
| Citation enforcement | **Phase 3 (done for the Knowledge Base):** passages are labelled `[K1]…`, and after the answer `verifyCitations` checks that every cited label exists and that the citing sentence's key words appear in that passage. In Docs-only mode an answer that cites nothing is flagged. Problems are shown under the answer, followed by a "From your documents" list. Web mode still only lists its sources. | 🟡 |
| Deterministic tools | **Phase 1 (done):** `calculate` and `date_math` for the agent and chat. `query_data` (read-only SQL over the user's data) is not built. | 🟡 |

**What to build:**
- **Knowledge store:** Postgres + `pgvector` + `pg_trgm` hybrid search. Tables `kb_sources`, `kb_chunks(embedding vector, tsv, …)`, with row ownership: global ARO knowledge (product, plans, language facts) plus each user's own documents. This makes the Knowledge Base screen real.
- **Embeddings:** a small, permissively licensed multilingual embedding model on the existing RunPod serverless setup (candidate: `BAAI/bge-m3`, MIT; it must pass the Data Engine license check). Keyword search through `pg_trgm` works from day one without it.
- **Strict-RAG router** in `ai-router`:
  - **When it applies:** a question in a covered domain (ARO product and support, the user's own documents, Nigerian-language facts).
  - **What happens:** it retrieves first, and the model answers only from the retrieved chunks, each tagged `[S1]`, `[S2]` and so on.
  - **Below the confidence threshold:** if the best score is below the threshold, there is no model call. The reply is "I don't have enough verified data on this", with an offer to search the web.
  - **Other questions:** open-domain questions keep their current behaviour (the model, or web search when asked).
- **Citation verifier:** after generation, check that every `[S#]` or `[n]` exists and every quoted span appears in its chunk. Drop or flag sentences that fail, and show the verification status in the meta frame.
- **Deterministic tools** for chat and the agent:
  - `calculate`: a safe expression evaluator, never `eval`
  - `date_math`: calendar and timezone logic
  - `query_data`: parameterised, read-only SQL over the user's own data through a Postgres function

  Maths and date questions are detected and routed to these tools, and the model only explains the result.

## 2. Memory (three tiers)

| Tier | Today | Status |
|---|---|---|
| Short-term | **Phase 3 (chat on ARO, done):** past 70% of ARO's input budget, the oldest messages are condensed into a summary instead of being dropped (`_shared/summary.ts`). Summaries are made in blocks of 8 messages and stored by a hash of the prefix they cover (`aro_conversation_summaries`, 30 days), so each block is summarised once and later turns reuse it. `fitToContext` remains as the safety net. Bring-your-own-key models have large windows and aren't summarised. **Still open:** the agent transcript still uses `compactTranscript`. | 🟡 |
| Long-term semantic | **Phase 3 (done):** opt-in memory, **off by default** (`aro_memories`, `aro_memory_settings`). When on: "remember that…" / "from now on…" saves, and "forget…" deletes. Durable facts the user states about themselves (name, work, language, answer preferences, standing rules) are extracted by one small call from the user's own words only, never documents, web pages or answers. Sensitive categories are excluded, and near-duplicates are skipped. Each turn gets the newest rules and preferences plus the entries that match the message. Settings → Memory shows every entry with delete and delete-all. Answers that use memory are never cached. | ✅ |
| Episodic / procedural | **Phase 2 (agent, done):** `aro_agent_episodes` (per user and repository, service_role only, RLS on) logs declined actions with the user's reason, commits held back by review, loops, and failed runs. The newest 8 are put in the agent's system prompt at the start of every run on that repository. The newest 50 per repository are kept, for 90 days at most. **Still open:** CI failures after a push, chat 👎 corrections, and similarity search (Phase 3, with embeddings). | 🟡 |

**What to build:**
- **Rolling summary:** at about 70% of the model's context, summarise the oldest turns into a pinned "conversation so far" message, kept in the conversation document so it's computed once. Same for the agent transcript, replacing truncation with a summary of earlier steps.
- **`memories` table** (pgvector, per user):
  - **Writes:** extracted from conversations (preferences, stable facts, rules) only with the user's consent.
  - **User control:** visible and deletable in Settings.
  - **Reads:** the top-k are retrieved into the system prompt each turn.
- **`episodes` table:**
  - **What goes in:** agent run outcomes (failures, reverted changes, CI failures after a push) and user corrections (👎 with a correction).
  - **When it's read:** before an agent run, or a chat on the same topic, the most similar episodes are retrieved as "past mistakes to avoid".

## 3. Reasoning: plan and self-critique

| Pattern | Today | Status |
|---|---|---|
| Plan-and-solve | **Phase 2 (done):** the agent explores freely, then must call `set_plan` (goal + up to 12 steps, schema-validated) before any change: `write_file`, `edit_file`, `delete_file`, `commit_and_push` and `create_pull_request` are refused until a plan exists for the current request. A new user message makes the plan stale until it is updated. The plan is repeated in the system prompt every turn, and the app shows it as a live checklist. A model that never plans gets a minimal plan from the task after 2 refusals, so the run never stalls. | ✅ |
| Evaluator-optimizer | **Phase 2 (done):** before `commit_and_push` runs, a fresh-context reviewer (same model, strict rubric in `_shared/review.ts`) sees the request, the plan and the real unified diff (`_shared/diff.ts`), and answers through a schema-validated `submit_review`. Blocking problems hold the commit back and go to the agent to fix, for up to 2 rounds, then it may commit with the notes attached. Minor notes are passed on. A reviewer that errors never blocks. In chat, answers with 30+ lines of code get the same second check, and its findings are appended under the answer; answers with findings are not cached. The **offline** quality gate (`evaluate.py`) still guards model versions. **Limit:** a 4B reviewer catches obvious flaws only. | ✅ |

**What to build:**
- **Planning step** in the agent before any tool runs:
  - **Plan format:** a JSON execution plan, `{goal, steps:[{id, action, tool?, success_check}], risks, needs_confirmation}`, enforced with vLLM guided decoding for ARO and JSON-schema output for bring-your-own-key models.
  - **Display:** the plan is shown to the user and becomes the state machine's step list (pattern 4).
- **Critic** for critical outputs: code diffs before `commit_and_push`, multi-step analyses, and long code answers in chat.
  - **The rubric:** correctness, matches the plan, no secrets, tests considered, no invented APIs.
  - **On failure:** one revision round, then the result goes out with the critic's concerns attached.
  - **Who reviews:** the same model with a strict rubric by default. The user's stronger model can be used when they have one.
  - **Limit:** a 4B critic catches obvious flaws only. Its value is bounded until ARO 2.0.

## 4. Long-horizon tasks: state machine and checkpoints

| Pattern | Today | Status |
|---|---|---|
| Graph orchestration | **Phase 1 (done):** an explicit state machine in `aro-agent/handler.ts`: `resolve_confirmation → model → tools →` `completed` \| `paused` \| `awaiting_confirmation` \| `failed`. Transient model errors retry 3 times with backoff (1 s, 2 s, 4 s); 3 consecutive all-invalid tool batches end the run as `failed` with a report. The step, token and time caps and the repeated-call breaker still apply. Plan, verify and critique states come in Phases 2 and 4. | ✅ |
| Persistent checkpoints | **Phase 1 (done):** the state is saved to Postgres (`aro_agent_checkpoints`, service_role only, RLS on) after every step, and the app keeps its copy. On *Continue* the newer checkpoint wins, so a run killed mid-way resumes from its last step. Another user can't load it. Checkpoints are kept 30 days. | ✅ |
| Dropped connections | The stream from `aro-agent`, `aro-studio` and `ai-router` sends an SSE comment line (`: keepalive`) at once and then every 5 s, so a long model call no longer leaves the connection silent until a proxy or the phone closes it. Every client reads only `data:` lines, so the pings are ignored. Each task's first run now sends a `sessionId`, so the server checkpoint can be found even when the app never got a state back; `aro-studio` (Workspace) now recovers its newer checkpoint by session id too, as `aro-agent` does. If the connection still drops (phone locked, network changed), ARO Code and Workspace show "The connection to ARO dropped…" with **Continue** instead of the raw error. When no state came back during the dropped run, Continue sends the cut-off message again with `resend: true`: the server ignores it if it recovers a newer checkpoint (which already has it) and starts from it otherwise, so the message is never doubled. The web Code screen does the same: a stream that breaks, or ends without its final `done` / `[DONE]`, counts as a dropped connection (`apps/web/src/lib/agent_stream.ts`). | ✅ |
| Human-in-the-loop | **Phase 1 (done):** the run stops in `awaiting_confirmation` with a summary of exactly what will happen before: opening a pull request; a direct push to the base branch; deleting files; touching CI, env, secrets, infra or migrations; or changing more than 20 files. The app shows **Approve / Decline**. Declining, or typing a new message, tells the model the step was not approved, and calls after it in the same batch are not run. | ✅ |

**What to build:**
- **Explicit state machine** in `aro-agent`:
  - **States:** `PLAN → (CONFIRM_PLAN) → EXECUTE_STEP → VERIFY_STEP → CRITIQUE → (CONFIRM_ACTION) → COMMIT → DONE | FAILED | ESCALATED`
  - **Transitions:** each state has entry and exit conditions and a per-state retry limit (3). After that the run ends gracefully with a report, never an open loop.
  - **Implementation:** a small custom engine in TypeScript. LangGraph doesn't run in Deno Edge Functions.
- **Checkpoints:** an `agent_runs` / `agent_checkpoints` table in Postgres, written after every tool call (state, step index, staged edits, transcript summary). *Continue* resumes from the last checkpoint even if the app never received the final state.
- **Confirmation gates:**
  - **When:** a tool policy marks actions as `confirm`: deleting files, pushing to the base branch, changing more than N files, workflows/CI or secrets files, opening or merging PRs.
  - **How:** the run pauses in a `CONFIRM_ACTION` state with a summary of exactly what will happen, and resumes only after an explicit approval from the app.

## 5. Real-world feedback and strict schemas

| Pattern | Today | Status |
|---|---|---|
| Sandbox execution | **Phase 4 (done):** a RunPod Serverless **CPU** endpoint (`aro-sandbox-cpu`, 4 vCPU, scale to zero) runs `infra/sandbox/handler.py`. The agent gets `run_in_sandbox` (a shell command on the working branch plus staged changes), `run_python` and `sandbox_result` (collects a job that outlived the call, only for this session's jobs). Isolation: one job per container, then the worker restarts; commands run as an unprivileged user with an empty environment (no RunPod or GitHub credentials; root's `/proc/*/environ` is unreadable); per-job timeout of 300 s or less; output capped; 6 jobs per request. The repository arrives through GitHub's short-lived tarball redirect, so the user's token never leaves Supabase. Node 22 and Go install on demand. **Verify step:** before `commit_and_push`, the repository's standard test command (npm, yarn or pnpm `test`, pytest, `go test`) runs on the staged changes; failing tests hold the commit back (2 rounds at most, then it may commit with the failures noted), and test results go to the reviewer and the episodic log. Not on by default: network egress filtering (packages need internet), and monorepo test discovery below the root (the agent can still run any command). | ✅ |
| Strict structured outputs | **Phase 1 (done):** every tool call is validated against its JSON Schema (`_shared/schema.ts`; `additionalProperties: false`, types, enums, lengths, patterns) before it runs. Invalid calls and unparseable JSON are never executed: the model gets the exact errors back. Agent state is normalised by `parseState`. **Still open:** vLLM guided decoding for ARO tool calls, and typed SSE frames. | 🟡 |
| Deterministic maths and dates | **Phase 1 (done):** `calculate` (an exact parser with no `eval`: + − × ÷ ^ %, `of`, factorial, sqrt/log/trig/round…) and `date_math` (today in any timezone, add, diff, weekday). The agent has both as tools. In chat, `ai-router` evaluates a bare expression directly; for word problems it runs a short tool pass (3 rounds at most) before answering. The verified values go to the model, which explains them instead of computing. Date answers are never cached. | ✅ |

**What to build:**
- **Sandbox service:**
  - **Where:** a separate isolated runner. Recommended: a **RunPod Serverless CPU endpoint**, one container per job, with no secrets, a CPU, memory and time limit, the repository checked out at the working branch, and outbound network limited to package registries. The alternative is a hosted sandbox (e.g. E2B), which needs a vendor account and a key.
  - **Tool:** `run_in_sandbox(command)` returns the real exit code, stdout and stderr.
  - **When it's used:** in the state machine's `VERIFY_STEP` (run tests or a linter) before commit. The same runner backs `calculate` for heavy maths and Python data work.
- **Schemas everywhere:**
  - **Tool arguments:** each tool's JSON Schema is validated with a real validator before execution. Invalid calls go back to the model as a structured error (at most 2 retries), never executed.
  - **ARO tool calls:** vLLM guided decoding forces valid JSON.
  - **Internal frames and state:** typed and validated (agent state, SSE frames, plan and critic outputs).
  - **Python side:** the training and evaluation side already uses typed dataclasses; add Pydantic where data crosses process boundaries.

## Order of work

Each phase builds on the one before and ships independently, with tests.

| Phase | Build | Why first | Size |
|---|---|---|---|
| **1. Foundation** ✅ (guided JSON still open) | Agent state machine + Postgres checkpoints + confirmation gates · strict schema validation of tool calls (+ guided JSON for ARO) · deterministic `calculate` / `date_math` tools for the agent and chat | Everything else (plans, critics, sandbox steps, retries) plugs into the state machine. Schemas stop malformed calls today. Calculator and date tools remove a whole class of hallucination cheaply. | M |
| **2. Plan and critique** ✅ (similarity search for episodes moves to Phase 3) | JSON plan step (shown to the user; it becomes the step list) · critic before commit and for long code answers · episodic log of agent failures and corrections, checked before runs | Needs the Phase 1 state machine. It turns the agent from act-first into plan → act → check. | M |
| **3. Knowledge and memory** ✅ (embedding endpoint and global product knowledge still open) | `pgvector` + `pg_trgm` knowledge store · real Knowledge Base (upload, chunk, embed) · strict-RAG router with confidence threshold · citation verifier · rolling summaries at 70% · long-term `memories` with consent | The largest piece, and it needs product decisions: which domains count as "ours", and the memory consent design. | L |
| **4. Real execution** ✅ | Sandbox runner (RunPod CPU serverless) + `run_in_sandbox` · tests run in `VERIFY_STEP` before commit · Python for heavy data and maths | Needs infrastructure and a vendor or isolation decision. Plugs into the Phase 1 state machine. | M–L |

## Decisions

1. **Strict-RAG domains:** decided for Phase 3: the user's own Knowledge Base documents, on demand ("Docs only"). ARO product and support knowledge is still open.
2. **Sandbox:** decided: a RunPod Serverless CPU endpoint (`d1900mbmdmr09b`; cpu3g/cpu3c, 4 vCPU, $0.14–0.20/hr while running). Supabase needs `SANDBOX_URL=https://api.runpod.ai/v2/d1900mbmdmr09b`; it uses the existing RunPod key (`ARO_MODEL_API_KEY`) unless `SANDBOX_API_KEY` is set.
3. **Long-term memory:** decided: opt-in (off by default), with Settings → Memory.
4. **Embedding model:** deployed: `BAAI/bge-m3` on its own scale-to-zero load-balancer endpoint (`cyxa5y1dyqg8q8`, stock `vllm/vllm-openai:v0.32.0`, AMPERE_24/ADA_24, $0.75–1.34/hr while running, about 100 s cold start). Supabase needs `EMBEDDINGS_BASE_URL=https://cyxa5y1dyqg8q8.api.runpod.ai/v1`. It uses the existing RunPod key unless `EMBEDDINGS_API_KEY` is set. Chat waits at most 6 s for a query embedding, then uses keywords. Documents added before it was set up stay keyword-searchable.

## Coding agent: working like a professional agent (A and B)

- **A — experience (done):** every step carries its full input and output (the app opens each step, with copy buttons; consecutive steps group into "Ran N steps"); `ask_user` multiple-choice questions with a recommended option (the run waits in `awaiting_input`); messages sent while ARO works wait in a numbered list ([MESSAGE_QUEUE.md](MESSAGE_QUEUE.md)), and work ends with a report ([FINAL_REPORT.md](FINAL_REPORT.md)); live timer, context meter and branch/PR chip; ARO says what it found and what it will do next before each step.
- **B — smarter work (done):**
  - `grep` and `find_files` over EVERY file: the Edge Function downloads the branch through GitHub's short-lived tarball link, unpacks it in memory (`_shared/repo_snapshot.ts`, ~60 MB of text max, binary and >512 KB files skipped) and layers the staged edits on top. No sandbox, no cost; one download per request, refreshed after a commit. Slow-regex patterns are refused.
  - `git_history`: recent commits for a path, or one commit's files and diff.
  - `run_in_sandbox` takes up to 8 `commands` in one job (one cold start), each echoed with its exit code.
  - Tool calls from a small model are repaired (code fences, text around the JSON, trailing commas, smart quotes, double encoding), and `<tool_call>{…}</tool_call>` written into the text is recovered (known tools only).
  - Diagnose first: for bugs, the 2–3 likeliest causes are checked with evidence before the fix, and the user is told which cause it was.
- **C — built, not launched (needs money):** the persistent workspace server (`infra/workspace/server.py`, per-session Linux users, re-sync only when the branch moves, tested) and the agent's use of it (`WORKSPACE_URL` + `WORKSPACE_TOKEN`, serverless sandbox as the fallback); an optional stronger agent model (`ARO_AGENT_BASE_URL` + `ARO_AGENT_MODEL`, ARO 1.5 as the fallback). Costs and launch steps: `infra/workspace/README.md`. Browser checks (mode `browser`, `check_in_browser`) were added to the sandbox handler on 2026-12-01 (endpoint version 5 with screenshots, Flutter apps and steps; handler SHA-256 `38bad1be…`). To redeploy the handler, push the commit and send the output of `python3 infra/runpod/backup/sandbox_env.py <commit>` as the endpoint update: workers download `handler.py` at that commit and refuse it unless its SHA-256 matches (since 2026-12-14; before, the handler itself was sent in the env). FlashBoot couldn't be enabled on the sandbox: the account's plan allows 3 FlashBoot endpoints, all in use.

## ARO Verified answers

With **Verify** on (chat bar), after the answer streams ARO fact-checks it (`_shared/verify.ts`):

1. A fresh-context check lists the answer's key factual claims (up to 6, schema-validated; opinions, advice and code are skipped).
2. Evidence: a web search per claim (up to 3; the free DuckDuckGo/Wikipedia fallback works without keys), de-duplicated, the top two pages read, plus the user's Knowledge Base passages the answer used.
3. A separate check marks each claim supported / contradicted / unclear **from the sources only**, citing the deciding source. A verdict without a valid source counts as unclear.
4. Confidence is computed from the verdicts by fixed rules, never from the model's opinion of itself: any contradiction → Low; all supported → High; some supported → Medium; none → Low.
5. A "**ARO Verified — confidence: …**" summary with ✓/✗/? per claim and the sources is added under the answer (saved with the chat), plus a `verification` frame for the app. Verified answers are never cached.
6. Anything failing never blocks the answer; the user is told it couldn't be checked.

Works with every provider (Claude, ChatGPT, Qwen and ARO check their own answers; Gemini's native API is checked by ARO). It costs nothing until used: each verification is three extra model calls and a few free web lookups.



## Skills (working methods)

ARO Code follows short, proven methods written as `SKILL.md` files (open Agent Skills format) in
`supabase/functions/_shared/skills/`. For each request, the two best-matching skills, scored by whole-word triggers with
security weighted higher, are added to the system prompt in full, together with "verify before saying done", which is
always on. The others are listed by name and description and can be opened with the `read_skill` tool. The app shows
which skills are being followed. `bundle.ts` is generated by `build.ts`; `tests/skills_test.ts` fails if it is out of date.

Skills now (17): systematic-debugging, test-driven-development, verification-before-completion (always on),
planning-a-change, responding-to-review, safe-refactoring, security-check, spec-driven-development, library-docs, and
from ECC (affaan-m/ECC, MIT, adapted and rewritten for ARO's tools): fixing-build-errors, search-first, api-design,
database-migrations, error-handling, flutter-dart, git-workflow and reviewing-code. Build errors, Flutter and code
review requests weigh double, so they win over the general debugging skill when they apply.

## Planner (after ECC's planner agent)

`set_plan` takes more than a goal and steps: `complexity` (small / medium / large), `requirements`, `patterns` (existing
code to mirror), per-step `files`, `check` and `risk`, `testing`, `risks` (each with a level and mitigation) and
`success_criteria`. Small plans keep the short form.

A large plan, or one with a high-risk step or risk, waits for the user before any change runs: the plan is shown as a
question with "Approve the plan" (recommended) and "Change the plan". Typed approvals ("yes", "go ahead", "lgtm") count;
a reply with "but", "change", "instead" or "don't" does not. Until the plan is approved, write, edit, delete, commit and
sandbox tools are refused with "this plan needs the user's approval first". Approval is tied to the plan's goal and
step titles: status updates don't ask again, a new or changed plan does. GitHub mode (no one watching) never waits.
The app's plan card shows the size, files and risk per step, requirements, risks, testing and "Done when".

## Pre-commit review checklist (after ECC's code-reviewer)

The fresh-context reviewer of the staged diff now works through a checklist, most serious first: security, data loss,
bugs, tests, performance, quality. Each issue carries a `category`, a `confidence` (0-100) and, for a blocker, `failure`
(the input or situation and the wrong result). Filtering in `_shared/review.ts`: issues under 50% confidence are dropped,
blockers under 80% become notes, and "quality" issues never block. Answers without the new fields still work, and an
invalid answer never blocks the commit.

## Screenshots that the model refuses

A small model asked for screenshots sometimes answers "I can't take screenshots or interact with external systems"
instead of calling `check_in_browser`. That happened on a Unity repository on 2026-12-20. `aro-agent/preview.ts`
catches it. When the user asked for screenshots and the reply refuses with no tool call, the run is sent back once
with what is true for that repository, worked out from its files:

- **A website or a Flutter app:** "call check_in_browser now".
- **A Unity, Godot or Unreal game, a native Android or iOS app, or anything else:** the browser check can't open it.
  The model is told why (a Unity game needs the Unity editor; a native app needs an emulator), to say so in one or two
  sentences, and not to claim it scanned files it didn't open.
- **No sandbox:** for a website or Flutter app, it says that.

Tests: `supabase/functions/tests/screenshot_guard_test.ts`.


## Runs that keep going

Things that used to end a run, or mislead the user, for no good reason (`tests/keep_working_test.ts`, `tests/sandbox_test.ts`):

- **Tool calls written as text.** Some models put `<tool_call>{…}</tool_call>` in their reply. ARO reads them even when the
  JSON has code escapes such as `Don\'t` or `\$name`, raw new lines, or no closing tag. A call to a known tool that still
  can't be read (usually cut off) is not run and not shown; the model is asked to send it again.
- **Asking for a go-ahead twice.** When the newest message is a yes, or the user asked for non-stop work, a reply that only
  asks "Would you like me to proceed?" is sent back to do the work (at most twice in a row). A real choice ("A or B?")
  still goes to the user, "ask me first" switches this off, and approval cards are unchanged.
- **Packages that can't be installed.** Setup and tests have separate exit codes (97: setup failed). The app says "Tests did
  not run", not "Tests failed". The commit goes on with that note, unless it changes a package file: then it is held back.
- **pnpm and yarn.** `corepack enable` crashed because its install folder did not exist; it is now created first.
- **Pull requests.** With nothing committed, the call is refused straight away instead of asking for approval first.
- **Long jobs.** A round that reaches its step or time limit starts the next one by itself, unfinished code is sent back
  before a commit, and a reply doesn't end the run while plan steps are open: [BIG_JOBS.md](BIG_JOBS.md).
- **Plans.** `set_plan` accepts small mistakes in form ("completed", a step as plain text, text that is too long).
