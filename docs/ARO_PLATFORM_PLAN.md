# ARO AI — Platform Plan (step-by-step build guide)

This is the engineering answer to the **ARO AI Master Product Vision & Engineering Architecture** (NASARA AI LAB).
It covers the 12 points that section 16 asks for before major code changes. It is based on a read of this repository
and of the related ARO repositories, and it ends with a numbered build plan: each step can be started on its own
("do step 2.3") and has a clear test for when it is done.

Status words used below: **Real** (works and was run), **Built** (code and tests exist, not live yet), **Missing**.
The rules this plan follows:

- **Nothing is dismantled.** ARO 1.5 and its capabilities (`aro-1.5`, `aro-code`, `aro-research`,
  `aro-translate`) stay as they are: same endpoint and IDs. The ARO Code agent, the Knowledge Base, memory and
  ARO Verified all stay, and the new structure is built around them.
- **No rewrite.** Each step changes one layer and keeps the app working between steps.
- **No money is spent without your approval.** Phases 0–4 run on what you already have (Supabase, Firebase, the
  scale-to-zero ARO endpoint). Every engine that costs per use comes in Phase 5. Each one shows a price before it
  runs, and none of them keeps an always-on worker.

---

## 1. Understanding of the vision

ARO AI is **one place where a person talks to an AI that can make anything**. The person chats in plain language.
ARO understands the goal and plans the work. ARO runs the work in the background on the right engine: code,
research, image, voice, music, video or 3D. ARO keeps every result as a versioned asset inside a project, so the
next request can build on it. Examples: lyrics → song → music video, or a sketch → 3D model → game asset.

Three ideas carry the whole product:

1. **Chat is the front door; Studios are the workbenches.** Most work starts in chat. A Studio (Video, Music, 3D,
   Image, Code, Voice, Research) is the specialised screen for refining one kind of output. Studios and chat read
   and write the same projects and assets.
2. **Work is a job, not a request.** Generation takes seconds to minutes, so it runs as a background job that
   moves through clear states (queued → planning → running → processing → reviewing → completed, or failed,
   cancelled, waiting for approval, or waiting for another job). The user can leave the screen and come back. The
   job, its progress and its result are still there on the phone and on the web.
3. **ARO is the brain; engines are replaceable.** The orchestrator decides *what* to do. Engines (our own models,
   open-source models on our GPUs, or outside APIs) do the *how*. An engine can be swapped for a better or
   cheaper one without changing the product.

The ARO model family is the product's own intelligence. The general, Code, Research and Translate capabilities
power chat, planning and the coding agent today, and later generations add more. This is kept separate from
**Studios** (screens) and **engines** (whatever produces a file).

---

## 2. How Chat, the Orchestrator, Engines, Studios, Projects and Assets work together

| Piece | What it is | Where it lives (target) |
|---|---|---|
| **Chat** | Conversation with ARO. Answers directly, or proposes a plan and starts jobs. Shows job cards inline. | Flutter `chat_screen`, Next.js web, `ai-router` |
| **Orchestrator** | Reads the goal, picks a Studio and engine, makes a plan (a small graph of jobs), estimates cost, asks for approval when it costs money, starts jobs, reviews results. | `ai-router` (intent and plan) plus the new `aro-jobs` function (execution) |
| **Engines** | Do one kind of work: `aro-1.5` text, the code agent, ARO Verified research, TripoSG 3D, a music API, FLUX image, Wan video, Kokoro voice… Each is registered with what it accepts, what it costs and where it runs. | The `engines` table plus one adapter file per engine |
| **Jobs** | One unit of background work with a state, progress, input, output, cost and events. Jobs can depend on other jobs. | Postgres `jobs`, `job_dependencies`, `job_events` |
| **Studios** | Focused screens for one output type: settings, preview, versions, "regenerate", "send to another Studio". | Flutter and web screens; a Studio is a client concept plus a list of the engines it uses |
| **Projects** | A container for related work: conversations, assets and jobs. "My album", "Delivery app", "Car model". | Postgres `projects` (conversations point at it) |
| **Assets** | Every result: text, code, image, audio, video, 3D model, dataset. It is versioned, and it records which job, prompt and parent asset made it. | Postgres `assets` and `asset_versions` (files in object storage) |

**One request, end to end.** "Make a 30-second music video for my song 'Sunrise'":

1. **Chat** sends the message to `ai-router`.
2. The **orchestrator** (ARO 1.5 with a planning tool) sees that it needs a song asset, a set of images or clips,
   and a video edit. It finds "Sunrise" in the project's assets and builds a plan of three jobs. Job B (visuals)
   waits for job A (beat analysis), and job C (edit) waits for both. It prices each job.
3. The plan costs money, so the jobs are created in state **WAITING_FOR_USER_APPROVAL**, and chat shows a plan
   card: steps, engines, price in credits, and Approve / Edit / Cancel.
4. When the user approves, the jobs move to **QUEUED**. The `aro-jobs` dispatcher claims job A and sends it to its
   engine, and the engine calls back when it is done. Realtime pushes every state change to the phone and the web.
