# ARO 3D 1.0: a 3D model from one photo

Status: **preview**. The engine, app, web and chat parts are built and tested; the engine row is `preview` in `aro_engines`.

ARO 3D 1.0 turns one photo into a game-ready 3D model: a GLB with detail levels (LODs) and a collision mesh. ARO checks the model
and saves it to the user's Library.

It is **built on open models**: ARO's game-ready pipeline (repository `AffanNamu/ARO-3D-STUDIO`) runs TripoSG by VAST-AI on a
RunPod Serverless GPU. It is not a model trained from scratch.

```
photo (app, web or chat)
   │  stored privately at <user>/<id>/<file> (Studio) or <user>/3d/photos/<id>.<ext> (chat)
   ▼
aro-jobs: 3d.from_image  (aro-jobs/model3d_engine.ts)
   submit  read the photo; check its type (PNG/JPEG/WebP by its first bytes), size (≤ 6 MB) and SHA-256
   send    POST /run to the aro-worker endpoint (inline mode); the run id is saved before anything else
   poll    IN_QUEUE: "Waiting for a GPU" (cold start about 5 min) · IN_PROGRESS: "Building the 3D model" (about 3 min)
   save    fetch the result again; check every file; store model.glb, thumbnail.png and report.json under <user>/3d/<job>/
   ▼
asset  kind model3d, mime model/gltf-binary, sha256, meta { engine, extents_m, checks, needs_human, thumbnail_path, … }
   ▼
Library (thumbnail) · 3D viewer (<model-viewer>) · Download GLB
```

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
* A worker error marked `retryable` starts **one** new run (at most 2 runs per job). Any other error ends the job.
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
| Worst case (cold start + failures) | ₦340 | ₦614 | ₦274 | **45%** |
| Warm worker | ₦111 | ₦614 | ₦503 | **82%** |

**Verdict: profitable in every case.** At 80 credits a model costs a user ₦640–800 (about US$0.40–0.50). That is below what the
hosted 3D services charge per model. Below about **45 credits** the worst case would lose money, so never price it under 50.

Things that would change this:
* the naira weakening past about ₦3,000 per US$ (then raise the price);
* RunPod's GPU price rising;
* the failure rate passing about 40%.

`aro_engines.credits_per_job` changes the price at once, with no deploy.

## Licence duties (Tencent community licences inside TripoSG)

Full text and the terms users must accept: [`docs/legal/ARO_3D_TERMS.md`](legal/ARO_3D_TERMS.md).

| Duty | How ARO meets it |
|---|---|
| Not offered in the EU, UK or South Korea | `_shared/territory.ts`. It reads a CDN country header, else the country the app or browser reports. Refused with HTTP 451 on `job_submit` and `plan_approve`; in chat, ARO says why and stores nothing. |
| Provider's legal name; "Tencent is not affiliated" | Shown in the 3D Studio (app and web) as **Nassara CoreTech Ventures**, confirmed by the owner (`aro3dProvider` / `ARO3D_PROVIDER`). |
| Use restrictions and Tencent's Acceptable Use Policy in the terms | `docs/legal/ARO_3D_TERMS.md`. It **must be published** where users accept the terms before ARO 3D leaves preview. |
| Outputs never improve other AI models | Assets carry `training_allowed: false`; the training export never reads Library files and skips plan cards (`training/aro_training/export.py`, tested). |
| Machine-generated label | "Made with ARO 3D" in the viewer, the Library sheet and the asset meta. |
| Above 1 million monthly active users | A licence from Tencent first (hunyuan3d@tencent.com). |

The territory check depends on where the request seems to come from. Supabase Edge Functions get no country header today, so the
app's device region (`deviceCountry()`) and the browser language region (`browserCountry()`) are what is checked. A CDN with a
country header in front of the functions would make this stronger.

## Where things are

| Part | Files |
|---|---|
| Engine | `supabase/functions/aro-jobs/model3d_engine.ts`, registered in `engines.ts` (`LIVE_ENGINES`) |
| Territory | `supabase/functions/_shared/territory.ts`; checks in `aro-jobs/handler.ts` and `ai-router/handler.ts` |
| Chat | `_shared/orchestrator.ts` `propose3d`. "Turn this photo into a 3D model" with a photo becomes a plan card with the price, which the user approves. It runs before model routing, which would otherwise send a photo to Vision. Without a photo, ARO asks for one. |
| Storage | `StorageApi.download` (`_shared/storage.ts`) reads the photo with the service key |
| Database | `supabase/migrations/20261210000000_aro_3d_engine.sql`: the engine row (80 credits, 2 attempts, 2,700 s), and Library thumbnails for 3D models (`aro_asset_posters`) |
| Catalogue | `models/catalog.json` → `aro-creative` → component `ARO 3D 1.0` (not a new model id, so the family's identity rules and plans are unchanged) |
| App | `three_d_studio_screen.dart`, `model3d_viewer_screen.dart` (webview + `<model-viewer>` 3.5.0), `asset_widgets.dart` (thumbnail, "Open in 3D"), routes `/3d-studio` and `/model-viewer` |
| Web | `apps/web/src/app/3d-studio/page.tsx`, `components/Model3dView.tsx`, `lib/model3d.ts`; Library thumbnails; the asset dialog shows the model |
| Tests | `supabase/functions/tests/model3d_test.ts` (11), `apps/mobile/test/three_d_studio_test.dart` (5), `training/tests/test_models.py` |

## Settings (Supabase secrets)

* `ARO_3D_ENDPOINT_ID` = `1qb5fomdnuwz58` (the `aro-worker` endpoint; not a secret, but kept with the others). `ARO_3D_URL` can
  replace it with a full base URL.
* `ARO_3D_RUNPOD_API_KEY`: optional. Without it the engine uses `SANDBOX_API_KEY`, then `ARO_MODEL_API_KEY`. For least privilege,
  make a RunPod key restricted to the `aro-worker` endpoint and set it here.

Without `ARO_3D_ENDPOINT_ID` the engine fails at once with "ARO 3D isn't set up on this server yet" and returns the credits.

## Known limits (ARO 3D 1.0)

* Proportions are right only when the user gives the real size; the Studio asks for it, and chat reads "6.9 m long".
* The texture comes from one photo (about a tenth of the surface is seen), so hidden sides are filled in.
* Wheels are fused to the body, so automatic rigging refuses these models. Driving films need separate wheels; a turntable works
  for any model.
* Cancelling a job in ARO does not stop the GPU run already started (it finishes and is not saved). A cancel call to RunPod's
  `/cancel` is a later improvement.
* No characters or people yet (the category is refused).
