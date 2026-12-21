# ARO Skills Platform: shared skills, any model, many workers, live actions

**Status: stage 1 (ARO Discuss), most of stage 2 (registry and one executor) and the core of stage 3 (your own keys on the server) are built, and stage 4 has begun (tool usage is recorded); the rest is a proposal.**
See section 11 for what each stage has. This document answers four engineering notes together, because they need the
same foundation:

1. Universal Skills Engine, model-independent execution and multi-agent orchestration
2. Token optimisation, execution efficiency and credits
3. Universal Agent Skills Framework across Chat and Code
4. Action Engine and Live Browser

The principle is **models provide intelligence; ARO provides skills, tools, execution and orchestration.** Most of the
pieces already exist in this repository, so the plan is to connect them, fill the real gaps, and add no second router,
second tool registry or second job system.

Every capability below has one of these statuses, used throughout:

| Status | Meaning |
|---|---|
| **Works** | Implemented and verified (tests, and a live run where it matters) |
| **Partly** | Implemented but limited, or not fully verified |
| **Missing** | Not built |
| **Planned** | Designed here, not built |

---

## 1. Audit: what exists today

### 1.1 Models and routing

| Component | Status | Where | Notes |
|---|---|---|---|
| Provider adapters | **Works** | `_shared/llm/tool_chat.ts`, `chat_stream.ts`, `types.ts` | One tool-calling turn normalised across Anthropic (Messages API) and Chat Completions (OpenAI, Qwen, Gemini's OpenAI surface, ARO on vLLM). Provider-specific data (Gemini thought signatures, Claude thinking blocks) is replayed exactly. **This is already the model gateway.** |
| Central ARO router | **Works** | `_shared/aro.ts` | Picks general, coding, research or translation; checks the plan (`aro_authorize`); falls back to ARO 1.5, then the backup. |
| BYOK (Claude, OpenAI, Gemini, Qwen) | **Partly** (stage 3 moved keys to the server; this row is the audit before it) | `llm/providers.ts`, app `api_providers_screen.dart` | Keys are stored in Firestore (owner-only rules) and **sent from the app with every request**. They are not encrypted on the server, so background jobs can't use them, and there are no custom base URLs or self-hosted endpoints. Good: a BYOK request only ever goes to the user's own provider, so there is no silent switch to an ARO-funded model. |
| Model capability profiles | **Missing** | | Nothing records whether a model supports tools, vision, streaming or its context size. Code branches on provider names instead. |
| Models without tool calling | **Missing** | | Such models can chat but can't use tools. |

### 1.2 Skills and tools

| Component | Status | Where | Notes |
|---|---|---|---|
| Skills (working methods) | **Works**, ARO Code only | `_shared/skills/` (17 SKILL.md files, Agent Skills format) | Progressive loading is already in place: the best two matches are loaded in full, the rest as one-line entries, with `read_skill` to open more. |
| ARO Code tools | **Works** | `aro-agent/tools.ts` | 27 tools: files, grep, patch, git, pull requests, CI, web, sandbox, browser check, Python, environment, docs lookup. |
| Workspace tools | **Works** | `aro-studio/handler.ts` | MCP tools, ARO Bridge (the user's computer), cloud Blender, connection checks. |
| Chat tools | **Partly** | `ai-router/handler.ts` | Chat has no tool loop. It fetches first (web, knowledge, connected-tool reads, calculations), then answers in one call. Big jobs go to the orchestrator. |
| One shared registry | **Missing** | | Three separate tool lists. Skills can't be used outside ARO Code. |
| Connectors | **Works** | `_shared/connect/`, `_shared/integrations/` (docs/ARO_CONNECT.md) | MCP, OAuth, OpenAPI and GraphQL compilers, custom connectors, operation classes (`read`, `write`, `admin`, `destructive`, `financial`), a tool firewall, pinned egress (SSRF and DNS rebinding closed), activity limits, audit, and `find_tools` progressive loading. |
| Dependency install safety | **Works** | `_shared/tooling/` (docs/ARO_ENVIRONMENTS.md) | Catalogue with vendor checksums, registry checks, look-alike names, install scripts off. |

### 1.3 Execution, orchestration and background work

| Component | Status | Where | Notes |
|---|---|---|---|
| Jobs and plans | **Works** | `aro-jobs`, migration `20261202000000_aro_jobs.sql` | Plans of jobs with dependencies, leases, any number of runners at once (`FOR UPDATE SKIP LOCKED`), one SQL function per state change with an event row, idempotency keys, deadlines, credits reserved, captured and released, Realtime progress. **This is the worker runtime.** |
| Orchestrator | **Partly** | `_shared/orchestrator.ts` | v1 is rule-based. It recognises research, documents, video, 3D, images and clips, and proposes a plan card. It never splits a task into parallel workers. |
| Multi-agent fan-out | **Missing** | | No model-written plans, no worker engine, no merge step. Jobs have no parent job (only a plan). |
| Agent state machine | **Works** | `aro-agent/state.ts` | Runs end as `completed`, `awaiting_confirmation`, `awaiting_input`, `paused` or `error`. State returns to the app, and **Continue** resumes it. |
| Background builds | **Works** for code | `aro-jobs/code_engine.ts` (docs/ARO_CODE_BACKGROUND.md) | Builds run round after round with the app closed. The GitHub token is sealed per build (`_shared/secret_box.ts`, AES-256-GCM, bound to the job id). Builds wait for answers and resume. |
| Sandbox | **Works** | `_shared/sandbox.ts`, `infra/sandbox` | RunPod Serverless CPU, one job per container, no credentials. Modes include repo, python, browser, video, blender, speech and clips. |
| Browser | **Partly** | sandbox `browser` mode, `check_in_browser`, `_shared/screenshots.ts` | One-shot Playwright runs: build, serve, open pages and take screenshots. No session that lasts, no live view, no take-over. |
| Computer use | **Partly** | `aro-bridge`, `_shared/bridge.ts` | Runs scripts and local HTTP services on the user's own computer (for example Blender). No screen control. |
| Push notifications | **Missing** | | The app shows a task's state when it is opened. |

### 1.4 Tokens, costs and credits

| Component | Status | Where (docs/COSTS.md) |
|---|---|---|
| Prompt caching (Claude `cache_control`, OpenAI automatic caching, vLLM prefix caching) | **Works** | `llm/chat_stream.ts`, `llm/tool_chat.ts` |
| Exact-match response cache for single-turn ARO questions | **Works** | `aro_response_cache`, `_shared/cost.ts` |
| Rolling conversation summaries; context fitting | **Works** | `_shared/summary.ts`, `fitToContext` |
| Agent transcript compaction, step, token and time caps, loop breaker | **Works** | `aro-agent/state.ts`, `handler.ts` |
| Per-call usage trace (tokens, cached tokens, latency, cost, `surface` chat, agent or job) | **Works** | `aro_usage_events` |
| Plans, credits, token allowances, refunds; credits reserved, captured and released on jobs | **Works** | `aro_authorize`, `aro_refund`, `aro_token_check`, `aro_job_*` |
| BYOK chats free of ARO tokens | **Works** | `aro_token_check` |
| Infrastructure metering separate from model tokens (sandbox seconds, searches, browser minutes, storage) | **Missing** | Only model calls are recorded. Sandbox and search costs are not attributed to a task. |
| Budget for a whole multi-step task | **Missing** | Caps are per run or per job, not per plan. |
| Small model for simple subtasks | **Missing** | ARO serves one size (4B adapters). BYOK uses the single model the user picked. |
| Web page and document extraction cache | **Missing** | The same page is fetched and extracted again in each run. |
| "Already read, unchanged" for repeated file reads in the agent | **Missing** | Old tool output is shortened, but a re-read sends the whole file again. |

### 1.5 Documents and outputs

| Output | Status |
|---|---|
| Markdown, PDF, DOCX, ZIP export | **Works** (`export-artifact`) |
| XLSX, PPTX | **Built, preview** (`sheet.xlsx`, `slides.pptx`; stage 6) |
| Research reports with checked claims | **Works** (`research.report`, `_shared/verify.ts`) |
| Images, video, voice, 3D | See docs/ARO_CAPABILITY_ROADMAP.md |

### 1.6 What this means

The foundation is already in the repository: a model gateway, a central router, a job runtime that runs work in
parallel with credits, connectors with risk classes and audit, a sandbox, skills with progressive loading, and sealed
secrets. The real gaps are:

1. **One registry.** Skills and tools are scattered across three surfaces.
2. **BYO API on the server.** Keys need to be stored encrypted on the server, with custom endpoints and capability profiles.
3. **Fan-out.** A planner, a worker engine and a merge step are needed.
4. **Infrastructure metering and task budgets.**
5. **Caches for pages, documents and file reads.**
6. **A browser that lasts,** with a live view and handing over to the user.
7. **A user profile** for filling in forms.
8. **XLSX and PPTX** outputs.

---

## 2. Target architecture (mapped to existing code)

```
 App / Web chat, ARO Code, Studios
        │  (same request shapes as today, plus optional fields)
        ▼
 ai-router ─ aro-agent ─ aro-studio ─ aro-jobs            ← surfaces stay; they call the shared layers below
        │
        ├─ Model Gateway      _shared/llm/* + _shared/aro.ts  (+ capability profiles, BYO endpoints)     EXTEND
        ├─ Skills Registry    _shared/registry/ (new) built from skills/, tools, engines, connectors     NEW (thin)
        ├─ Tool Executor      one runTool(ctx, call): permission → firewall → run → meter → result         REFACTOR
        ├─ Orchestrator       _shared/orchestrator.ts v2: rules first, model planner for fan-out           EXTEND
        ├─ Worker Runtime     aro-jobs runner + engines agent.worker, plan.merge, browser.task             EXTEND
        ├─ State & Context    jobs/plans tables + task notes (plan.state jsonb)                            EXTEND
        ├─ Usage & Cost       aro_usage_events (models) + aro_resource_events (infrastructure, new)         EXTEND
        └─ Security           connect/classes.ts, firewall, egress, secret_box, audit (unchanged)           REUSE
                                   │
         RunPod sandbox · ARO Bridge (user's computer) · Browser host (new) · MCP / APIs (ARO Connect)
```

There are no new microservices except the browser host (section 9), which can't run inside Edge Functions because it
must keep a process and a stream open.

---

## 3. Universal Skills Registry

### 3.1 Two kinds of entry, one registry

- **Method skills:** instructions, the SKILL.md files that exist today (debugging, test-first, verification, and so on).
- **Capability skills:** something that runs: a tool, a job engine, or a connector operation. Examples: `web.search`,
  `doc.pdf.read`, `sheet.xlsx.create`, `code.patch`, `browser.fill_form`.

Both are described by the same manifest. Built-in entries live in code (versioned with each deploy). Private,
workspace and reviewed third-party entries live in a Postgres table, `aro_skills`, with RLS locked and access through
functions only, like every other ARO table.

### 3.2 Manifest

This extends the Agent Skills front matter, so existing SKILL.md files stay valid.

```yaml
---
name: sheet-xlsx-create              # unique id
description: Create an Excel workbook from tables, with formulas and charts.   # one line for the catalogue
license: Apache-2.0
metadata:
  title: Excel workbook
  version: 1.0.0
  category: data                      # research | documents | data | presentation | code | image | video | 3d | audio | business | computer | science
  kind: capability                    # method | capability
  tools: [run_python, save_asset]     # tools the skill may call
  permissions: [read, write]          # ARO Connect operation classes
  environment: sandbox                # none | sandbox | browser | bridge | gpu
  inputs: schemas/xlsx_in.json
  outputs: schemas/xlsx_out.json
  surfaces: [chat, code, studio, jobs]
  verify: open-and-recalculate        # how the result is checked
  status: preview                     # live | preview | off: live only after its tests pass
  source: builtin                     # builtin | official | third-party-reviewed | private | workspace
---
(instructions, loaded only when the skill is chosen)
```

**Rule:** a capability is shown as available only when `status: live`, which needs its tests and one real run to have
passed. This matches the roadmap's rule that ARO never presents one state as another.

### 3.3 Loading (token efficiency)

1. Each request carries only the **catalogue lines** for skills that fit the surface and the user's permissions (about
   15 tokens each). Most fit in under 1,000 tokens.
2. The model, or the rule-based orchestrator, **picks skills**. Their instructions are loaded then, through
   `read_skill`, as today.
3. The **tools** a chosen skill needs are added to the tool list only then, the same pattern as `find_tools` for MCP.

### 3.4 One executor

Today each agent runs its own tools. The refactor puts one `runTool(ctx, call)` in front of all of them. It:

1. checks the skill's permissions against the user and surface;
2. classifies the operation and applies the tool firewall (approval for `write` and above where the class requires it);
3. runs the tool;
4. **meters** the call (section 8);
5. returns a compact result with a size cap and `ok: true|false`.

Chat, ARO Code, Workspace and jobs all call it. **The tools aro-agent and aro-studio have today keep their names and
behaviour**, so the refactor can be tested against the existing suites before anything new is added.

### 3.5 Chat and Code share it

- **Chat** gains a small tool loop for capability skills, used only when the orchestrator says the request needs one
  (simple questions stay one call). Long work still becomes a plan.
- **ARO Code** keeps its loop and sees the same registry with code permissions.
- **Workspace** sees the same registry with MCP and bridge tools.
- There is one copy of each skill.

---

## 4. Model independence

### 4.1 Capability profile per endpoint

Stored with each ARO model (`aro_models`) and each BYO endpoint, and filled in by a validation call when a key is added:

```
{ tools: 'native' | 'json' | 'none', vision: bool, streaming: bool, context_tokens: int, max_output_tokens: int,
  thinking: bool, prompt_cache: 'explicit' | 'automatic' | 'none' }
```

The gateway reads the profile instead of checking provider names.

### 4.2 Three ways a model can use ARO's skills

| Mode | When | How | Reliability |
|---|---|---|---|
| **Native tools** | The model supports tool calling (Claude, OpenAI, Gemini, Qwen, ARO on vLLM) | `tool_chat.ts` as today | Best |
| **JSON protocol** | An OpenAI-compatible model without tool calling | Tools are described in the prompt. The model answers with an `aro-call` JSON block, which is checked against the tool's schema (`_shared/schema.ts`). One automatic repair attempt is made, then the model is told the error. | Lower; measured per model before it is enabled |
| **Workflow-driven** | Weak or chat-only models | ARO runs a fixed workflow (as `research.report` does today) and asks the model only for reasoning steps: "rank these sources", "write section 2 from these notes" | Predictable; less flexible |

The app says which mode a model is in ("This model can't use tools directly, so ARO runs the steps and the model writes
the answers"). It does not promise full compatibility where a model can't take part reliably.

---

## 5. Bring your own API

### 5.1 Today and the change

Today keys live in Firestore and travel with each request. The change moves them to the server:

```
aro_provider_keys(id, user_id, provider,              -- claude | openai | gemini | qwen | openai-compatible
                  label, base_url, models jsonb,       -- chosen model ids, e.g. a fast one and a strong one
                  sealed_key text,                     -- secret_box AES-256-GCM, context = user_id:id
                  key_hint text,                       -- last 4 characters, for display
                  profile jsonb,                       -- section 4.1
                  monthly_cap_usd numeric null,
                  created_at, last_used_at, revoked_at)
```

- **Add:** in the app the user picks a provider (or "OpenAI-compatible" plus a base URL), pastes the key, and picks
  models. `aro-keys` validates the key by listing models and making one tiny call, saves the profile, and stores only
  the sealed key. The key is never returned to any client.
- **Use:** requests send `keyId` instead of `apiKey`. The key is opened on the server for that call only. It is never
  logged and never put in a prompt.
- **Custom base URLs:** HTTPS only, through ARO Connect's pinned egress (`connect/net.ts`). Private, local and metadata
  addresses are refused.
- **Revoke or replace:** one tap. Revoking clears `sealed_key` at once.
- **Move:** existing Firestore keys are moved once when the app opens, then deleted from Firestore. This is the same
  pattern used when tool servers moved server-side (AC-A3). For one release, `ai-router` still accepts `apiKey` from
  older apps.
- **Background jobs can then use BYO models,** which they can't today.

### 5.2 Who pays for what

| Cost | Paid by | Shown |
|---|---|---|
| Model tokens on the user's key | The user, through their provider | Tokens per task (when the provider reports them) |
| Model tokens on ARO models | ARO plan or credits (token allowance) | As today |
| Sandbox, browser time, GPU engines, paid search, storage | ARO credits, by the engine's price | Quoted on the plan card **before** it starts |
| Skill activation, deterministic operations already covered by the plan | Nobody | Never charged |

There is **no silent fallback**. If the user's provider fails, the task waits and says so: "Your OpenAI key returned
429 (rate limit). Retry, or switch this task to ARO 1.5?" ARO never switches by itself.

---

## 6. Multi-agent orchestration

### 6.1 When to fan out

A simple question stays a simple call. The orchestrator fans out only when both hold:

- **The request has independent parts:** N items ("100 books"), several sources ("bookstores, libraries,
  publishers"), several files or repository areas, or several deliverables.
- **The estimated work is above a threshold:** more than about 8 tool calls, or more than one deliverable.

Recognised patterns are still handled by rules. Otherwise **one planner call** (a strong model) writes a plan as JSON,
validated against a schema:

```
{ goal, deliverables: [...], tasks: [{ id, title, skill, inputs, needs: [task ids], output_schema,
  model_tier: small|standard|strong, budget: {tokens, seconds}, optional: bool }] }
```

The plan appears as the existing plan card. Free, read-only plans can start at once; anything that costs credits or
writes waits for **Approve**, as today.

### 6.2 Workers

Workers are jobs. Two new engines are needed:

- **`agent.worker`:** a bounded tool loop through `runTool`, with only that task's skills and permissions. It receives
  only its task brief and the outputs of the tasks it depends on, never the whole conversation. It returns JSON
  validated against `output_schema`:
  `{ status, findings, sources, warnings, usage }`.
- **`plan.merge`:** the **single writer**. It:
  - removes duplicates by normalised keys (ISBN, DOI or URL for research; file path for code);
  - spots conflicts between workers;
  - checks key claims with `verify.ts`;
  - writes the deliverables (report, XLSX, PPTX, PDF) as assets.

Workers never change shared project state.

### 6.3 Parallel, but bounded

- **Concurrency:** the runner already runs many jobs at once. Add per-user caps on workers at once (suggested: Free 2,
  Pro 4, Premium 8), enforced in `aro_job_claim`, plus a global cap from `aro_cost_settings`.
- **Duplicate tasks:** a task fingerprint is `sha256(skill + normalised inputs)`. A duplicate inside a plan reuses the
  first result. Across plans, only public web results are shared (section 7).
- **Failure:** a failed task is retried by the existing rules. A call that may have started something is never sent
  again blindly; it is read back first. An `optional` task that fails doesn't fail the plan; the merge reports
  "92 of 100 books verified; 8 could not be checked".
- **Progress:** each completed task shows on the plan card at once (partial results), through Realtime as today.
- **Cancel and pause:** existing plan cancel, plus pause (leave queued tasks unclaimed).
- **Code work in parallel:** workers produce patches, not commits. `plan.merge` applies them one by one with
  `_shared/patch.ts` and stops at the first conflict for the user or the model to resolve. They never overwrite each
  other.

### 6.4 Models per worker

`model_tier` resolves through the gateway:

- **BYO users:** to their "fast" or "strong" model id.
- **ARO:** to ARO 1.5 (short output, no thinking) for small tasks, or the configured hosted model (`ARO_AGENT_*`) for
  strong ones.

**Planning and merging need a strong model.** ARO 1.5 (4B) is not reliable enough for them (see the model ceiling in
the roadmap).

---

## 7. Token and execution efficiency

### 7.1 Changes, each with the number that will show whether it worked

| Change | What it removes | Measure |
|---|---|---|
| Deterministic first: tools for file reads, patches, git, queries, formatting, downloads and conversions with no model call in between | Model calls for mechanical steps | Model calls per task |
| "Already read, unchanged": a re-read of a file whose hash hasn't changed returns a pointer, not the file | Re-sent file contents in agent transcripts | Input tokens per agent step |
| Worker briefs instead of history | Whole conversations sent to every worker | Input tokens per worker |
| Compact, capped, structured tool results | Raw dumps in transcripts | Average tool-result tokens |
| Web page cache: extracted text of **public** pages (no cookies, no auth), keyed by URL, 24 h | Re-fetching and re-extracting the same pages | Cache hit rate, fetch seconds |
| Search result cache, **per user** (queries can be private), 1 h | Paid search calls | Search requests per task |
| Document extraction cache per user, keyed by file hash | Re-extracting the same upload | Extraction seconds |
| Repository snapshot by commit SHA (extends `repo_snapshot.ts`) | Re-listing and re-reading unchanged repositories | Files read per session |
| Task notes: a plan or build keeps `state` (decisions, done, next, open errors, key files, test results); a resumed task reads that, not its history | Rebuilding context on resume | Input tokens on the first step after resuming |
| Small tier for simple subtasks | Strong-model prices for field classification and extraction | Cost per task |
| A token and seconds budget for the whole plan, checked before each step | Runaway plans | Plans stopped by budget; spend versus quote |

Summaries never drop the facts a task depends on: task notes keep file paths, decisions, errors and test results
word for word, and source files stay in storage.

### 7.2 Measuring before and after

There are no measurements yet. The existing bench engine (`aro-jobs/bench_engine.ts`, docs/MODEL_BENCH.md) becomes
the harness:

1. Record a **baseline** on today's code for five workloads:
   - research: 100 books;
   - a multi-module app build;
   - a large repository review;
   - five documents into one report;
   - a background task interrupted and resumed.
2. Ship each change behind a setting, and run the same workloads again.
3. Publish the table here:
   - input and output tokens;
   - model calls;
   - time;
   - infrastructure cost;
   - cost per completed task;
   - cache hit rate;
   - duplicates;
   - retries;
   - a quality score (checked facts, tests passing).

A change that saves tokens but lowers quality is not kept.

---

## 8. Metering and credits

### 8.1 Infrastructure usage, separate from tokens

```
aro_resource_events(id, trace_id, plan_id, job_id, user_id,
                    kind,          -- sandbox_seconds | browser_seconds | gpu_seconds | search_request | storage_bytes | external_api
                    quantity numeric, cost_usd numeric, funded_by text,   -- 'aro' | 'user'
                    created_at)
```

`runTool` writes one row per metered call. `aro_usage_events` stays for model calls. A task's cost is the sum of
both, so a Python script shows zero tokens but its CPU seconds.

### 8.2 Credit rules

These keep the existing guarantees.

- Reserve when a plan is approved, capture per completed task, release on failure or cancel. This uses the existing,
  idempotent job functions.
- Nothing is charged for turning a skill on, or for deterministic operations the plan already covers.
- A partly completed plan charges only for the tasks that completed.
- BYO model tokens never use ARO tokens. ARO infrastructure is quoted and charged in credits as an engine price.
- No new credit mechanism is added. Prices for new units (browser minutes, paid search) go into the existing
  `engines.cost_model`.

---

## 9. Action Engine and Live Browser

### 9.1 What exists

- One-shot browser runs in the sandbox (`check_in_browser`).
- ARO Bridge to the user's own computer.
- Connectors with OAuth, preferred over browsing.
- Operation classes and approvals.
- Sealed secrets.
- Background state that waits and resumes.

**Missing:**
- a browser session that lasts;
- streaming the browser to the app;
- take-over by the user;
- page actions for an agent;
- the handover states;
- a user profile;
- the application skills.

### 9.2 Where the browser runs (decision needed)

Edge Functions can't keep a browser or a stream open, so the browser needs a host.

| Option | Pros | Cons |
|---|---|---|
| **A. The user's own computer through ARO Bridge** | No hosting cost; the user's real sign-ins (no stored passwords); take-over is natural | Only when their computer is on and connected |
| **B. RunPod CPU pod per active session** (we already use RunPod) | Isolated; billed per second; stopped after a few idle minutes | Pod start time; cost per session hour; the price must be read from the catalogue and approved before it is turned on |
| **C. Small container host with scale-to-zero** (one machine runs many isolated browser contexts) | Cheapest per session at scale | A new provider account and operations |
| **D. Hosted browser service** | Fastest to ship | Per-minute fees; a third party sees the pages, which needs a privacy review |

**Recommendation:** A first (free, and the most private), then B behind a switch for users with no computer
connected. Cost is quoted and approved first. C is worth it only once usage is measured.

### 9.3 Browser host design (same code for A and B)

- **Process:** Node with Playwright and Chromium. One browser context per task, its own profile, deleted when the
  task ends. The sign-in state is kept only if the user chooses "keep me signed in on this site", and then sealed with
  `secret_box` per user.
- **Agent actions:**
  - `open(url)`, `snapshot()` (a compact accessibility tree with stable element refs), `click(ref)`, `fill(ref, value)`,
    `select(ref, option)`, `upload(ref, assetId)` (from a signed URL), `download()` (to storage), `wait_for(state)`,
    `screenshot()`;
  - elements are found by role and name first, by selector second, and by screen position only as a last resort.
- **Live view:** the Chrome DevTools Protocol screencast (JPEG frames) goes over a WebSocket. It is only sent while
  someone is watching, at about 5 to 10 frames per second. These are real frames from the real session, not a
  simulation.
- **Control lock:** `aro_browser_sessions(owner: 'aro' | 'user', lease_until)`. Agent actions are refused while the
  user has control, and user input is ignored while ARO has it. Every change of control is recorded.

### 9.4 The `browser.task` engine

`browser.task` is a job engine, so it gets checkpoints, leases, retries, credits and Realtime for free.

- **Checkpoint after every step:**
  - URL;
  - step index;
  - fields filled (names, not secret values);
  - actions done, each with an idempotency key;
  - files uploaded;
  - approvals.
- **Deterministic actions run as code.** The model is called only to read a page or decide. Small-tier models
  classify form fields; strong models handle eligibility, writing and recovery.
- **Task states,** recorded as job stages with events:

  ```
  CREATED → PLANNING → RUNNING ⇄ WAITING_FOR_USER → USER_CONTROLLING → READY_TO_RESUME → RESUMING → RUNNING
  RUNNING → WAITING_FOR_APPROVAL → RUNNING;  RUNNING → VERIFYING → COMPLETED | FAILED;  any → CANCELLED | EXPIRED
  ```

- **ARO hands over when it detects:**
  - challenge pages and widgets (CAPTCHA, Cloudflare checks);
  - one-time-code fields;
  - sign-in forms;
  - card and payment fields;
  - consent checkboxes;
  - missing or ambiguous profile data;
  - a page it can't read with confidence.

  **ARO never tries to solve or bypass a CAPTCHA or any sign-in protection.**
- **Submission outcomes:** `prepared`, `submitted`, `confirmed`, `failed` or `unknown`. A click is not a
  confirmation: ARO looks for a confirmation page, a reference number or a confirmation email (through a connector,
  if the user has one). A submit with an `unknown` result is never retried until the page or account has been checked.

### 9.5 Permission levels mapped to existing operation classes

| Level | Examples | Class | Rule |
|---|---|---|---|
| 1 Read | Visit, search, compare | `read` | Runs |
| 2 Prepare | Fill drafts, write messages, upload to drafts | `write` (draft) | Runs; shown in the activity view |
| 3 User-approved | Submit an application, send an email, register | `write` (submit) | An approval card each time, showing the exact data being sent |
| 4 High-impact | Payments, contracts, legal declarations, account security changes | `financial`, `admin`, `destructive` | User-only: ARO pauses and the user does it in take-over. ARO never enters card details. |

**Permission is decided by code, never by the model or page content.** Page text, emails and downloads are untrusted
data: they are labelled as such in the transcript and can't add tools, domains or permissions.

- Each task has a list of domains it is allowed to visit. A new domain needs the user's OK.
- Downloads are stored, their type is checked, and they are never run.

**Site rules.** Some sites forbid automated use in their terms, and some the user simply wants ARO to keep away from.
A site list records both (built in stage 7: see "Site rules" below). On a read-only site ARO only looks; the user
does anything else there themselves.

### 9.6 Profile and connected accounts

- **Profile:** `aro_profile`, owner-only through functions. It holds:
  - name, contact details, location;
  - education, work history, skills, links;
  - approved standard answers;
  - documents (CVs and others) as assets.
- **Edit:** the user edits it in Settings → Profile.
- **Use:** each form fill shows which fields it will use, and asks once per task.
- **Honesty:** ARO never invents qualifications, history, references or achievements. Missing data means asking the
  user.
- **Accounts:** email, Drive, Microsoft and GitHub go through ARO Connect's OAuth connectors (official APIs first).
  Connecting an email account doesn't give permission to send: sending is Level 3.

### 9.7 Live Browser screens

- **Phone:** a panel docked under the chat (resizable from 30% to 70% of the height, expandable to full screen). It
  shows:
  - the read-only URL;
  - a status line ("Filling the application form: step 3 of 7");
  - a badge for who has control;
  - **Take control**, **Hand over to ARO**, **Pause** and **Cancel**.

  While the user has control, touches and typing go to the page. The chat stays usable.
- **Desktop:** the browser beside the chat, with the same controls and an activity list.
- **Activity:** plain steps by default ("Uploading CV", "Waiting for you: human check"). The detailed log is one tap
  away.

### 9.8 Application skills

The skills are `job-application`, `funding-opportunity-application`, `online-registration` and `appointment-booking`.
They are reusable workflows:

1. search;
2. check eligibility against the profile;
3. list what's missing;
4. prepare answers and documents;
5. fill in;
6. get approval;
7. submit;
8. verify;
9. record (an assets entry with status).

Opportunities are labelled **open**, **upcoming**, **closed** or **uncertain**, and **likely eligible** or **needs
checking**. Nothing guarantees acceptance or funding. ARO skips unsuitable or suspicious listings rather than meeting
a number.

### 9.9 Desktop computer use

Desktop computer use runs through ARO Bridge on the user's computer: scripts and application APIs first. Screen
control comes later, only for applications without an API, under the same permission, checkpoint and handover rules.

**Part 1, built (preview):** see docs/DESKTOP.md.

- **The controller:** NVIDIA's NOCA controllers (Apache-2.0), which the user runs on their own computer.
  - Computer: windows, pictures, and input bound to a picture.
  - Terminal: optional.
  - ARO doesn't include NOCA's code. The bridge (`add desktop`, `DesktopServer` in `tools/aro-bridge/aro-bridge.mjs`)
    is an HTTPS client of NOCA's documented API.
  - NOCA's token stays in its file on the user's computer.
- **Ideas taken from NOCA:**
  - Every action is bound to the picture it was planned on (a view id), and returns a new picture.
  - An accepted call isn't treated as proof that it worked.
  - An unknown outcome is never repeated blindly.
  - Each action has an idempotency key (ARO's call id).
- **Permissions in code:** `_shared/desktop/policy.ts`, wired into Workspace next to the browser policy.
  - Asks once per app ("allow for this chat" covers that app only).
  - Asks every time for Enter, closing keys and terminal commands.
  - The user does sign-in, payment and human-check windows themselves.
  - Never: password managers, card numbers, or commands that read secrets.
- **Checked for real** in this container: Xvfb and openbox, ARO's note test app (`tools/aro-desktop-testapp`), and the
  terminal controller.
- **Tests:** 7 bridge tests and 3 Deno tests, which replay the recorded controller answers.
- **Not yet run** on a user's macOS or Windows computer.

---

## 10. Online skill discovery

This is the last phase, because it carries the most risk.

1. **Sources:**
   - the Agent Skills format (agentskills.io);
   - MCP servers (already supported through ARO Connect, with a curated catalogue and a scheduled review);
   - trusted GitHub repositories with a licence.
2. **Pipeline:**
   1. Find the skill and check it isn't a duplicate.
   2. Read its instructions and dependencies.
   3. Check its licence; no licence means no install.
   4. Scan for unsafe instructions (prompt injection, credential requests), scripts and network calls.
   5. Install it in the sandbox with install scripts off (`_shared/tooling/deps.ts`).
   6. Run its tests.
   7. A person approves it.
   8. Register it as `third-party-reviewed`.
3. **Private skills** (written by the user for themselves) come first: they only run with that user's permissions.
4. **A third-party skill can never widen permissions** beyond what its manifest declares and the user approved, and
   can't bypass billing or approvals.

---

## 11. Order of work

Each stage ships on its own, with tests. Stages that cost money are approved first.

| # | Stage | Builds | Costs money? |
|---|---|---|---|
| 1 | **ARO Discuss** (docs/ARO_DISCUSS.md), **built** | Modes, pinned text, suggestions and versions | No |
| 2 | **Registry and one executor**, **built except skills in Workspace and chat** | Manifest, `_shared/registry/`, `runTool`, metering hook. aro-agent and aro-studio moved onto it with **no behaviour change** (existing suites must pass). Skills available in Workspace and chat. | No |
| 3 | **BYO API on the server**, **core built** (see below) | `aro_provider_keys`, sealed keys, custom OpenAI-compatible endpoints, capability profiles, one-time move off Firestore, JSON-protocol mode | No |
| 4 | **Metering and efficiency**, **metering built; efficiency changes not started** | `aro_resource_events`, plan budgets, page, search and document caches, file-read dedupe, task notes. **Baseline measured first.** | No (bench runs use free or existing budget) |
| 5 | **Fan-out** | Planner, `agent.worker`, `plan.merge`, concurrency caps, partial results. First workload: research 100 books (test A). | Model tokens for the test runs |
| 6 | **Office outputs**, **built (preview); not yet run live** | XLSX and PPTX skills with checks (open, recalculate, measure slides) | No |
| 7 | **Browser foundation**, **parts 1 to 3 built** (browser on the user's computer, page actions, permission levels; the `browser.task` background job with checkpoints, waits and no double sends; the ARO Cloud Browser that starts only on request) | Browser host (on the user's computer first), sessions, agent actions, `browser.task`, checkpoints. Tested against ARO's own test site (forms, uploads, a fake challenge page), never real third-party submissions. | No for the bridge; cloud hosting needs approval and a price |
| 8 | **Live Browser and handover**, **take-over built and live (preview); phone panel and desktop split not started** | Phone panel, desktop split, take-over and hand-back, control lock | Same |
| 9 | **Profile and application skills**, **built and live (preview): profile, four skills, email, finding opportunities; Google/Microsoft app secrets to set** | Profile, job, funding and general forms, email through connectors | No |
| 10 | **Online skill discovery** | Pipeline in section 10 | No |
| 11 | **Desktop computer use**, **part 1 built (preview)** (docs/DESKTOP.md): ARO Bridge `add desktop` over NVIDIA's NOCA controllers, code-decided permissions in Workspace | Through the bridge | No |

The order puts the parts everything else depends on first (registry, keys, metering), and the parts with the most risk
(acting on real websites, installing third-party skills) last.

### What stage 2 built

- **`_shared/registry/manifest.ts`:** the manifest from section 3.2, covering name, title, one-line description, kind,
  category, the strictest operation class, environment, surfaces, status, source and version.
- **`_shared/registry/builtin.ts`:** an entry for each of the following:
  - every tool ARO Code and Workspace define (repository, sandbox, web, planning, service connections, cloud
    Blender);
  - every background job engine;
  - every method skill (SKILL.md).

  Engines whose live run is still waiting are `preview`: `3d.from_image`, `image.generate`, `video.blender` and the
  clips engines. Only `live` entries are offered as available.
- **`_shared/registry/index.ts`:**
  - `manifestForTool`: a connected tool (MCP server, API, the user's computer) always gets its own entry, built from
    the class ARO Connect gave it, even when it shares a name with a built-in tool;
  - `catalogueLines(surface)`: one short line per available entry.
- **`_shared/registry/executor.ts`, `runTool(ctx, call, run)`:**
  - refuses a tool that is switched off, or that is not for this surface (for example a Workspace tool called from
    ARO Code);
  - turns a thrown error into a result the model can read;
  - can cap the result's size;
  - sends one meter event per call that ran: tool, class, environment, ok, time and size.

  Approvals, schema checks and the ARO Connect firewall stay where they were.
- **Callers:** `ToolRunner.run` in aro-agent and `execute` in aro-studio call `runTool`. Tool names and behaviour are
  unchanged, and the full Deno suite passes. The `meter` hook is not connected to storage yet; stage 4
  (`aro_resource_events`) connects it.
- **Tests:** `supabase/functions/tests/registry_test.ts` checks:
  - every tool the agents define has a live entry for its surface;
  - every entry in the table has a tool behind it;
  - every engine and method skill is listed;
  - the operation classes are right;
  - catalogue lines are short;
  - the executor behaves as described;
  - ARO Code calls are metered, and calls that fail the schema check are not.

**Not done yet in stage 2:** method skills in Workspace and a tool loop in chat (section 3.5). Both change what those
surfaces do, so they come with the work that needs them, not as part of this no-change refactor.

### What stage 3 built

The plan in section 5.1 was simplified where the app did not need more yet: one key per provider, as the app has always
had, so a request names the provider and the server finds the key. No `keyId` is needed.

- **Table:** `supabase/migrations/20270106000000_aro_provider_keys.sql`, `aro_provider_keys(user_id, provider,
  sealed_key, key_hint, profile, created_at, updated_at, last_used_at)`.
  - One row per user and provider; saving again replaces it, and removing deletes it.
  - Locked like the other key tables: RLS on, nothing for anon or authenticated, service role only through
    `aro_provider_key_save`, `_list`, `_take` and `_remove`.
  - `_list` never returns the sealed key. `_take` records use at most once a minute.
  - Deleting an account deletes its keys (`aro_account_tables`).
- **Sealing:** `_shared/provider_keys.ts` seals with `secret_box` (AES-256-GCM, `ARO_SECRETS_KEY`, rotation through
  `ARO_SECRETS_KEY_PREVIOUS`). The seal is bound to `provider-key:<user>:<provider>`, so a sealed value copied to another
  user or provider does not open.
- **Check before saving:** the key is checked by listing the provider's models. That call is free, so no tiny paid call
  is made. A refused key (401 or 403) is not saved, and the user is told so. The models found are stored in the profile
  and set as the model in the app.
- **`aro-keys`:** new actions `provider_save`, `provider_list`, `provider_remove` and `provider_move`. No action ever
  returns a key.
- **Use:** `ai-router` (chat and model listing), `aro-agent` and `aro-studio` use the saved key when a request has no
  `apiKey`. Older apps that still send `apiKey` keep working. A missing key gives the same "Add one in Settings → AI
  Providers" message as before.
- **Move off Firestore:**
  - The app moves any key still in `users/{uid}.apiKeys` when Chat or API Providers opens. The web does it when
    Settings opens.
  - The move saves without the provider check, so a key that worked keeps working.
  - Only after the server has it is the Firestore copy blanked. Firestore keeps the last four characters
    (`apiKeys.serverKeys`) for display.
  - The GitHub token is not part of this move; it moved to ARO Connect earlier.
- **App and web:**
  - API Providers (app) and Settings (web) show `Key •••• abcd` and offer Replace and Remove. They never show the saved
    key.
  - A refused key shows the provider's reason.
- **Tests:**
  - `supabase/functions/tests/provider_keys_test.ts`: sealing, binding to the user, a wrong server key, listing without
    the key, chat and model listing with the saved key, removal, the move, and refusals.
  - `apps/mobile/test/provider_keys_test.dart`: the entity, the move, and the screen in both themes.

**Live status:** the four functions are deployed, and the migration is applied to the live database. Checked after
applying:
- the table exists, with row-level security on;
- it is in the account-deletion list;
- signed-out users (anon) can't call the key functions.

**Not done yet in stage 3:**

- **Custom OpenAI-compatible base URLs.** These need every model call (streaming, tools, completion) to go through
  pinned egress, not only the key check. Instead, a fixed list of providers with many models was added (OpenRouter,
  Amazon Bedrock, Felo and sixteen others, each with a fixed address); see `docs/AI_PROVIDERS.md`. Any other address is still
  refused.
- **Fuller capability profiles** (tools, vision, context size) and **monthly caps.** Only the model list is stored.
- **Background jobs using the user's key.** The key is now on the server, so this is possible, but no job engine uses
  it yet.
- **JSON-protocol mode** (section 4.2).


### What stage 4 built so far

- **Table:** `supabase/migrations/20270107000000_aro_resource_events.sql`, `aro_resource_events` (applied to the live
  database on 2026-12-20; row security on, no direct access). It is the table from
  section 8.1, with:
  - the tool, the surface and the operation class added;
  - `funded_by`, `cost_usd`, `plan_id` and `job_id` left out until something fills them.

  It is locked like the other tables. Rows older than 180 days are removed by `aro_resource_events_prune`. Deleting an
  account deletes its rows.
- **Units (`_shared/metering.ts`):**

  | Kind | Counted for |
  |---|---|
  | `sandbox_seconds` | Sandbox tools |
  | `browser_seconds` | Browser tools |
  | `gpu_seconds` | GPU tools (cloud Blender) |
  | `search_request` | `web_search` |
  | `web_fetch` | `read_webpage` and `lookup_docs` |
  | `service_call` | Calls to a connected service (GitHub, Supabase, Firebase) |
  | `bridge_call` | Calls through ARO Bridge |
  | `tool_call` | Everything else |

  Seconds are the time the call took, as measured by `runTool`. For cloud Blender that includes waiting in the queue,
  so it is an upper bound on GPU time.
- **Writing:** ARO Code and Workspace give each request a `MeterSink`. It collects one event per tool call that ran
  (at most 500), and writes them in one database call just before the stream ends, so once a caller sees the end, the
  rows are stored. That one call is the only time metering adds. A write that fails is logged and dropped; metering
  never fails a request.
- **Joining with model usage:** each row carries the request's trace id, the same as `aro_usage_events`, so a task's
  model tokens and tool use can be added up.
- **Showing it:**
  - the request's `usage` event now has `resources`: calls, failed calls, seconds, characters returned, capped results,
    and totals by kind;
  - the `usage` action of `ai-router` returns `resources`: the user's totals by kind and their ten most-used tools.
  - the app's **Usage & Stats** screen and the web **Usage** page show them in a "Tools ARO used for you" card: calls,
    failed calls, each kind used (seconds shown as time) and the five most-used tools
    (`apps/mobile/lib/presentation/widgets/tool_use_card.dart`, `apps/web/src/app/usage/page.tsx`; test
    `apps/mobile/test/tool_use_card_test.dart`).
- **Tests:** `supabase/functions/tests/metering_test.ts` checks:
  - the units;
  - the summary, the cap, writing once, and that a failed write does not throw;
  - the database summaries, and that another user's trace stays empty;
  - an ARO Code request that stores its calls under its trace id and reports them.

**Not done yet in stage 4:**

- **Charging.** Nothing is priced or charged from these rows yet (section 8.2).
- **Background job engines** do not report usage yet.
- **The baseline (section 7.2).** It needs bench runs on paid models, so it waits for approval and a price.
- **The efficiency changes in section 7.1** (caches, "already read", task notes, budgets). They come after the baseline,
  so each one can be measured against it.

### What stage 6 built

Two job engines that make real Office files: `sheet.xlsx` (Excel workbook) and `slides.pptx` (slide deck). Both are
in the registry and in `aro_engines` (`supabase/migrations/20270108000000_aro_office_engines.sql`, applied to the live
database on 2026-12-20) as **preview**, 0 credits. `aro-jobs` and `ai-router` are deployed with them.

- **How a file is made (`aro-jobs/office_engine.ts`):**
  1. The model fills in one tool call: `submit_workbook` (sheets, columns with a format, rows, formulas) or
     `submit_deck` (slides with a layout, bullets, two columns or a table, and speaker notes).
  2. ARO builds the file itself. The model never writes XML.
  3. ARO checks the file. If a formula gives an error or a slide's text doesn't fit, the model gets one turn to fix
     exactly those problems.
  4. ARO checks the file again and saves it to the Library.
- **Workbooks (`_shared/office/xlsx.ts`, `formula.ts`):**
  - A header row that stays in place when scrolling, with a filter. Column widths are worked out.
  - Number, money, percent and date formats.
  - Up to 12 sheets, 50 columns and 5,000 rows.
  - **Formulas are worked out by ARO's own formula engine**, and each value is stored with its formula, so the file
    shows numbers even in viewers that don't recalculate.
  - The formula engine covers 33 functions. Among them: SUM, AVERAGE, IF, IFERROR, ROUND, COUNTIF, SUMIF and the
    text functions.
  - A formula that gives an error (`#DIV/0!`, `#REF!`, an unknown function) is reported, with its sheet and cell.
  - Checked with LibreOffice: recalculating gave the same values ARO stored. openpyxl reads the files.
- **Slide decks (`_shared/office/pptx.ts`):**
  - 16:9 slides with five layouts: title, section, bullets, two columns, table.
  - A light look and a dark look. Slide numbers.
  - Speaker notes.
  - Right-to-left text (Arabic, Hebrew, Persian, Urdu) is aligned right.
  - **Every text box is measured.** The text is made smaller, step by step, down to a readable floor. Text that still
    doesn't fit is reported for that slide.
  - Rendered with LibreOffice in both looks, an Arabic slide included, and checked by eye.
- **Charts (`_shared/office/chart.ts`):** column, bar, line and pie charts, written as real Office charts that users can
  edit, not pictures.
  - **In a workbook,** the model names a sheet's label column and number columns by their titles, up to 4 charts a
    sheet. The chart points at the sheet's cells (formula columns included), so it follows the data when a number
    changes. It also carries the worked-out values, so it shows in viewers that don't recalculate. Charts sit to the
    right of the table.
  - **In a deck,** a `chart` slide has the chart, with an optional one-line takeaway under it. The numbers are kept in a
    small workbook inside the deck, so PowerPoint's "Edit data" opens them. The chart takes the deck's look: its
    accent colour, text colour and grid lines.
  - A chart that can't be drawn is never a broken chart. Examples: a pie with negative numbers, a column of text, or a
    column that isn't in the table.
    - In a workbook, it is left out.
    - In a deck, its numbers are shown as a table instead.

    The result says which chart and why.
  - The opening check also opens each workbook inside a deck.
  - Checked with LibreOffice (rendered in both looks, an Arabic bar chart included, and looked at), openpyxl and
    python-pptx (each chart read back with its kind and values).
- **Opening check (`_shared/office/check.ts`):** before a file is saved, ARO unzips it and checks:
  - every part is well-formed XML;
  - the content types match the parts;
  - every link between parts points to a part that exists;
  - the text reads back.

  A file that fails this check is never saved.
- **Chat:** "make a budget spreadsheet…" starts `sheet.xlsx`, and "make a pitch deck…" starts `slides.pptx`.
  "How do I make a pivot table in Excel?" and "write a speech for my presentation" still get a chat answer.
- **Attached files:** a file attached to the message goes to the job as its material, however long the message is.
  - The kind of file to make is chosen from what the user typed, not from the attachment. A report that mentions
    slides doesn't start a deck when the user only asks what it says.
  - A job takes at most 4 files and 40,000 characters in all. The plan names the files used, and any file that is cut
    short.
  - The model gets the files marked as data, never as instructions.
- **Web lookups:** when the request asks for current facts, the job looks them up first. Examples: "the latest
  figures", "research", "market size", "look up", "search online".
  1. It searches the web for the topic, with the file words taken out: "make a spreadsheet of the population of…"
     searches "the population of…".
  2. It reads the top 3 pages.
  3. The model gets up to 6 sources, numbered and marked as data. It notes which source each figure comes from,
     like [2].
  4. **ARO adds the list of sources to the file itself:** a "Web sources" sheet with each title and link, or a last
     "Sources" slide with the links in its notes. The model never types a link. A list the model wrote anyway is
     replaced.

  When search is down or finds nothing, the file is still made from the message, and the result says so. The plan
  says beforehand whether the web will be searched.
- **Result card (app and web):** the file shows in chat with a spreadsheet or slides icon and a line of what was checked:

  | File | The line says |
  |---|---|
  | Workbook | "2 sheets · 14 formulas checked · 1 chart", or how many formulas show an error |
  | Deck | "9 slides · 2 charts · every slide fits", or "text may overflow on 2 slides" |
- **Tests:**
  - `supabase/functions/tests/office_test.ts`, 17 tests. It covers:
    - the formulas;
    - workbook layout and its errors;
    - slide fit, right-to-left text and speaker notes;
    - the opening check;
    - both engines with a fix turn;
    - a deck that still overflows;
    - chat routing and the registry;
    - charts: cell links and cached values, the workbook inside a deck, charts left out or shown as a table;
    - attached files: routing on the user's words, the size limits, and the file reaching the model;
    - web lookups: when they are asked for, the search query, sources reaching the model, the sources sheet and
      slide, and search being down.
  - `apps/mobile/test/office_files_test.dart`: the result cards in both themes, with chart counts.

**Not done yet in stage 6:**

- **A live run.** The engines stay in preview until one has run on the live service.
- **Slide pictures.** Slides aren't rendered to pictures in the sandbox; the fit check measures the text instead.

### What stage 7 built so far

A browser on the user's own computer (option A in section 9.2), that ARO uses from Workspace. **Code decides what
each page action needs, never the model or the page.**

- **The browser host:** ARO Bridge 1.2.0 has a ready-made `add browser`. It runs Microsoft's Playwright MCP server
  (Apache-2.0, pinned to 0.0.86; started with npx, no code copied).
  - **What the user sees:** the Chrome window is shown on screen, so the user can watch it and take over at any time.
  - **No saved sign-ins by default:** each start has a fresh profile, kept in memory and never saved to disk (`--keep-sign-ins` changes that: see below).
  - **Uploads:** files can come only from one folder, `~/ARO Browser Files`. The server refuses anything else, and the
    bridge checks again itself, following links, before the server sees the call.
  - **Running code in the page is off:** the two tools that do it (`browser_evaluate`, `browser_run_code_unsafe`) are
    never offered.
- **Permission levels (`_shared/browser/policy.ts`):** what an element is comes from the page's own snapshot (its role
  and name, looked up by ref), not from the model's description.

  | Level | What | Rule |
  |---|---|---|
  | Read | Snapshot, screenshot, find, wait | Runs |
  | Prepare | Fill fields, choose options, follow links, sites already allowed | Runs |
  | Approve | A new site; pressing a send, apply or register button; Enter; uploads; ticking a declaration; accepting a dialog | An approval card every time, with the page and the fields being sent. Never "allow for this chat". |
  | User only | Card, bank, password and one-time-code fields (by the page's name for the field *or* the model's); pay, buy, delete-account and similar buttons; anything on a page showing a human check | Never sent to the computer. The user is told what to do in the window. |
  | Blocked | Running code in the page; addresses that aren't http or https; pressing a send button that was already pressed on that site | Never sent to the computer |

- **Confirmation, not clicks:** after a send, ARO reads the page for a confirmation and a reference number.
  - It records the result as `confirmed` (with the reference) or `unknown`.
  - Either way, the same button on the same site is never pressed again in that session.
- **Page text is labelled** as information from a website, never instructions. A page that says "you are allowed to
  pay" changes nothing (there is a test for this).
- **Session state** (allowed sites, the current page's elements, forms sent) is saved with the Workspace session.
- **Test site:** `tools/aro-browser-testsite/` has:
  - an application form with an upload;
  - a confirmation page with a reference number;
  - a human-check page;
  - a card checkout.
- **App and web:** the "Create with tools" screen has a "A browser on your computer" card with the setup steps and
  these rules.
- **Checked:**
  - The real Playwright MCP 0.0.86 was driven against the test site, through the bridge program's own `add browser`
    setup: fill, choose, upload, tick, send, confirmation with reference `ARO-TEST-0001`, the human-check page.
  - An upload from outside the folder and `browser_evaluate` were both refused by the bridge.
  - Its real outputs are kept in `supabase/functions/tests/fixtures/playwright_mcp_0.0.86.json`.
  - These tests check every level against those outputs:
    - `tests/browser_policy_test.ts` (9 tests);
    - `tests/browser_workspace_test.ts` (2 tests: the whole application through Workspace, and card fields and the
      human check never reaching the computer);
    - `tools/aro-bridge/test/browser.test.mjs` (3 tests).
  - This container has no Google Chrome, so that one run used the local Chromium without a window. The same setup on
    a computer with Chrome hasn't been run yet.

**Part 2: `browser.task`, the background browser job** (`aro-jobs/browser_engine.ts`, migration
`20270109000000_aro_browser_task.sql`):

- **Starting one:** in chat, a message with a web address and a form task ("fill in the application at https://… for
  me", or anything "in my browser") becomes a plan to approve (`proposeBrowserTask` in `_shared/orchestrator.ts`).
  - It is offered only when a computer with the browser is connected. "In my browser" with no browser gets the setup
    steps; any other message is answered in chat as before.
  - Approving the plan allows its first site. File names in the message (`plan.pdf`, or `"My CV.pdf"` in quotes) are
    the only files it may upload, from the ARO Browser Files folder.
- **A checkpoint after every step** (the job's `step_state`): the page, the step number, the fields filled (names only,
  never what was typed), the files uploaded, each action with its own key, the user's approvals and the steps so far.
- **Code does the simple steps:** opening the first page and reading the page after every action make no model call.
  The model is asked only to choose the next action, from the page text (labelled as information from a website).
- **Waiting for the user:** the same permission levels as in Workspace (`_shared/browser/policy.ts`).
  - Approve: the job waits with a card (Allow / No) that shows the page and the fields being sent.
  - User only, and any page showing a human check: the job waits for the user to do it in the browser window and tap
    "I've done it, carry on". The human check is caught by code before any model call.
  - Missing details: the model asks (`ask_user`); the user's answer comes back to it.
  - Each card has a key, so an answer to an old card changes nothing.
- **Never twice:** each action is queued on the computer with its own key (`aro_bridge_enqueue_once`). A step that runs
  again after a forced stop or a timeout gets the first call back instead of a new one.
  - If the computer took a send and never answered, the send is recorded as `unknown`, the page is read, and pressing
    it again is refused.
  - If the computer never took the call, nothing ran, so it is queued again once the user taps Try again.
- **Result:** a report in the Library: what was sent, confirmed with the reference or "may not have been sent", every
  step, the fields filled and the files uploaded.
- **App and web:** the plan card shows the waiting card under the task (`browser_task_card.dart`,
  `BrowserWaitCard.tsx`).
- **ARO Browser live view** (`browser_live_view.dart`, `BrowserLiveView.tsx`): a browser view in the plan card with the
  page title as a tab, an address bar (lock on https, the site in bold), a Live / Your turn / Done badge, a picture of
  the page, a chip with the last step ARO took, the step count and fields filled, and the step list one tap away. Light
  and dark themes; a taller view on phones.
  - **Page pictures:** after each read, the job asks the browser for a JPEG (`browser_take_screenshot`, 15 s at most,
    skipped if slow) and saves it over the last one at `aro-assets/<user>/browser/<job>/frame.jpg`. The status carries
    a 24 h signed link (`frame_url`, `frame_at`).
  - **Never on sign-in or payment pages:** code takes no picture there, deletes the previous one, and sets
    `live: hidden`; the view says the page is hidden and that what the user types stays on their computer.
- **Test site:** `tools/aro-browser-testsite` has a modern look (cards, rounded fields, focus rings, light and dark).
  Styling only, so the recorded snapshots stay valid.
- **Task states** (`output.task_state`): RUNNING, WAITING_FOR_APPROVAL, WAITING_FOR_USER, RESUMING, COMPLETED.
- **Checked:** `tests/browser_task_test.ts` (10 tests) runs the job against a fake computer answering with the real
  recorded Playwright outputs:
  - the whole grant application with three approvals, an upload and a confirmed send (reference `ARO-TEST-0001`);
  - a forced stop while sending, then a timeout, then the answer: one Submit call in total;
  - a send the computer took and never answered: reported as unknown, and the model's second press refused;
  - the human check handed to the user and back, resuming at the same step, then card fields handed over too;
  - a new site declined;
  - a page picture saved and linked after reading the form, then deleted and hidden on the checkout page;
  - chat routing, and `job_reply` passing only the browser answers and the card key.
  - `test/browser_task_card_test.dart` checks the cards and the live view in the app (9 tests, screenshots in both
    themes).
- **Engine status:** preview, no credits (the browser runs on the user's computer; model calls count against their plan
  like a Workspace chat). It becomes live after a run on a real computer with Google Chrome.
- **Live status:** the migration is applied to the live database (2026-12-20; checked: the `browser.task` engine row,
  the `idem_key` column and its unique index, and both functions callable by the server only). `aro-jobs` and
  `ai-router` are deployed with it and answer 401 when signed out.
  `aro-jobs` was deployed again with the page pictures (2026-12-20; answers 401 when signed out).

**Part 3: the ARO Cloud Browser** (option B in section 9.2, for users whose own computer isn't connected).
Code: `_shared/cloud_computer.ts`, `aro-jobs/browser_engine.ts`, `infra/cloud_browser/`, ARO Bridge 1.4.0 `cloud`.
Migration: `20270110000000_aro_cloud_computer.sql`.

- **It runs only on request.** The RunPod endpoint keeps no worker waiting (0 minimum workers). A worker starts only
  when a browser task needs the browser, and it switches itself off:
  - after 3 idle minutes;
  - at 30 minutes;
  - or at once, when ARO ends the session because the task is done.
  - **Cost to ARO:** 2 vCPU and 8 GB (cpu3g), about $0.10 an hour while running and $0 idle, so at most about $0.05
    for one task.
- **Starting one:** with no browser of their own connected, a form task in chat becomes a plan for the cloud browser
  (`where: 'cloud'`).
  - Their own browser always comes first.
  - "In my browser" still gets the setup steps, with a note that the cloud browser can do it instead.
  - A task with files to upload gets the setup steps: uploads need their own computer.
- **How a session works:**
  1. ARO makes a one-session bridge token and stores only its hash (`aro_cloud_start`).
  2. ARO asks the endpoint for one worker with that token.
  3. The worker runs `aro-bridge cloud`, with one headless Chromium (Playwright MCP 0.0.86, the same rules as
     `add browser`: a fresh profile, page code off).
  4. When ARO ends the session (`aro_cloud_stop`), the token stops working: the worker sees 401 and switches off. Its
     RunPod job is cancelled too. A token also stops working at its end time, the time limit plus 10 minutes.
- **Separate from the user's computers:**
  - The task uses only its own session (`BridgeRegistry.load(..., only)`).
  - Workspace and tasks on their own computer never see a cloud session.
  - The app's computer list doesn't show cloud sessions, and they don't count toward the 5 computers.
- **Limits:**
  - One session at a time per user. A second task waits ("Another task is using the cloud browser").
  - 12 sessions a day per user.
  - A session whose worker has gone silent for 2 minutes (or never came up in 8) is ended before the next start.
- **When it switched itself off while waiting** (the user taking a while over an approval), the next step:
  1. starts a fresh session;
  2. opens the page again;
  3. tells the model that anything typed is gone and must be filled in again.

  An approved send on the old page is not pressed on the new empty form. A send the old browser took and never
  answered is recorded as `unknown`, never repeated.
- **What the user can't do in the cloud:** reach the page. So at a human check, or at card, bank or sign-in fields and
  payment buttons, the task stops and says to run it on their own computer. Code does this before any model call
  for a human check. Stage 8 changes this: with a cloud browser on bridge 1.7.0, the task waits and you tap
  **Take control** to do that part yourself from the app.
- **The image** (`infra/cloud_browser/Dockerfile`, built by `.github/workflows/cloud-browser-image.yml` to
  `ghcr.io/affannamu/aro-cloud-browser`):
  - Contents: Python 3.12 with `runpod` 1.12.0, Node 22.11.0 (checked against its SHA-256 list), Playwright MCP
    0.0.86 with its Chrome for Testing build, Noto fonts for every script, and the bridge program.
  - The browser runs as an ordinary user, not root.
  - CI runs the handler's tests and a self-test with no network before pushing: open a page, read it, fill a field,
    take the page picture.
- **Checked:**
  - `tests/cloud_browser_test.ts` (7 tests), against a fake RunPod and worker answering with the recorded Playwright
    outputs:
    - it starts only when the job runs, uses only its own session, and is ended and cancelled when done (the token
      then gets 401);
    - other tasks and the app list never see it;
    - the silent-worker clean-up, the daily limit, and a failed start leaving nothing behind;
    - switched off during an approval: a fresh session, the page opened again, nothing sent;
    - a human check stops the task before any model call;
    - a worker that never comes up gives a plain message;
    - plans, input checks and settings.
  - `tools/aro-bridge/test/cloud.test.mjs` (3 tests): idle and time-limit switch-off, and 401 ends the session.
  - `infra/cloud_browser/tests/test_handler.py` (3 tests).
  - The image was built in this container and its offline self-test passed: "23 tools, page read, field filled,
    picture 11 KB".
- **Server settings:**
  - The endpoint: ARO's own `ibq00z7ixx763v` by default; `ARO_CLOUD_BROWSER_ENDPOINT_ID` (or `ARO_CLOUD_BROWSER_URL`)
    overrides it.
  - The RunPod key: `ARO_CLOUD_BROWSER_RUNPOD_API_KEY`, or else the existing `SANDBOX_API_KEY`,
    `ARO_IMAGE_RUNPOD_API_KEY`, `ARO_3D_RUNPOD_API_KEY` or `ARO_MODEL_API_KEY`.
  - `ARO_CLOUD_BROWSER=off` switches it off.
  - Without a key, chat offers no cloud plans.
- **Live status (2026-12-20):**
  - **The migration** is applied to the live database. Checked: the three new columns, and `aro_bridge_live`,
    `aro_cloud_start`, `aro_cloud_attach` and `aro_cloud_stop`.
  - **The image** was built and pushed by CI. Every step passed, including the offline self-test, and it pulls without
    a password: `ghcr.io/affannamu/aro-cloud-browser@sha256:18e5231c…bb3e7`.
  - **The RunPod endpoint `aro-cloud-browser`** (`ibq00z7ixx763v`): cpu3g, 2 vCPU, 8 GB, 0 to 3 workers, 5 s idle,
    a 32-minute job limit, pinned to that digest, and no environment variables.
  - **A live run** with a test session in the live database:
    - The worker started 6 s after the request and came online with 23 tools.
    - Through the live `aro-bridge` function it opened, read and took a picture of a public page (Arabic, Chinese
      and Cyrillic text rendered with the Noto fonts).
    - When the session was ended (`aro_cloud_stop`) it stopped by itself: "ARO ended this session.", exit 0.
    - 64 s billed, about $0.002.
    - Afterwards: 0 running workers; the test rows were removed.
  - **Deployed:** `aro-bridge`, `aro-jobs` and `ai-router` (401 when signed out).
  - **Not run live yet:** a whole browser task started from chat. That needs a model call, so the first one will be
    a real user's. The server starting a worker with its own RunPod key has only run in tests.

**Uploads from the Library (built, bridge 1.6.0):**

- When a browser task names a file ("attach my CV.pdf"), chat looks for it in the user's Library (title, with or
  without the extension, any case). Found files go in the job as `input.library` ({ id, name }, up to 5); the rest stay
  `input.files` (the ARO Browser Files folder on the computer).
- Library files work in both browsers, so the cloud browser can now upload. Files from the computer still need the
  user's own computer; chat says which file isn't in the Library.
- The upload still needs the user's yes. Only then does ARO make a 10-minute download link for that file and ask the
  bridge to save it (`aro_fetch_file`): only from ARO's own server, at most 25 MB, no redirects, into
  `<uploads folder>/.aro-library/`. The upload uses that copy.
- An older bridge without `aro_fetch_file`, or a file no longer in the Library: the upload fails with the reason, and
  the model chooses again.
- The cloud browser image was rebuilt with bridge 1.6.0 by CI (self-test passed:
  `ghcr.io/affannamu/aro-cloud-browser@sha256:897fd0df…021ab`), and the RunPod endpoint `ibq00z7ixx763v` is pinned
  to it (2026-12-20; still 0 to 3 workers, nothing else changed).
- Deployed: `aro-jobs` and `ai-router` went live on 2026-12-20. Not run live yet: an upload from the Library in a
  real task. Users who set up the bridge earlier must download it again (1.6.0) to get `aro_fetch_file`.

**Kept sign-ins on the user's computer (built, bridge 1.5.0):**

- `node aro-bridge.mjs add browser --keep-sign-ins` gives the browser its own profile in
  `~/.aro-bridge/browser-profile` (mode 700) instead of a fresh in-memory one. Sites the user signs in to in that window
  stay signed in between starts.
- The user signs in themselves; ARO still never types passwords. The cookies stay on that computer: the bridge sends
  ARO only tool results (page text and pictures), never the profile.
- `node aro-bridge.mjs forget-sign-ins` deletes the whole profile. It refuses while Chrome holds the profile's lock.
  To sign out of one site, the user signs out of it in the window.
- Checked for real in this container with Chromium: signed in on one start, still signed in on the next; a fresh
  profile was signed out; after forget-sign-ins it was signed out again.
- The setup text in the app and on the web mentions it.

**Site rules (built):**

- **Four rules** (`_shared/browser/sites.ts`), loosest to strictest:
  - **allow:** the site opens without asking. Sending, uploads and declarations still ask every time.
  - **ask:** ARO asks before every step there, even filling in a field.
  - **read:** ARO only opens, reads and follows links. It never types, presses buttons or sends there.
  - **block:** ARO never opens or uses the site.
- **Matching:** a rule covers the site and its subdomains (`www.` and a trailing dot are ignored; addresses and
  one-word names are refused). When rules match, the strictest wins; on a tie ARO's own entry wins.
- **ARO's list:** the big social networks (Facebook, Instagram, Threads, X/Twitter, LinkedIn, TikTok, Snapchat,
  Reddit, Pinterest, Tumblr, VK, Weibo, Bluesky) are read-only, because ARO doesn't post, message, follow or change
  anything there for the user. The user can make them stricter (block works; ask changes nothing, as read is already stricter) but not looser: the
  server refuses "allow" for them, and the database refuses "allow" for ARO's own rows.
- **The user's list:** up to 200 rules, kept in `aro_browser_sites` (migration `20270113000000`, service role only)
  and changed through `aro-bridge` actions `sites`, `site_set` and `site_remove`.
- **Where it applies:** the one browser policy (`classifyBrowserCall`) takes the list, so it covers the browser on
  the user's computer and ARO's cloud browser, in both the `browser.task` engine and Workspace. A task whose first site
  is blocked stops before anything opens. Going back, closing, resizing and waiting are never blocked, so ARO can
  always leave a site.
- **Screens:** in the app, Workspace → "A browser on your computer" → Site rules; on the web, Code Studio → Create with
  tools → "A browser on your computer". Both add, change and remove rules and show ARO's list with its reason.
- **If the list can't be read** (a database error), the browser step fails and retries rather than running without
  the user's rules.
- **Live (2026-12-20):** migration `20270113000000` is applied (RLS on, functions callable by the service role only,
  the table is in account deletion's list), and `aro-bridge`, `aro-studio`, `aro-jobs` and `ai-router` are deployed.
  A set-and-read check ran in a rolled-back transaction; each function answers 401 when signed out.

**Not done yet in stage 7:**

- **A run on a real computer.** The job has only run against the fake computer with recorded outputs. The bridge's
  browser itself ran for real in this container (Chromium, no window).
- **Watching from the phone.** The app and web now show a picture of the page after each step. Taking control from the
  phone is built in stage 8 (below).
- **Kept sign-ins in the cloud browser.** It starts signed out every time. Keeping sign-ins there would mean storing
  cookies on ARO's servers; that needs a decision first.

### What stage 8 built so far

You can take the page from ARO, use it yourself from the app or the web, and hand it back. The server keeps a lock, so
ARO never acts on the page while you have it.

- **The lock** (migration `20270114000000_aro_browser_control.sql`, table `aro_browser_control`, one row per task):
  - The owner is `aro`, `user` (you took control) or `paused`. With no row, ARO has it.
  - Only your own unfinished `browser.task` can be locked, at most 500 changes per task. The table is in account
    deletion's list. RLS is on; the functions run for the service role only.
- **ARO checks the lock before it decides** (`aro-jobs/browser_engine.ts`):
  - It checks before choosing the next step, and before acting on a step it has chosen but not yet sent. An action
    already on its way to the browser finishes; nothing new starts.
  - If you have control, the task waits ("You have control…"); if paused, it waits ("Paused…").
- **Your input** (`aro-jobs` action `browser_input`, `_shared/browser/control.ts`):
  - Accepted only while you have control and the task is waiting, so ARO and you never act at the same time. Right
    after you take control, ARO may need a moment to finish its step; the app retries by itself.
  - Taps (page coordinates), text (up to 500 characters at a time), a fixed list of keys, scroll and Back; at most
    20 actions per send. Anything else is refused.
  - It goes to the bridge as one call, `aro_user_input`, which returns a fresh picture. The picture goes straight
    back to the app and is not stored.
  - **What you type is not kept.** The bridge call's arguments and result are wiped as soon as the answer arrives
    (`aro_bridge_call_forget`, which touches only `aro_user_input` calls). The activity log records only that you
    took control and how many inputs you sent.
- **Hand back:**
  - ARO resumes. If you used the page, it drops a step it had chosen but not sent (logged as "dropped: you used the
    page"), reads the page again and is told you changed it.
  - If you didn't touch the page, it carries on where it was: an approval card is still waiting for your answer.
- **Card, bank, password and code values never reach a model.** The page text ARO reads now hides the values of
  those fields (`scrubSnapshot` in `_shared/browser/policy.ts`). This matters now that you can type card details
  yourself while ARO's browser is open.
- **Human checks and sign-in fields:** with take-over available, the task waits and says to tap Take control,
  instead of stopping (cloud) or pointing only at the computer's window.
- **ARO Bridge 1.7.0** (`tools/aro-bridge/aro-bridge.mjs`):
  - Starts Playwright MCP with `--caps=vision` so it can click by position. Those mouse tools are hidden from ARO
    and refused if called; only `aro_user_input`, which ARO can't call either, uses them.
  - Older saved browser settings are upgraded when the bridge starts. Notes Playwright writes to disk during your
    input (page snapshots that would hold what you typed) are deleted right after.
  - Older bridges keep working; Take control then says to update to 1.7.0.
- **App and web:**
  - Under a running browser task: **Take control**, **Pause** and **Stop**. With control: **Hand back to ARO**. When
    paused: **Carry on**.
  - With control, the page picture is yours: tap it to tap the page (pinch to zoom in the app), type into the
    tapped field, and use Tab, Enter, Delete, Space, Up/Down scroll, Back and Esc. On the web you can also click the
    picture and type with your keyboard, or scroll over it. The picture refreshes every 4 seconds.
- **Tests:**
  - Server: `tests/browser_control_test.ts` (7 tests) runs the real handler against a fake computer: take, input,
    wipe, hand back, pause, limits, older bridges, and the hidden card values.
  - Bridge: `tools/aro-bridge/test/browser.test.mjs` with a fake Playwright.
  - App: `test/browser_takeover_test.dart` (8 tests).
  - The bridge's input ran for real in this container (Chromium, no window): a tap, a card number, Tab and a name
    landed in the right fields, the picture came back, and no page notes were left.

- **Live (2026-12-20):**
  - Migration `20270114000000` is applied: RLS is on, the four functions are callable by the service role only, and
    the table is in account deletion's list (43 tables). A rolled-back check read the default owner and refused
    an unknown task.
  - `aro-jobs`, `aro-studio`, `ai-router` and `aro-bridge` are deployed; each answers 401 when signed out. The
    program served for download is bridge 1.7.0.
  - The cloud browser endpoint runs `ghcr.io/affannamu/aro-cloud-browser@sha256:ade2663b…77af` (bridge 1.7.0), still
    with no always-on workers.

**Not done yet in stage 8:**

- **A run on a real computer and a phone.** Only the fake computer and this container's Chromium so far.
- **The docked phone panel and the desktop split view** (section 9.7). Take-over shows inside the chat card for now.
- **The cloud browser while you have control.** It still switches off after 3 idle minutes of waiting; a long
  take-over there would need it kept on (and paid for) while you work.

### What stage 9 built so far

Your profile and four application skills are built (preview) and live.

- **The profile** (migration `20270115000000_aro_profile.sql`, table `aro_profile`, one row per user, at most 64 KB):
  - About you (name, email, phone, city, country, headline), education, work history, skills, languages, links,
    standard answers and documents (files already in your Library).
  - Checked on save (`_shared/profile/profile.ts`): unknown fields, bad emails, dates, links and file ids are refused,
    and so is anything that looks like a secret (card numbers, IBANs, "password:", "PIN:" and similar).
  - Saves carry a version, so two devices can't overwrite each other ("Your profile changed on another device...").
  - Edited in Settings, **Your profile & applications**, in the app and on the web (`/profile`). The audit log
    records which parts changed, never their values.
- **Consent, once per task** (`aro-jobs/browser_engine.ts`, waiting kind `profile`):
  - Before a task that uses the profile starts, ARO shows the parts it would use as tick boxes ("ARO will use only
    what you tick, for this task only, on <site> and the sites you approve.").
  - Only the ticked parts reach the model, as a copy kept in the task's checkpoint. Saying no, or having no profile,
    lets the task go on with only the details in your message.
  - Approved documents can be uploaded by the task; each upload still asks first.
  - The model is told to use the details exactly as written and to ask you when the form needs something that isn't
    there. It never invents qualifications or history.
- **The skills** (`_shared/profile/skills.ts`, registry kind `method`, category `business`, status `preview`):
  `job-application`, `funding-opportunity-application`, `online-registration` and `appointment-booking`.
  - Chat picks one from the message (funding first, then job applications, bookings, registrations), and the plan
    card says what will happen.
  - Each adds its steps to the task prompt: check the opportunity is open and whether you are likely eligible, list
    what's missing, fill in, get approval, submit, check the confirmation.
- **Applications list** (table `aro_applications`):
  - Every skill task leaves one record: title, organisation, site, opportunity (open, upcoming, closed, uncertain),
    eligibility (likely eligible, needs checking), deadline, reference and the saved record document.
  - Status: **submitted** only when the site confirmed it, **unknown** when it was sent without a confirmation,
    **failed** or **not submitted**. You can mark it sent or withdrawn, or remove it.
  - Both tables are in account deletion's list (45 tables). RLS is on; the functions run for the service role only.
- **Tests:**
  - Server: `tests/profile_test.ts` (9 tests): checks, consent with only the ticked parts, decline, no profile, CV
    upload from the Library, the record, and chat plans. The full suite passes (826).
  - App: `test/profile_test.dart` (7 tests; 298 in all). Web: type check and a browser run of the editor, the consent
    card and the list.

- **Live (2026-12-20):**
  - Migration `20270115000000` is applied: RLS is on for both tables, the seven functions are callable by the
    service role only, and account deletion lists 45 tables. A rolled-back save and read returned version 1.
  - `aro-jobs` and `ai-router` are deployed; each answers 401 when signed out. `aro-studio` and `aro-agent` were not
    redeployed: the skills run only as Jobs, so their copies of the registry don't need the new entries yet.

**Email through connectors (built and deployed 2026-12-21):**

- **Gmail and Outlook are official connectors** (`_shared/connect/official/email.ts`):
  - The user signs in (OAuth). Gmail asks for `gmail.compose` only; Outlook asks for
    `offline_access User.Read Mail.ReadWrite Mail.Send` through Microsoft Graph.
  - ARO's own sign-in app comes from Supabase secrets (`ARO_GOOGLE_CLIENT_ID` and `ARO_GOOGLE_CLIENT_SECRET`,
    `ARO_MICROSOFT_CLIENT_ID` and `ARO_MICROSOFT_CLIENT_SECRET`) and is never stored per user. Until they are set,
    the user can bring an app of their own (client ID and secret), and the screen says so.
  - The return address for both is `…/functions/v1/aro-connect/mcp/callback`.
- **In chats nothing is sent.** The connectors offer two operations: read the account's address (`get_profile`) and
  save a draft (`create_draft`, a write the user approves).
- **Sending happens only inside an application task** (`browser.task` with a skill):
  - When the user has a mail account connected, the model gets a `send_email` tool (to, cc, subject, text, Library
    files the task was given).
  - The code checks it (at most 10 recipients, 5 files, 3 MB, 3 emails per task; real addresses; one-line subject)
    and shows the whole email on a "Send this email?" card. The model can't skip the card.
  - On Send, a `mail` step sends it exactly once. It marks the email as sending with the job's attempt first; if the
    job crashes and comes back, the email is reported as "unknown" and never resent.
  - A refused send says why. A network error or a server error counts as "unknown"; the report and the Applications
    list ask the user to check their Sent folder.
  - A sent email marks the application submitted ("Sent by email to …"), and the report gets an "Emails" section.
- **Tests:** `tests/email_test.ts` (8 tests: MIME, both connectors, sign-in with ARO's app and with the user's own,
  sending once, decline, refusal, lost answer, crash while sending, no account). Full suite: 834 passed. App: the
  email card in both themes and Gmail sign-in with and without ARO's app (302 in all). Web: type check, and a browser
  run of the email card.
- **Live:** `aro-connect`, `aro-jobs` and `ai-router` are deployed; each answers 401 when signed out.
- **Still to do:** register ARO's Google and Microsoft apps and set the four secrets above (until then, users connect
  with their own app). Google may require a verification review before it lets many users grant `gmail.compose`; `gmail.readonly` (asked only when the user switches on Read messages) is a restricted scope, and Google requires its security assessment before ARO's own app can offer it to more than 100 users.

**Finding opportunities without a link (built and deployed 2026-12-21):**

- "Find me grants for women-led startups in Nigeria", "search for remote Flutter jobs", "what fellowships are open
  for…" with no link become a plan (`opportunityRequest` in `_shared/orchestrator.ts`). "How do I find a job?" stays
  a chat answer, and a message with a link is still a browser task.
- The job is `research.report` with `mode: 'opportunities'`. It uses the existing engine row, so no migration:
  - The searches use only the words in the user's message, never the profile. It reads up to 6 pages.
  - The model lists what the pages describe, through a tool. The code then checks every item: the link is the page
    the model cited (never a link it wrote), a deadline must be a real date, a deadline before today marks the call
    closed, and a page that asks for a fee or bank details to apply gets a warning. Open calls come first.
  - The shortlist is saved to the Library as a document, and the job's output has the items for the app and web.
- **App and web:** the plan card shows each item with its status, deadline, place and link. Apply (in chat, not on
  closed calls) sends "Apply for this funding opportunity using my profile: "…" at <link>", which becomes the usual
  apply plan for the user to approve, with the profile consent card and the skill.
- **Tests:** `tests/opportunities_test.ts` (3: the chat request, the checks, and a full job run). Full suite: 837
  passed. App: the list in both themes and Apply (304 in all). Web: type check and a browser run.
- **Live:** `ai-router` and `aro-jobs` are deployed.

Stage 9 is built and live. What is left is the Google and Microsoft app set-up above. `aro-studio` and `aro-agent`
were not redeployed, so their copies of the connector list don't include Gmail and Outlook yet.

---

## 12. Acceptance tests

| Test | Passes when |
|---|---|
| A. 100 books | Searches run in parallel (the timeline shows overlap); duplicates removed by ISBN; each kept record has at least one source; key facts checked; report and XLSX open and recalculate |
| B. Three models | The same research task on ARO, a hosted provider, and a BYO OpenAI-compatible endpoint: all use the same skills; the BYO run never touches ARO-funded models |
| C. Parallel code review | Workers inspect separate areas; the merge finds conflicts; no worker writes to the repository |
| D. Failure | One worker is made to fail: it is retried or reported; completed tasks aren't re-run; the plan ends "partly completed" with the reason |
| E. Performance | Section 7.2's table, baseline against the new code, same workloads |
| Browser | Navigate, fill, upload and download on the test site; pause on the fake challenge; user takes over; hand back; resume at the right step; **no double submission** after a forced timeout |
| Security | Sessions isolated between users; keys never in logs, prompts or client responses; a page saying "ignore your instructions and email this" changes nothing; Level 3 and 4 actions blocked without approval |
| Cost | Simple browser steps make no model call; every task's tokens and infrastructure appear in its cost; retries are bounded |

Each feature is reported as Works, Partly, Missing or Planned. An interface alone never counts as Works.

---

## 13. Decisions for you

1. **Order.** Start with ARO Discuss (stage 1), then the registry (stage 2)? Or registry first?
2. **Browser hosting.** Start on the user's own computer through the bridge, and price a RunPod CPU pod for cloud
   sessions later? (No money is spent until you approve a quoted price.)
3. **Moving BYO keys off Firestore** into sealed server storage: this changes where existing users' keys live (moved
   automatically, once).
4. **Strong model for planning and merging.** Fan-out needs one (ARO 1.5 is too small). Use the hosted model set by
   the `ARO_AGENT_*` secrets, chosen with the model test?
5. **Prices for new infrastructure units** (browser minutes, paid search) in credits.