5. Job A's output becomes an **asset version**. Jobs B and C unblock in turn. Their outputs are assets too, linked
   to their parents.
6. In **REVIEWING**, the orchestrator checks the output against the request (length, format and a model check
   where one is possible) before **COMPLETED**.
7. The final video appears in chat, in the project and in the **Library**. Opening it goes to the **Video Studio**,
   where the user can trim, restyle or regenerate. That creates a new version and keeps the old one.

---

## 3. Architecture diagram

```mermaid
flowchart TB
  subgraph Clients
    M[Flutter mobile app]
    W[Next.js web app]
  end
  subgraph Auth
    FA[Firebase Auth - ID tokens]
  end
  subgraph Gateway["Supabase Edge Functions (TypeScript, scale to zero)"]
    R[ai-router<br/>chat, intent, plan, KB, memory, verify]
    AG[aro-agent<br/>code agent]
    J[aro-jobs<br/>submit, dispatch, callback, cancel]
    K[aro-knowledge]
    AD[aro-admin]
  end
  subgraph Data
    FS[(Firestore<br/>conversations, messages,<br/>agent sessions - existing)]
    PG[(Supabase Postgres<br/>projects, assets, jobs, events,<br/>entitlements, credits, usage, KB)]
    RT[[Supabase Realtime<br/>job + asset changes]]
    OS[(Object storage<br/>Supabase Storage now, R2 later)]
    CRON[[pg_cron + pg_net<br/>dispatcher tick]]
  end
  subgraph Engines["Engines (Python on GPU / CPU, or outside APIs)"]
    ARO[ARO 1.5 vLLM<br/>RunPod serverless]
    SB[Sandbox CPU endpoint]
    E3D[3D worker - TripoSG<br/>aro-3d-studio]
    EMU[Music API adapters<br/>from DeenVoice]
    EIMG[Image - FLUX schnell]
    EVID[Video - Wan2.1]
    EVOX[Voice - Kokoro / Whisper]
  end
  M & W -->|ID token| R & AG & J
  M & W --- FA
  M & W <-->|chat history| FS
  M & W <-->|subscribe| RT
  R --> ARO
  AG --> ARO & SB
  R -->|create jobs| J
  J <--> PG
  CRON --> J
  PG --> RT
  J -->|/run, signed URLs| E3D & EMU & EIMG & EVID & EVOX
  E3D & EMU & EIMG & EVID & EVOX -->|outputs| OS
  E3D & EMU & EIMG & EVID & EVOX -->|webhook| J
  M & W -->|signed URL| OS
```

---

## 4. Review of the existing implementation

### 4.1 This repository (`corebridge_ai`): what is real

| Area | State | Notes |
|---|---|---|
| ARO 1.5 serving | **Real** | RunPod serverless vLLM, scale-to-zero; the research adapter is loaded; Code and Translate run on the general weights |
| `ai-router` | **Real** | Model routing, entitlements, fallback, streaming, web search, compute pre-pass, KB, memory, summaries, code review, ARO help, ARO Verified |
| `aro-agent` (ARO Code) | **Real** | State machine, plan/approve, tests, `ask_user`, checkpoints, episodes, grep over a repo snapshot, git history, sandbox |
| Entitlements, credits, usage, rate limits, budget breaker | **Real** | Postgres, service-role RPCs, RLS on |
| Knowledge Base, memory, rolling summaries | **Real** | Hybrid search (text, trigram, vector) |
| Sandbox CPU endpoint | **Built** | Deployed. The app reaches it only once you set the `SANDBOX_URL` secret |
| Persistent workspace server | **Built** | Not launched (it would be always on, about $43/month) |
| Flutter app | **Real** | Chat, Code, repo agent, Projects, Artifacts, Files, KB, Prompt library, History, Memory, Plan, Admin, Settings |
| Next.js web app (`apps/web`) | **Partial** | Layout, settings, workspace, artifacts and model catalogue. Not at parity with mobile |
| Projects | **Partial** | A Firestore `projects` collection exists, and conversations can carry a `projectId`. Nothing else (assets, jobs) is attached to a project |
| Assets / jobs / Studios / generation engines | **Missing** | Artifacts are Firestore documents with versions. That is a good start for text and code, but it isn't a general asset store |

### 4.2 Why history is lost when a repo is connected

Chat history works because it is a simple Firestore query (`conversations where ownerId ==, orderBy updatedAt`).
Repo-agent history is stored separately in `agentSessions`, and it breaks for three reasons that add up:

1. **The query needs a composite index that was never deployed.** `watchSessions` filters on `ownerId` and
   `repoFullName` and sorts by `updatedAt`. Firestore refuses that query unless the composite index exists in the
   project. The index is in `firestore/firestore.indexes.json`, but **no workflow or script deploys
   `firestore.rules` or `firestore.indexes.json`**. Unless they were deployed by hand, the query fails.
2. **The failure is invisible.** The "past tasks" sheet reads `snapshot.data ?? const []`, so a failed query
   looks like "No past tasks in this repo yet."
3. **Saves can fail silently.** `save()` is wrapped in `catch (_)`. A session document holds the agent state
   (transcript up to about 250k characters, plus staged file contents) and up to 60 detailed timeline steps.
   Together that can exceed Firestore's 1 MiB document limit. The write is then rejected and nobody is told.

