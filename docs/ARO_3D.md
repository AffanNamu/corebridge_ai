# ARO 3D 1.0: a 3D model from one photo

Status: **preview**. The engine, app, web and chat parts are built and tested; the engine row is `preview` in `aro_engines`.

ARO 3D 1.0 turns one photo into a game-ready 3D model: a GLB with detail levels (LODs) and a collision mesh. ARO checks the
photo first, removes people and busy backgrounds from it, checks the finished model against the photo, and saves it to the
user's Library.

It is **built on open models**: ARO's game-ready pipeline (repository `AffanNamu/ARO-3D-STUDIO`) runs TripoSG by VAST-AI on a
RunPod Serverless GPU. It is not a model trained from scratch.

```
photo (app, web or chat)
   │  stored privately at <user>/<id>/<file> (Studio) or <user>/3d/photos/<id>.<ext> (chat)
   ▼
aro-jobs: 3d.from_image  (aro-jobs/model3d_engine.ts)
   submit  read the photo; check its type (PNG/JPEG/WebP by its first bytes), size (≤ 6 MB) and SHA-256
   check   a vision model looks at the photo: refuse people, scenes, several objects, cut-off, blurry or dark photos;
           otherwise use it as it is, or clean it                                          (model3d_photo.ts)
   clean   an image-editing model removes the people and the busy background; the copy is kept at
           <user>/3d/<job>/photo_clean.png, then the vision model checks it is the same, whole object with nobody left
   send    POST /run to the aro-worker endpoint (inline mode); the run id is saved before anything else
   poll    IN_QUEUE: "Waiting for a GPU" (cold start about 5 min) · IN_PROGRESS: "Building the 3D model" (about 3 min)
   save    fetch the result again; check every file; the vision model compares the render with the photo
           (score 0–10): a poor model is made once more with a new seed; a separate ground disc is removed
           (model3d_glb.ts); then store model.glb, thumbnail.png and report.json under <user>/3d/<job>/
   ▼
asset  kind model3d, mime model/gltf-binary, sha256,
       meta { engine, extents_m, checks, needs_human, thumbnail_path, photo_check, review, runs, prep_cost_usd, … }
   ▼
Library (thumbnail) · 3D viewer (<model-viewer>) · Download GLB
```

## Photo preparation (why it exists)

The 3D engine turns everything it sees as "the object" into the model. A real photo, such as a keke napep on a busy Kano street
with the driver and a passenger inside, would give a model with people fused into it and pieces of the street around it. ARO 3D
never models people, so ARO prepares every photo first (`aro-jobs/model3d_photo.ts`), using RunPod's hosted models, paid per call
with the same RunPod key:

| Step | Model | What it decides | Cost | Time |
|---|---|---|---|---|
| Check the photo | Kimi K2.6 (vision, thinking off) | person or character → refused; no clear object, several objects, cut off, blurry, too dark → refused with what to do instead; people on or around it, a busy background or something in front → clean; otherwise use as taken | ≈ $0.003 | ≈ 6 s |
| Clean it | Qwen Image Edit 2511 | removes every person and replaces the background with plain charcoal (light objects) or white (dark ones), changing nothing else | $0.02 | ≈ 20 s |
| Check the clean copy | Kimi K2.6 | same object, shape and colours kept, complete, nobody left. If not: people in the photo → refused (never sent to the engine); only a busy background → the original photo is used | ≈ $0.004 | ≈ 8 s |
| Review the model | Kimi K2.6 | compares the model's render with the photo: score 0–10. Poor (wrong object, people in it, under 4, or missing major parts under 6) → made once more with a new seed; poor twice → not saved, not charged | ≈ $0.004 | ≈ 8 s |

* Each refusal fails the job before any GPU time, so the credits come back at once.
* "Object" (other) as the category becomes what the check is sure the photo shows; a category the user chose is kept.
* The user's own photo stays the asset's source (`photo_path`); the clean copy is `photo_check.clean_photo_path`.
* If the vision model cannot be reached, the job is retried later (no GPU time used, nothing charged).
* Images go to the vision model inline (data URLs); a signed link makes RunPod's proxy answer 502. The editing model takes a
  15-minute signed link.
