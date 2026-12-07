# ARO Animation 1.0: 3D animated videos with Blender and EEVEE

A user describes a 3D animation ("a 3D animation of a lighthouse on a rocky coast at dusk, 10 seconds") and ARO makes
it: it designs the scene in Blender, checks it, renders every frame with EEVEE and saves the MP4 to the Library.
There is no sound, and it never makes people or characters (ARO's 3D rule).

## Where users ask

- **Chat:** with Cloud Blender on, a request such as "make a 3D animation of…", "Blender animation of…" or
  "3D flythrough of…" becomes a `video.blender` job that starts right away (`_shared/orchestrator.ts`, `ANIMATION_3D`).
  Other video requests still go to ARO Video (motion design). The plan notes say there is no sound and no physics, and
  that people are left out when the request mentions any.
- **ARO Code Workspace:** the `cloud_blender_animation` tool (`aro-studio/cloud_blender.ts`). ARO writes the script,
  calls the tool without `render` to see a 2x2 sheet of four frames (start, a third, two thirds, end; models that read
  images see it too), fixes the scene, then calls it with `render: true`. That starts the same background job with
  the checked script. The Workspace shows a "Rendering in the background (about N min)" card.

## How a video is made (`aro-jobs/animation_engine.ts`)

| Step | What happens |
|---|---|
| write | ARO writes one bpy script from the request (`ANIMATION_SYSTEM` in `_shared/animation.ts`). The script gets `ARO_FRAMES` and `ARO_FPS`. |
| preview | The sandbox builds the scene and renders four 480 px frames. A script error goes back to ARO with the error (at most 3 fixes). A scene where nothing moves goes back once. A script given by the Workspace is never rewritten: if it fails, the job fails with the error. |
| render | Frames are rendered in chunks, two sandbox jobs at a time. Each chunk renders until its time runs short, encodes what it did (H.264, CRF 20, yuv420p) and uploads an MP4 segment. Frames it did not reach are queued again. A lost chunk is tried twice more. |
| join | The segments are joined without re-encoding (ffmpeg concat), with a poster. The video is saved as a `video` asset, and the script as `<user>/videos/<job>.py`. The segments and preview are deleted. |

Settings: 2 to 20 seconds, 24 or 30 fps, 16:9 / 9:16 / 1:1 at 1080p (1920x1080, 1080x1920, 1080x1080), quality
standard (8 samples) or high (16). They come from the request ("12 seconds", "vertical", "30 fps", "high quality")
or from the defaults (8 s, 24 fps, 16:9, standard).

## The renderer (`infra/sandbox/handler.py`, mode `blender` with `animation`; mode `join_video`)

- EEVEE needs OpenGL, and the sandbox has no GPU. It renders with Mesa's software renderer (llvmpipe, all CPU cores)
  on a virtual display: Blender runs under `xvfb-run`. The image installs `xvfb xauth libgl1-mesa-dri libegl-mesa0
  libglx-mesa0`. Without EGL, Blender 4.2 won't start EEVEE at all; without Xvfb it prints EGL errors.
- Each chunk is one Blender process: the scene script runs again, with `random.seed(0)`, so every chunk builds the
  same scene. That is why physics and particle simulations are not allowed: their caches can't be shared between
  chunks.
- If the script makes no camera, ARO adds a slow quarter-turn orbit. If it makes no light or world, ARO adds a sun and
  a grey world. ARO never overrides the script's own world.
- The image selftest renders a spinning cube with no camera: the preview sheet, two segments, and the join to a
  0.5-second MP4 with a poster.

## Measurements (December 2026, 4 vCPU Xeon 2.1 GHz like the sandbox's cpu3c/cpu3g workers, Blender 4.2.23)

Test scene: rocks, a lighthouse, a waving sea, a sky texture, a sun and a camera move, rendered in one Blender process.

| Render | Seconds per frame |
|---|---|
| EEVEE 1920x1080, 8 samples | 6.0 |
| EEVEE 1920x1080, 16 samples | 10.2 |
| EEVEE 1280x720, 16 samples | 8.1 |
| Cycles 1920x1080, 32 samples + denoise | 35 |
| Cycles 640x360, 32 samples + denoise | 4.0 |

8 and 16 samples looked the same at 1080p, so standard is 8. Resolution matters less than samples on llvmpipe. A
10-second 30 fps video (300 frames) takes about 30 worker-minutes, about 15 to 20 minutes of waiting with two workers.
That is about $0.07 to $0.10 of serverless CPU ($0.036 to $0.05 per vCPU-hour). Peak memory of a
1080p EEVEE render was 1.7 GB, well under the workers' 8 to 16 GB.

## Limits and risks

- Scene complexity: heavy scenes (many lights with soft shadows, volumetrics, millions of faces) can take 20 s or
  more a frame. Chunks adapt (each stops in time), but the wait grows. The script rules ask for under about 300,000
  faces and no volumetrics.
- Script quality depends on the writing model. With ARO 1.5 (4B) alone, expect simple scenes and more fix rounds.
  With an `ARO_FALLBACK_*` model, or a strong model in the Workspace, scenes are richer. The preview step catches
  scripts that don't run or don't move.
- No physics, particles, sound, people or characters. The longest video is 20 seconds (raise
  `MAX_ANIMATION_SECONDS` together with the job deadline).
- The sandbox endpoint runs at most two workers, shared with code runs and other renders: renders queue when it is busy.

## Turning it on

1. Point the sandbox endpoint (aro-sandbox-cpu) at the sandbox image built from this commit (it has Xvfb + Mesa) and
   its handler.
2. Set `ARO_CLOUD_BLENDER=on` in Supabase secrets. This also turns on Cloud Blender models.
3. `update public.aro_engines set status = 'live' where id = 'video.blender';`

Until then the engine is off: chat answers 3D animation requests as before, and the Workspace tool is not offered.