The repo-agent sessions also never appear in the main **History** screen, which lists only conversations.
Step 0.1 fixes all of this. Section 9 then moves long-lived work records to the shared data model.

### 4.3 Related ARO repositories (read for reuse)

| Repo | What it has | State |
|---|---|---|
| `AffanNamu/ARO-3D-STUDIO` | Full 3D pipeline: image → TripoSG → mesh repair, UVs, textures, LOD, collision, validation (50 rules) → GLB/glTF/OBJ/Unity. `aro_cloud`: multi-user API, **Postgres job state machine with compare-and-set and an event per change, credit reserve/capture/release, idempotency, "never resend an ambiguous dispatch" rule, deadlines, output verification**. RunPod worker image on GHCR. Next.js web app with a 3D viewer. | **Real**: one TripoSG run on an RTX 4090 through RunPod (2026-11-23). The full app path is not live. TripoSG's licence excludes the EU, UK and South Korea, which is a legal decision before launch |
| `AffanNamu/Mic` (DeenVoice) | Flutter app plus backend: voice consent, encrypted storage, append-only credit ledger, idempotent persistent jobs with crash recovery, signed audio links. Music adapters for **Mureka** and **WaveSpeed** (fail closed). | **Built**: plumbing verified with a test double. No real song has been made |
| `AffanNamu/lyrics` (LYRICS Studio) | Offline video and lyric editor (web, plus a Capacitor Android build): clips, trims, transitions, filters, tap-to-sync lyrics, LRC/SRT, 19 animated templates, on-device vocal detection (YAMNet), WebCodecs export to MP4/WebM. | **Real**: runs on the device at **zero server cost** |
| `AffanNamu/nasara-ai-lab` | FastAPI starter: provider registry (OpenAI-compatible, vLLM), streaming chat, Postgres schema, JWT auth. | Foundation only. This repo already does more |
| `AffanNamu/Wan2.1` | Fork of the Wan2.1 video model. | Upstream code. Needs a 24 GB+ GPU |
| `gombi-pro-s/ARO-AI-3D-STUDIO` | — | Empty repository |

---

## 5. Reusable components

| Component | From | Becomes |
|---|---|---|
| ARO 1.5 endpoint, router, fallback, entitlements, credits, usage, rate limits | this repo | Unchanged; the orchestrator runs on top of them |
| Agent state machine, plan/approve, `ask_user`, checkpoints | `aro-agent` | Pattern for **WAITING_FOR_USER_APPROVAL** and for the orchestrator's plan → approve → run |
| Plan tool, `fallbackPlan`, `formatPlan` | `aro-agent/plan.ts` | The orchestrator's job-plan tool (same schema-validated style) |
| ARO Verified (claims → evidence → verdicts) | `_shared/verify.ts` | The **REVIEWING** step for research and text jobs; the Research Studio |
| KB, memory, summaries | `_shared/knowledge.ts` and others | Project-scoped context: a project's documents and assets feed its chats |
| Job state machine, CAS transitions, events, credit reserve/capture/release, ambiguity rule, deadlines, output gate | `aro-3d-studio/aro_cloud` (Python) | Ported to SQL functions and TypeScript in `aro-jobs`. It is the most valuable piece to reuse |
| 3D worker (TripoSG, pipeline, validation, export) | `aro-3d-studio/aro_worker` | The 3D Studio engine, unchanged, called by `aro-jobs` |
| 3D viewer (web) | `aro-3d-studio/apps/web` | The 3D Studio preview on the web; on mobile, `model_viewer_plus` |
| Music provider adapters, consent, voice storage | `Mic/backend/src/provider` | Music and Voice engines (adapter code ported as-is) |
| Video/lyric editor | `lyrics` | The Video Studio editor: free, on the device, embedded in a web view on mobile and directly on the web |
| Artifacts with versions | Firestore `artifacts` | Kept. Each artifact is mirrored as a text/code asset in Step 2.4 |

---

## 6. Missing components

1. Shared **projects / assets / asset versions / lineage** data model in Postgres.
2. **Job system**: tables, state machine, dependencies, dispatcher, engine callbacks, Realtime, cancel, retries,
   deadlines.
3. **Engine registry and adapters** (capabilities, cost model, limits, licence region notes).
4. **Orchestrator**: intent → Studio, multi-step plans, cost quote, approval card, review step.
5. **New navigation and design system** matching the mockups: Chat, Studios, Projects, Library, History,
   Settings, plus the onboarding and login screens.
6. **Studios** screens (Code, Research, Image, Voice, Music, Video, 3D) with versions and "send to Studio".
7. **Library** (all assets, filtered by type and project) and a **unified History** (chats, agent tasks, jobs).
8. **Web parity** in `apps/web` for the same screens.
9. **Payments** (buying credits and subscriptions). The ledger exists; there is no payment provider yet.
10. **Rules and index deployment** for Firestore, plus monitoring of failed jobs.

---

## 7. Rust / Python service boundaries