* The clean-up asks for the object to float with no ground, floor or shadow. The editing model does not always follow this
  (a faint shadow stayed in the second live run), and TripoSG can add a ground disc anyway, so the disc remover below is
  what handles it.
* Live end-to-end runs on the keke photo (6 December 2026): check → clean → check of the clean copy → GPU → review →
  saved, in about 5½ minutes on a warm GPU. Review score 6/10 ("good"). Its notes (simplified roof, softened headlights and
  decals) are the limits of a single photo, and the ground disc is now removed.
* Live check on the keke photo (6 December 2026): found the keke and the people, removed all of them and the street,
  kept the yellow body and its markings, and the clean copy passed its check.

## The ground disc

TripoSG often adds a flat disc under the object, even when the photo has no floor or shadow (seen in both live keke runs). When
the disc is a separate piece, it floats under the wheels. `removeGroundPieces` (`aro-jobs/model3d_glb.ts`) finds pieces that
are thin (≤ 8% of the height), at the very bottom, wide (≥ 20% of the footprint) and not the main piece, and removes their
triangles from every detail level. Only the index lists change. The vertex data, textures, node layout and collision hull stay
as the worker made them, and `meta.ground_removed_triangles` records the count. When the full-detail mesh has no separate disc
(for example, one joined to the wheels), nothing is changed, so the detail levels always match.

Still open, in the worker (`AffanNamu/ARO-3D-STUDIO`, not changed from here): a disc joined to the wheels needs a plane cut
there, the collision hull is built with the disc included, and the Library thumbnail is the worker's render, which still
shows a disc that ARO removed afterwards.

## What the viewer shows

The GLB is game-ready: four detail levels (`Raw_Mesh_LOD0`–`LOD3`, marked `extras.aro_lod`) and an untextured collision hull
(`Collision` / `COL_Hull`, marked `extras.aro_collision_group` / `aro_collider`), all in one scene. A plain glTF viewer draws
every one of them, so the white hull covers the model. The app and the website therefore fetch the file, keep only the
full-detail mesh in the scene list (nothing else in the file changes) and show that from memory: `viewableGlbJs` in
`model3d_viewer_screen.dart`, `viewableGlb` in `apps/web/src/lib/model3d.ts`. **Download GLB** always gives the full file.

**Other formats:** the viewer also offers **Get it as FBX** (Unity, Unreal and games), **OBJ** and **STL** (3D
printing). The file is made in a few seconds by Blender in ARO's sandbox and saved next to the GLB; the FBX keeps the
four detail levels and leaves out the collision hull, OBJ and STL get only the full-detail mesh. See "Game and print
formats" in `docs/ARO_CODE_WORKSPACE.md`.

## The checks before a model is saved

From the worker's handoff (`docs/integration/corebridge.md` §3.4 in the 3D repository):

1. Every inline file's length and SHA-256 match the worker's file list. Any mismatch fails the job.
2. `engine.test_double` must be `false`: a labelled procedural stand-in used by tests is never saved as AI output.
3. The GLB starts with `glTF`.

## The money rules

* **A `/run` that may have reached RunPod is never sent again.** A second send pays twice.
  * Timeouts, dropped connections and 5xx answers fail the job and return the credits.
  * A job that restarts at the `send` step under a new attempt (its worker died mid-send) also fails instead of sending.
  * Only a 429 (refused, so nothing was queued) is asked again, up to 3 times.
* A worker error marked `retryable`, or a model the review finds poor, starts **one** new run (at most 2 runs per job). Any
  other error ends the job. Each new run enters `send` with the current attempt recorded, so the money rule above still holds.
* Every failure returns the reserved credits (`aro_job_end`). Credits are charged only when the model is saved.
* The job's deadline is 45 minutes. A cold start fits comfortably; anything longer expires and the credits come back.