The master plan proposes Rust (Tokio/Axum) for infrastructure and Python for AI. The recommendation is to adopt
that split **where it pays for itself, and not as a rewrite**:

| Layer | Language now | Why | When to change |
|---|---|---|---|
| Gateway, orchestrator, job dispatcher, billing | **TypeScript on Supabase Edge Functions** (as today) | Already built and tested (162 tests); free tier; scales to zero; no servers to run. Each job step is short (submit, callback), and the long waits happen on the engine side | Move a hot path to **Rust (Axum)** only when measurements show Edge limits hurting: CPU time per call, concurrency, or a need for long-lived WebSocket streams. First candidate: a realtime job-progress gateway or media proxy |
| AI engines (model inference, 3D, image, video, voice) | **Python** on RunPod serverless GPU/CPU | The model ecosystem is Python; the 3D worker already exists in Python | No change |
| Data rules (credits, state transitions) | **SQL functions in Postgres** | One source of truth, transactional, callable only with the service role (the pattern already used for entitlements) | No change |
| Client-side media editing | **JS/WebCodecs** (LYRICS Studio) | Free, offline, no upload | No change |

The boundary contract is the same in every case. A service talks to engines through a small **engine adapter
interface**: `submit(input) → providerJobId`, `status(id)`, `cancel(id)`, plus a webhook. It talks to data only
through RPCs. A Rust service can later replace one TypeScript piece behind that same contract without touching
the others.

---

## 8. Async job architecture

### 8.1 Tables (Supabase Postgres)

```
jobs(id uuid pk, owner_id text, project_id uuid null, conversation_id text null,
     kind text,               -- 'image.generate', 'music.generate', '3d.from_image', 'video.edit', 'research.report' …
     engine text,             -- engines.id
     state text,              -- see 8.2
     stage text,              -- short human label: "Generating your song"
     progress real,           -- 0..1, when the engine reports it
     input jsonb, output jsonb, error_code text, error_message text,
     quote_credits int, reserved_credits int, charged_credits int,
     idempotency_key text unique per owner, attempt int, max_attempts int,
     provider_job_id text, dispatch_started_at timestamptz, deadline_at timestamptz,
     parent_job_id uuid null, plan_id uuid null,
     created_at, updated_at, completed_at)
job_dependencies(job_id, depends_on_job_id, pk(job_id, depends_on_job_id))
job_events(id bigserial, job_id, from_state, to_state, note, data jsonb, at)
engines(id text pk, kind text, provider text, studio text, status text,  -- 'live' | 'preview' | 'off'
        cost_model jsonb,     -- e.g. {"per_second_usd":0.00031,"credits_per_unit":…}
        limits jsonb, regions_blocked text[], config jsonb)
```

### 8.2 States and transitions

```
                      ┌──────────── WAITING_FOR_USER_APPROVAL ──(approve)──┐
 (create) ─► QUEUED ◄─┤                                                    │
                      └──────────── WAITING_FOR_DEPENDENCY ──(deps done)───┘
 QUEUED ─► PLANNING ─► RUNNING ─► PROCESSING ─► REVIEWING ─► COMPLETED
   any active state ─► FAILED          QUEUED..PROCESSING ─► CANCELLED
   RUNNING/PROCESSING ─► QUEUED   (only a retry that provably started nothing)
```

- Every transition is **one SQL function** (`aro_job_transition`). It compares and sets on the current state and
  writes a `job_events` row in the same transaction. Two dispatchers can never advance the same job twice.
- **Credits** are reserved when the job is created (or when it is approved), captured on COMPLETED, and released
  on FAILED or CANCELLED, in the same transaction. This reuses the existing `credit_ledger` and the 3D Studio's
  rules.
- **Ambiguity rule** (from the 3D Studio): `dispatch_started_at` is written before the engine is called. If the
  call times out after sending, the job is **never re-sent**; its status is read from the engine. Only a refusal
  that started nothing (429, provider unreachable) is retried.
- **Deadlines** use the database clock. A job past its deadline is read once more (finished work is kept), then
  cancelled and refunded.
- **Output gate:** an engine's answer isn't a result until `aro-jobs` checks the file. It must exist and match its
  hash, parse, and fit the size and length limits. Only then is the asset version recorded.

### 8.3 Moving parts (all free tier)

| Part | How |
|---|---|
| Submit / approve / cancel | `aro-jobs` Edge Function (Firebase ID token → owner), idempotency key from the client |
| Dispatcher tick | `pg_cron` every minute calls `aro-jobs/tick` through `pg_net`. Submit also triggers an immediate dispatch, so the minute tick is only the safety net. Claims use `FOR UPDATE SKIP LOCKED` |
| Engine completion | RunPod `/run` with `webhook` → `aro-jobs/callback` (HMAC-signed per job). APIs that only poll are polled by the tick |
| Dependencies | When a job completes, dependents whose dependencies are all COMPLETED move WAITING_FOR_DEPENDENCY → QUEUED. A failed dependency fails its dependents ("blocked by …") |
| Progress to the UI | Supabase **Realtime** on `jobs` filtered by `owner_id`. The app subscribes through a short-lived token from `aro-jobs` (Firebase-authenticated) |
| Files | Engines receive **signed upload URLs** only, never storage keys; outputs go to object storage; clients read through signed URLs |

---

## 9. Shared project / asset architecture

### 9.1 Where data lives

Today two databases share the work: **Firestore** (chat, artifacts, files metadata, projects, agent sessions) and
**Supabase Postgres** (entitlements, credits, usage, KB, memory, agent checkpoints). The recommendation:

- **Keep Firestore for conversations and messages.** It works, the app streams it, and moving it brings no gain
  now.
- **Put everything new in Postgres:** projects, assets, versions, lineage and jobs. These need transactions with
  credits, joins (project → assets → jobs), and server-side rules. Postgres already holds the credit ledger.
- **Bridge:** `projects.id` is a Postgres UUID. Firestore conversations and agent sessions store it as `projectId`.
  The existing Firestore projects are migrated once (Step 2.2).

### 9.2 Tables

```
projects(id uuid pk, owner_id text, name text, description text, cover_asset_id uuid null,
         settings jsonb, archived bool, created_at, updated_at)
assets(id uuid pk, owner_id text, project_id uuid null,
       kind text,            -- 'text' | 'code' | 'image' | 'audio' | 'video' | 'model3d' | 'dataset' | 'document'
       title text, current_version int, tags text[], source text,  -- 'chat' | 'studio' | 'upload' | 'agent'
       created_at, updated_at, deleted_at null)
asset_versions(asset_id, version int, storage_path text null, inline_text text null,
               mime text, bytes bigint, sha256 text, meta jsonb,   -- duration, resolution, triangles …
               job_id uuid null, prompt text null, created_at, pk(asset_id, version))
asset_links(from_asset_id, from_version, to_asset_id, to_version, relation text)  -- 'derived_from' | 'uses' | 'variant_of'
```

- **Cross-studio continuity** is `asset_links`. "Make a video from this song" creates a job whose input names the
  song asset version, and the result is linked as `uses`. The Library can then show "made from".
- **Storage layout:** `/{owner}/{project or 'inbox'}/{asset_id}/v{n}/{file}`. Use Supabase Storage now (1 GB free).
  Move large media to **Cloudflare R2** (10 GB free, no egress fees) when the 1 GB limit nears. Only the path
  prefix changes.
- **Security:** RLS on every table (owner only). All writes go through service-role RPCs called by Edge Functions
  that verified the Firebase ID token. This is the same pattern already used for entitlements.

---

## 10. Phased build plan

Each step lists **what changes**, **how it is tested**, and **its cost**. Phases 0–4 cost **$0** on the current free
tiers and scale-to-zero endpoints. Phase 5 engines cost per use and need your approval, engine by engine.

### Phase 0 — Fix and stabilise (free)

**Progress:** 0.1 done. 0.2 done on the code side: the workflow is in place and needs the secret, or a one-time console deploy. 0.3 done for chats and ARO Code tasks; jobs join in Phase 3.

| Step | What | Done when |
|---|---|---|
| **0.1** | **Repo-agent history fix.** Query `agentSessions` without the composite index (equality filters only, sorted on the device), so it works whether or not the index is deployed. Show query and save errors instead of hiding them. Keep the saved document under Firestore's 1 MiB limit (trim timeline details, then old transcript, and never fail the save). | Widget/unit tests: a size-guard test, plus an error state rendered in the sheet. A past task shows up after reopening the repo |
| **0.2** | **Deploy Firestore rules and indexes.** Add a GitHub workflow that deploys `firestore.rules` and `firestore.indexes.json` when a `FIREBASE_SERVICE_ACCOUNT` secret is set (you add it in GitHub settings), or deploy once from the Firebase console. | The workflow run is green, or the console shows the indexes as "Enabled" |
| **0.3** | **Unified History**: one list with chats, ARO Code tasks (all repos) and, later, jobs. It has filters and search and opens each item where it belongs. | History shows agent tasks next to chats |
| **0.4** | **Error surfacing everywhere**: replace silent `catch (_)` on saves (chat, artifacts, files, sessions) with a visible, retryable message. | Grep shows no silent catches on writes; tests for one screen per type |

### Phase 1 — New navigation and design (free)

**Progress:** 1.1–1.4 done. What changed: new colours and shared components; a bottom bar (Chat · Studios · Projects · Library) with a drawer on phones and a sidebar on wide screens; a welcome screen and Log In / Sign Up tabs; a Studios hub and Studio pages; a chat home with a Studio tile for each Studio. Chat is the start screen, and every old screen is still in the menu. Library gathers Artifacts and Files until Phase 2's asset store. Each Studio's status comes from `core/studios/studio_catalog.dart`: Code and Research are Available, the rest are Coming soon.