## Price and profit

The user asked for the calculation before any paid feature launches. Every number below is from the database, the RunPod
endpoint or the worker's own measurements.

**Cost per model (GPU):**

| Case | Billed time | Cost at US$1.34/h (RTX 4090, the endpoint's top pool) |
|---|---|---|
| Warm worker | about 170 s of work + 5 s idle timeout | **≈ $0.065** |
| Cold start (first job after idle) | + about 300 s while the 20 GB image loads (counted as billed, to be safe) | **≈ $0.18** |
| Worst case with failures | cold start + 15% of jobs failing (failed jobs return credits, so their GPU time is unpaid) | **≈ $0.20** |

**Photo preparation per model:** check $0.003 + clean $0.02 + check of the clean copy $0.004 + review $0.004 ≈ **$0.031** (a
photo that needs no cleaning: ≈ $0.007). A second run after a poor review adds one more GPU run and review.

| Case | GPU | Photo preparation | Total |
|---|---|---|---|
| Warm, cleaned photo | $0.065 | $0.031 | **≈ $0.10** |
| Cold start, cleaned photo | $0.18 | $0.031 | **≈ $0.21** |
| Cold start, poor first model, made again warm | $0.18 + $0.065 | $0.035 | **≈ $0.28** |
| Worst case: cold start, made twice, still poor (not charged) | $0.245 | $0.035 | **≈ $0.28 lost** |

The endpoint also allows 24 GB Ampere GPUs, which cost less, so these are upper bounds. Supabase storage for a model (about 5 MB)
is a fraction of a cent.

**Income per model:** 80 credits.

| Credit pack (from `aro_credit_packs`) | Price per credit | After payment fees (assumed 1.5% + ₦100) | 80 credits bring in |
|---|---|---|---|
| 100 credits for ₦1,000 | ₦10.00 | ₦9.85 | **₦788** |
| 500 credits for ₦4,000 | ₦8.00 | ₦7.68 | **₦614** |

Plans include no free credits, so every credit is paid for.

**Margin**, at a cautious ₦1,700 per US$:

| | Cost | Income (worst pack) | Profit | Margin |
|---|---|---|---|---|
| Worst case for a saved model (cold start, made twice, 15% failures) | ₦550 | ₦614 | ₦64 | **10%** |
| Cold start, cleaned photo, 15% failures | ₦410 | ₦614 | ₦204 | **33%** |
| Warm worker, cleaned photo | ₦170 | ₦614 | ₦444 | **72%** |

**Verdict: profitable in every case where a model is saved.** At 80 credits a model costs a user ₦640–800 (about US$0.40–0.50),
below what the hosted 3D services charge per model. The thin case is a cold start that also needs a second run; most jobs run
warm once traffic is steady. A model that is poor twice is not charged (≈ ₦480 lost). Even if every job were a cold start and
1 in 8 ended poor twice, the average would still make about 22%; it only loses money overall past about 3 jobs in 10. Below
about **72 credits** the worst saved case would lose money, so never price it under 75.

Things that would change this:
* the naira weakening past about ₦3,000 per US$ (then raise the price);
* RunPod's GPU price rising;
* the failure rate passing about 40%;
* more than about 1 job in 8 ending "poor twice" (check `meta.review` scores; tune the review thresholds or the photo advice).

`aro_engines.credits_per_job` changes the price at once, with no deploy.

## Licence duties (Tencent community licences inside TripoSG)

Full text and the terms users must accept: [`docs/legal/ARO_3D_TERMS.md`](legal/ARO_3D_TERMS.md).

| Duty | How ARO meets it |
|---|---|
| Not offered in the EU, UK or South Korea | `_shared/territory.ts`. It reads a CDN country header, else the country the app or browser reports. Refused with HTTP 451 on `job_submit` and `plan_approve`; in chat, ARO says why and stores nothing. |
| Provider's legal name; "Tencent is not affiliated" | Shown in the 3D Studio (app and web) as **Nassara CoreTech Ventures**, confirmed by the owner (`aro3dProvider` / `ARO3D_PROVIDER`). |
| Use restrictions and Tencent's Acceptable Use Policy in the terms | `docs/legal/ARO_3D_TERMS.md`, **published** (2026-12-06): every user accepts it before their first 3D model, in the app and on the web (a 3D job or plan answers 428 `terms_required` until then), and it is readable by anyone at `/legal/aro-3d` with the Tencent licence. A new version date asks everyone again. See "Terms" below. |
| Outputs never improve other AI models | Assets carry `training_allowed: false`; the training export never reads Library files and skips plan cards (`training/aro_training/export.py`, tested). |
| Machine-generated label | "Made with ARO 3D" in the viewer, the Library sheet and the asset meta. |
| Above 1 million monthly active users | A licence from Tencent first (hunyuan3d@tencent.com). |

The territory check depends on where the request seems to come from. Supabase Edge Functions get no country header today, so the
app's device region (`deviceCountry()`) and the browser language region (`browserCountry()`) are what is checked. A CDN with a
country header in front of the functions would make this stronger.

## When RunPod cannot run a job

RunPod keeps accepting jobs when the account has no money left (or no GPU is free); they wait in its queue and nothing
starts. Without a check a user would wait the full 45-minute deadline. `_shared/gpu_status.ts` handles it:

* **Before a job** (`job_submit`, approving a plan): if ARO 3D is paused, or the RunPod balance is under
  `ARO_3D_MIN_BALANCE_USD` (default **$0.30**, read from `GET api.runpod.io/v2/billing/balance` at most every 2 minutes), the
  request is refused at once with HTTP 503 `service_paused`: "ARO 3D can't get a GPU right now… Nothing was charged. Try
  again in about N minutes." If the key cannot read the balance (no `billing:read` scope), only the queue check below applies.
* **While queued**: after 2.5 minutes in `IN_QUEUE` the engine reads the endpoint's `/health`. When no worker has been
  starting or running for another 2.5 minutes, it cancels the RunPod job, fails the job ("ARO 3D couldn't get a GPU to start…
  Your credits were returned") and pauses ARO 3D. A cold start shows a worker `initializing`, so it is waited for.
* **A pause** lasts 15 minutes (`aro_service_status`), then the balance is checked again on the next request. The owner is
  alerted at most once an hour: the function log always, and `ARO_ALERT_WEBHOOK_URL` (Slack or Discord) when that secret is
  set. The admin dashboard (Usage tab) shows a paused service with **Resume now** (`aro-admin` `services`,
  `resumeService`), and a **RunPod balance** card (`aro-admin` `gpuBalance`): the balance ARO 3D sees and its floor, or
  "can't read it" when the key lacks `billing:read`, and whether owner alerts are set up.
* Tests: `supabase/functions/tests/gpu_status_test.ts`.

## Terms

* Source: `docs/legal/ARO_3D_TERMS.md`, between the `published` markers. After a change, set a new `Version:` date and run
  `deno run -A scripts/build_legal_texts.ts`; it writes `supabase/functions/_shared/legal_texts.ts` (a test fails when the two
  differ). Then deploy `aro-jobs`. Everyone is asked to accept the new version before their next 3D model.
* Server: `aro-jobs` actions `terms_get` (no sign-in needed) and `terms_accept`; `_shared/terms.ts` (`ENGINE_TERMS` says which
  engines need which document); table `aro_terms_acceptances` (migration `20261211000000_aro_terms.sql`).
* App: `widgets/terms_sheet.dart` (`runWithTerms` around the 3D Studio's submit and the plan card's Approve; links in the 3D
  Studio and Settings). Web: `components/TermsDialog.tsx` (`useTermsGate`), `lib/terms.ts`, page `/legal/aro-3d`.
* Tests: `supabase/functions/tests/terms_test.ts` (4), `apps/mobile/test/terms_sheet_test.dart` (3).

## Where things are

| Part | Files |
|---|---|
| Engine | `supabase/functions/aro-jobs/model3d_engine.ts`, registered in `engines.ts` (`LIVE_ENGINES`) |
| Photo preparation | `supabase/functions/aro-jobs/model3d_photo.ts`: prompts, the vision and editing calls, and the decisions (pure functions, tested) |
| GLB edits | `supabase/functions/aro-jobs/model3d_glb.ts`: removes a separate ground disc from every detail level |
| Territory | `supabase/functions/_shared/territory.ts`; checks in `aro-jobs/handler.ts` and `ai-router/handler.ts` |
| Chat | `_shared/orchestrator.ts` `propose3d`. "Turn this photo into a 3D model" with a photo becomes a plan card with the price, which the user approves. It runs before model routing, which would otherwise send a photo to Vision. Without a photo, ARO asks for one. |
| Storage | `StorageApi.download` (`_shared/storage.ts`) reads the photo with the service key |
| Database | `supabase/migrations/20261210000000_aro_3d_engine.sql`: the engine row (80 credits, 2 attempts, 2,700 s), and Library thumbnails for 3D models (`aro_asset_posters`) |
| Catalogue | `models/catalog.json` → `aro-creative` → component `ARO 3D 1.0` (not a new model id, so the family's identity rules and plans are unchanged) |
| App | `three_d_studio_screen.dart`, `model3d_viewer_screen.dart` (webview + `<model-viewer>` 3.5.0), `asset_widgets.dart` (thumbnail, "Open in 3D"), routes `/3d-studio` and `/model-viewer` |
| Web | `apps/web/src/app/3d-studio/page.tsx`, `components/Model3dView.tsx`, `lib/model3d.ts`; Library thumbnails; the asset dialog shows the model |
| Tests | `supabase/functions/tests/model3d_test.ts` (11), `model3d_photo_test.ts` (12), `model3d_glb_test.ts` (4), `apps/mobile/test/three_d_studio_test.dart` (5), `training/tests/test_models.py` |

## Settings (Supabase secrets)

* `ARO_3D_ENDPOINT_ID` = `1qb5fomdnuwz58` (the `aro-worker` endpoint; not a secret, but kept with the others). `ARO_3D_URL` can
  replace it with a full base URL.
* `ARO_3D_RUNPOD_API_KEY`: optional. Without it the engine uses `SANDBOX_API_KEY`, then `ARO_MODEL_API_KEY`. For least privilege,
  make a RunPod key restricted to the `aro-worker` endpoint and set it here.

* Photo preparation (optional overrides): `ARO_3D_PUBLIC_BASE` (default `https://api.runpod.ai/v2`), `ARO_3D_VISION_MODEL`
  (default `kimi-k2.6`), `ARO_3D_EDIT_ENDPOINT` (default `qwen-image-edit-2511`). It uses the engine's RunPod key.

Without `ARO_3D_ENDPOINT_ID` the engine fails at once with "ARO 3D isn't set up on this server yet" and returns the credits.

## Known limits (ARO 3D 1.0)

* Proportions are right only when the user gives the real size; the Studio asks for it, and chat reads "6.9 m long".
* The texture comes from one photo (about a tenth of the surface is seen), so hidden sides are filled in.
* Wheels are fused to the body, so automatic rigging refuses these models. Driving films need separate wheels; a turntable works
  for any model.
* Polling runs inside a Supabase Edge Function. Once in the live test, the function was stopped for using too much compute
  (`WORKER_RESOURCE_LIMIT`) while it waited. The job runner recovers: the lease runs out, and the next attempt carries on
  polling the same GPU run, which is never sent twice.
* Cancelling a job in ARO does not stop the GPU run already started (it finishes and is not saved). A cancel call to RunPod's
  `/cancel` is a later improvement.
* No characters or people (the category is refused, and the photo check refuses photos of people).
* The clean-up redraws the background, so reflections and shadows from the old street disappear; very fine details (thin
  wires, mesh grilles) can soften. The check of the clean copy refuses a changed object.