| Step | What | Done when |
|---|---|---|
| **1.1** | **Design tokens and components** from the mockups: colours, type scale, cards, chips, bottom bar, Studio tiles, job card. Done once in `core/theme` and shared by every new screen. | Golden/widget tests for the components |
| **1.2** | **New shell**. Mobile bottom bar: **Chat · Studios · Projects · Library · Profile**, with History and Settings in Profile and the drawer. Web: a left rail with the same items. Every existing screen stays reachable (Code, KB, Memory, Prompt library, Plan, Admin). | Router tests: every old route still resolves |
| **1.3** | **Onboarding and login** redesigned to the mockups (the auth logic is unchanged). | Auth flow test passes |
| **1.4** | **Studios hub**: tiles for Code, Research, Image, Voice, Music, Video and 3D. Each tile shows **Available**, **Preview** or **Coming soon** honestly from the engine registry. Code opens the existing repo agent; Research opens chat in Research mode with ARO Verified on. | Each tile opens something real or says why not |

**Clean-up (2026-12-07): chat first.** The app has no bottom bar and no Studio tiles on the chat home: everything
starts in chat. Ask for a picture, a song, a 3D model, a video or code, and the finished result shows inside the chat
(preview, **Download**, Open) and is kept in its Studio and the Library (`widgets/chat_result.dart`). The menu keeps
Chat, Studios (folded until tapped), Projects, Library and the rest. Code Studio is **New workspace** plus recent chats; the
repository is picked at the top of the code chat like the model (`widgets/repo_picker.dart`), and "No repository" works
with tools only. GitHub is connected from that picker (`/code/connect`).

The website matches: Studios fold in the side menu, the chat page has no tiles, finished results show in chat with
**Download** (`components/ChatResult.tsx`), and Code Studio on the web runs real code chats (`components/CodeChat.tsx`,
`lib/code.ts`) with the same servers and saved chats as the app, so a chat started on one continues on the other. The
repository is picked at the top (`components/RepoPicker.tsx`), where GitHub is also connected.

### Phase 2 — Shared data foundation (free)

**Progress:** 2.1–2.4 done and deployed: migration `20261201000000_aro_projects_assets` (live), the `aro-assets` function (live) and the private `aro-assets` bucket.
- **Projects** now live in Postgres. Firestore projects are copied in once per device; the copy is safe to repeat, and each keeps its old id as `legacy_id`, so old chats still find their project.
- **Project pages** list the project's assets and chats.
- **Library → Assets** has a filter for each kind, upload, and per-item actions: open, copy, rename, move, delete.
- **Mirroring:** saved artifacts and uploaded files are added to the Library as they are saved, and older ones are copied in once.

| Step | What | Done when |
|---|---|---|
| **2.1** | Migration: `projects`, `assets`, `asset_versions`, `asset_links` with RLS and service-role RPCs. A new `aro-assets` function (or routes in `aro-jobs`) for list, get, create a version, and a signed URL. | PGlite tests for RPCs and isolation between users |
| **2.2** | **Projects move to Postgres**. One-time copy from Firestore `projects`. Conversations and agent sessions keep `projectId`. The Projects screen reads the new API. | Old projects appear; a new project has chats and assets |
| **2.3** | **Library screen**: every asset, filtered by kind and project, with a preview per kind (text, code, image, audio player, video player, 3D viewer later). | Library lists assets from a test account |
| **2.4** | **Chat outputs become assets**: saving an artifact, uploading a file or the agent's PR summary creates or updates an asset (artifacts stay in Firestore and get mirrored). | A saved chat artifact appears in the Library under its project |

### Phase 3 — Jobs and the orchestrator (free)

**Progress:** 3.1–3.5 done and deployed (migrations `20261202000000_aro_jobs` and `20261202000100_aro_jobs_schedule`, the `aro-jobs` function, and the updated `ai-router`).
- **Jobs:** plans, jobs, dependencies, events and engines in Postgres. Leases let several runners work without doing the same job twice. A failed step is retried (up to `max_attempts`); credits are reserved when a plan is approved and returned when it fails or is cancelled; jobs past their deadline are stopped.
- **Runner:** runs inside `aro-jobs` after it replies (`EdgeRuntime.waitUntil`), one step at a time within the function's time limit, saving progress after each step. Watching a plan moves it on, and a pg_cron tick every minute resumes waiting jobs (free; its run log is trimmed daily).
- **Engines:** `research.report` (plan → web search → cited report → ARO Verified check) and `text.document` (articles, essays, lyrics, video scripts, outlines). Results become Library assets.
- **Orchestrator v1 (rule-based):** in chat, a research report, "make a song" or "make a video" becomes a plan card to approve. Steps that need Studios not built yet are listed as "coming soon", never faked, and "Answer in chat instead" is always offered.
- **App:** live plan cards in chat (approve, cancel, progress, open result) and a Jobs tab in History.
- **Live check, 2026-11-29:** a real `text.document` job ran on ARO 1.5. The first attempt timed out while the model started up, was retried automatically, then completed and saved its lyrics in the Library.
- **Not done here:** progress is polled (every 3 s, then every 8 s) instead of pushed with Supabase Realtime, because Realtime needs Supabase sign-in and the app signs in with Firebase. Engine webhooks (for RunPod engines) come with the first paid engine in Phase 5.

| Step | What | Done when |
|---|---|---|
| **3.1** | Migration: `jobs`, `job_dependencies`, `job_events`, `engines`, and the transition, claim and credit functions. This ports the 3D Studio's rules. | State-machine tests: illegal transitions refused, credit invariants hold, two concurrent claims → one winner |
| **3.2** | `aro-jobs` function: submit, approve, cancel, tick, callback (HMAC), dependency release, deadlines, output gate. Built against a **test-double engine** (labelled, no AI). Enable `pg_cron` and `pg_net`. | End-to-end test with the double: submit → completed → asset version |
| **3.3** | **Realtime job cards** in chat and a **Jobs** section in History: live state, progress, cancel, open the result. | The card updates without a refresh; cancel refunds credits |
| **3.4** | **Orchestrator v1** in `ai-router`: a `plan_jobs` tool (schema-validated, like `plan.ts`) for requests that need a Studio. It quotes the cost and creates jobs in WAITING_FOR_USER_APPROVAL with an Approve / Edit / Cancel card. Plain questions are answered as today. | Routing tests: "write a poem" → answer, "make a song about…" → plan card |
| **3.5** | First **real free jobs** through the system: `research.report` (ARO 1.5 + web + ARO Verified), `code.task` (wraps an ARO Code run), `text.document`. They run on what we already pay nothing for. | A research report runs as a background job and lands in the Library |

### Phase 4 — Free Studios (free)

**Progress:** 4.1–4.4 done.
- **Video Studio (4.3):** the LYRICS Studio web editor is copied into the app (`assets/video_studio/`, kept up to date with `tool/sync_video_studio.sh` at a pinned commit). The app serves it to an in-app browser from the phone itself (127.0.0.1, a fixed port, plain HTTP allowed only for that address), because the editor needs a real web origin for its modules, worker and WebCodecs. Imports come from the phone or the ARO Library. An added script hands each export to the app, which offers "Save to Library" (up to 50 MB) and "Save to phone".
  - *Checked in Chromium against the real editor:* new project → import a song → Export → a 2.2 MB 1080×1920 video reached the app's save handler, with no page errors.
  - *Not yet tested on an Android phone.* Android's in-app browser normally exports MP4; desktop Chromium exported WebM.
- **Research Studio (4.2):** its own screen with deep reports (`research.report` jobs with a live plan card), quick answers with sources, "only my documents", and your reports. PDF and Word export of any text asset uses the existing `export-artifact` function.
- **Code Studio (4.1):** recent ARO Code tasks are shown on the Code screen. Each task's result (commits, pull request) is saved to the Library as a code asset (`source: agent`).
- **Web (4.4):** `apps/web` was a scaffold with empty config files and couldn't build. It is now a static Next.js site (no server cost) with:
  - email sign-in;
  - the mockup's sidebar;
  - chat, with ARO Auto, Web and Verify, saved to the same Firestore conversations as the phone, with live plan cards;
  - Studios, the Video Studio editor in a frame, the Research Studio, Code Studio tasks, Library (upload and open), Projects and History (chats and jobs).
  - New `Web CI` workflow (type check and static build).
  - Hosting is not set up yet: `out/` can go on any free static host (see `apps/web/README.md`).

| Step | What | Done when |
|---|---|---|
| **4.1** | **Code Studio**: the repo agent inside the new shell, its tasks listed per project, and its results (PRs, diffs) as assets. | A task's PR shows in the project |
| **4.2** | **Research Studio**: long reports with sources, ARO Verified confidence, KB-only mode and export (PDF/DOCX via `export-artifact`). | A report with a confidence badge is exported |
| **4.3** | **Video Studio editor**: embed **LYRICS Studio** (web build; on mobile through a web view, or Capacitor-style). It opens a project's audio, image and video assets and saves the exported MP4 back as an asset. All editing happens on the device, so there is no server cost. | A clip plus a song plus lyrics is exported and saved as an asset |
| **4.4** | **Web parity**: the same shell, Library, Projects, History and job cards in `apps/web`. | The same account shows the same data on web and phone |

### Living projects and the Release Kit (free; added after Phase 4)

The differentiator chosen after Phase 4 (see the strategy discussion): results that build on each other and update together, delivered as finished kits.
- **Sources:** a job reads what it builds on: the results of the jobs it depends on, plus `input.from_assets` (migration `20261203000000_aro_living_projects`).
- **Lineage:** results link to the exact versions they were made from.
- **Freshness:** each item knows what was made from it (`used_by`) and whether that was made from an older version.
- **Refresh:** `refresh_derived` re-makes everything downstream, in order, as new versions of the same items.
- **Release Kit** (Music Studio, now Preview; also proposed in chat for "make a song"): one idea becomes the lyrics, then release copy (captions for TikTok, Reels, WhatsApp and X; hashtags; bio; pitch) and a lyric-video and clip plan written from those lyrics, all in a new project. Music production and cover art are listed as coming soon.
- **App and web:** edit text items as new versions; "Made into" with an **Update** button; **Make lyric video** puts the cleaned lyrics on the clipboard and opens the Video Studio.
- **Next for this line:** push notifications when jobs finish (needs a Firebase service account in Supabase secrets); music production (Phase 5); cover art (Image engine).

### Phase 5 — Paid engines (each needs your approval and a top-up; scale-to-zero only)

The order follows what is already closest to working. Each engine is one adapter, one `engines` row and one
Studio screen. Its price is shown before every run.

| Step | Engine | Reuses | Expected cost per use (estimate, measured before launch) |
|---|---|---|---|
| **5.1** | **3D from image**: TripoSG worker | `aro-3d-studio` worker image (already ran once on RunPod) | About 3 min on an RTX 4090 when warm. First run after idle adds a cold start of about 5 min |
| **5.2** | **Image**: FLUX.2 [klein] 4B (Apache-2.0), built as ARO Image 1.0 | New small RunPod worker (`infra/image_worker`) | A few seconds of GPU per image |
| **5.3** | **Voice**: Kokoro-82M TTS, Whisper STT | New small worker (Kokoro can run on CPU) | Fractions of a cent per minute of audio |
| **5.4** | **Music**: Mureka / WaveSpeed API, or ACE-Step on our GPU | `Mic` adapters | The provider's per-song price, or about 1 min of GPU for ACE-Step |
| **5.5** | **Video generation**: Wan2.1 1.3B (later 14B) | `Wan2.1` fork | Minutes of a 24–80 GB GPU per few-second clip: the most expensive engine, last on purpose |
| **5.6** | **Train ARO Code and Translate adapters, publish the ARO 1.5 retrain** (task #20) | Existing training pipeline | About $3–7 one-off |

### Phase 6 — Cross-studio pipelines, billing and scale

| Step | What |
|---|---|
| **6.1** | Multi-step plans (job graphs), for example lyrics → song → visuals → edit, from one chat request, with one approval for the whole plan |
| **6.2** | Payments: buy credits and subscriptions (provider chosen then), webhooks into the existing ledger |
| **6.3** | Team projects (members, roles), sharing links to assets |
| **6.4** | Rust services where measurements justify them (see section 7), and observability (job failure rates, cost per job, latency) |

---

## 11. Infrastructure and cost

**Fixed monthly cost for Phases 0–4: $0** beyond what runs today. The one small existing charge is the RunPod
network volume (about $0.19/day for 80 GB). Free-tier limits to watch:

| Service | Free tier (check current terms) | Used for | Watch |
|---|---|---|---|
| Supabase | 500 MB database, 1 GB storage, 500k function calls/month, Realtime connections and messages capped. Projects pause after a week of no activity | Functions, Postgres, Realtime, Storage | Storage fills first once media arrives → move media to R2 |
| Firebase (Spark) | Firestore 1 GiB, 50k reads / 20k writes a day | Auth, chat | Reads grow with History; paginate |
| RunPod serverless | Pay per second, $0 when idle (min workers = 0) | ARO 1.5, sandbox, later engines | **Never raise min workers above 0 without your approval** |
| Cloudflare R2 (later) | 10 GB storage, no egress fees | Generated media | — |

**Per-use costs** (Phase 5) are paid only when a user runs that engine. They are priced in credits from
`engines.cost_model`, so every job's price covers its GPU or API cost. The budget breaker that already guards chat
also guards jobs: a daily dollar ceiling, after which paid engines pause.

---

## 12. Risks and dependencies

| Risk | Effect | Mitigation |
|---|---|---|
| Firestore rules and indexes not deployed | Queries fail (the history bug) | Step 0.1 removes the index dependency; Step 0.2 adds deployment |
| Free-tier limits (storage, Firestore reads, Supabase pause) | Outages once usage grows | Pagination, R2 for media, keep-alive through the existing ping; upgrade only when revenue covers it |
| GPU cold starts (3D about 5 min, video longer) | Slow first result | Background jobs with honest "starting the engine" stages; batching; FlashBoot later (the plan limits endpoints to 3 today) |
| Model licences (TripoSG excludes EU/UK/KR; FLUX schnell gated; ACE-Step check) | Legal exposure | `engines.regions_blocked`, a licence audit before each engine goes live (the Data Engine licence gate already exists) |
| Music and voice: consent and copyright | Misuse of someone's voice | DeenVoice's consent records and voice-ownership checks, ported with the adapters |
| ARO 1.5 is a 4B model | Weak plans for complex requests | Plans are schema-checked with fallbacks; an optional stronger planner model costs per call (approval needed); the retrain (5.6) improves it |
| Two databases (Firestore + Postgres) | Data split across stores | One clear rule: chat in Firestore, everything else in Postgres, linked by `projectId` |
| Video generation cost | The biggest spend | Last in order, quoted per run, a daily ceiling, and the free on-device editor covers most edits |
| Single developer budget | Paid steps stall | Phases 0–4 deliver the new product at $0; Phase 5 steps are independent and can be funded one at a time |

**What I need from you, and when:**

- **Step 0.2:** either deploy rules and indexes from the Firebase console, or add the `FIREBASE_SERVICE_ACCOUNT`
  secret in GitHub.
- **Before Phase 5:** a RunPod top-up and your go-ahead per engine. For the music API, an API key, entered in
  Supabase secrets only.
- **Still pending:** set `SANDBOX_URL` (and optionally `EMBEDDINGS_BASE_URL`) in Supabase secrets.
