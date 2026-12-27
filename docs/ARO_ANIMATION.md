# ARO Animation 1.0: 3D animated videos with Blender and EEVEE

A user describes a 3D animation ("a 3D animation of a lighthouse on a rocky coast at dusk, 10 seconds") and ARO makes
it: it designs the scene in Blender, checks it, renders every frame with EEVEE and saves the MP4 to the Library.
Each video is **realistic** (real photographed lighting and materials) or **cartoon** (cel shading and ink outlines),
from the request's wording. There is no music or sound effects; with ARO Voice on, a request for narration gets a
watermarked voice-over (docs/ARO_VOICE.md). It never makes people or characters (ARO's 3D rule).

## Where users ask

- **Chat:** with Cloud Blender on, a request such as "make a 3D animation of…", "Blender animation of…" or
  "3D flythrough of…" becomes a `video.blender` job that starts right away (`_shared/orchestrator.ts`, `ANIMATION_3D`).
  So does a video with a look and no people: "a realistic video of a sports car on a coast road", "a cartoon animation
  of a rocket" (`LOOK_VIDEO`). Other video requests, and realistic videos of people, still go to ARO Video (motion
  design). The plan notes say which look it gets, whether it has a voice-over (no music or sound effects yet), what physics it can do, and that people are left out
  when the request mentions any.
- **ARO Code Workspace:** the `cloud_blender_animation` tool (`aro-studio/cloud_blender.ts`). ARO writes the script,
  calls the tool without `render` to see a 2x2 sheet of four frames (start, a third, two thirds, end; models that read
  images see it too), fixes the scene, then calls it with `render: true`. That starts the same background job with
  the checked script. The Workspace shows a "Rendering in the background (about N min)" card.

## How a video is made (`aro-jobs/animation_engine.ts`)

| Step | What happens |
|---|---|
| write | ARO writes one bpy script from the request (`ANIMATION_SYSTEM` in `_shared/animation.ts`). The script gets `ARO_FRAMES` and `ARO_FPS`. |
| preview | The sandbox builds the scene and renders four 480 px frames. A script error goes back to ARO with the error (at most 3 fixes). A scene where nothing moves goes back once. A script given by the Workspace is never rewritten: if it fails, the job fails with the error. |
| look | ARO looks at the four frames before the long render. Black, burnt-out and empty frames are measured; ARO Vision says whether the film shows what was asked for, with the subject in the picture from start to end ([VISION_GATEWAY.md](VISION_GATEWAY.md)). What is broken goes back to ARO once. If the better script doesn't run, the first one that worked is rendered. A script given by the Workspace is not changed. When nobody can look, the film is rendered as it is. |
| render | Frames are rendered in chunks, two sandbox jobs at a time. Each chunk renders until its time runs short, encodes what it did as a near-lossless master (H.264, CRF 16, yuv420p) and uploads an MP4 segment. Frames it did not reach are queued again. A lost chunk is tried twice more. |
| join | The segments are joined without re-encoding (ffmpeg concat), then **compressed** (below), with a poster. Only the compressed file is uploaded, so it is the only one a user can ever download. The video is saved as a `video` asset (meta `compression` records the sizes and quality score), and the script as `<user>/videos/<job>.py`. The segments and preview are deleted. |

## Automatic compression (every ARO video)

Every finished video, from ARO Animation (`join_video`) and from ARO Video (`video`), is compressed in the sandbox
before it is uploaded (`_compress` in `infra/sandbox/handler.py`):

1. Re-encode with x264, `slow` preset, H.264 High profile (plays on every phone and browser), fast start for
   streaming, tuned `animation` for cartoons and motion design or `film` for realistic videos. Quality CRF 23 first.
2. Compare the new file with the original frame by frame (SSIM; 1.0 = identical). It must score at least 0.985,
   where differences are not visible when watching. If it doesn't, try again at CRF 20.
3. Keep the first encode that is both smaller and passes; otherwise keep the original. Out of time or an encoder error
   also keeps the original: compression never fails a render.

Because the chunks are near-lossless masters, quality is lost only once, in this final encode. The result
(`original_bytes`, `bytes`, `crf`, `ssim`, or why it was skipped) is stored in the video asset's meta.

Settings: 2 to 20 seconds, 24 or 30 fps, 16:9 / 9:16 / 1:1 at 1080p (1920x1080, 1080x1920, 1080x1080), quality
standard (8 samples) or high (16), look realistic or cartoon. They come from the request ("12 seconds", "vertical",
"30 fps", "high quality", "cartoon", "cel-shaded", "low poly", "for kids") or from the defaults (8 s, 24 fps, 16:9,
standard, realistic). The asset's meta records the look (`style`).

## Looks and the look kit

A small model can't hand-write the 200 lines of shader nodes a convincing glass bottle or cel-shaded rocket needs. So
every Blender script (animations and Cloud Blender models) starts with ARO's look kit already defined (`KIT_SCRIPT` in
`infra/sandbox/handler.py`), and the writer is told how to use it for the look the user asked for
(`ANIMATION_KIT` and `ANIMATION_STYLE_GUIDE` in `_shared/animation.ts`):

| Helper | What it does |
|---|---|
| `aro_look("realistic" \| "cartoon")` | Realistic: AgX filmic colour, ray-traced reflections, ambient occlusion, soft shadows, motion blur. Cartoon: Standard colour, flat, no motion blur. |
| `aro_hdri(name, strength, rotation, background)` | Real photographed lighting and reflections: `studio`, `day`, `sunset`, `night`. `background=(r, g, b)` shows a plain colour to the camera while the HDRI still lights the scene (product shots). |
| `aro_pbr(obj, name, scale, tint, roughness)` | Real materials from photos, box-projected (no UVs needed): `wood`, `marble_black`, `marble_white`, `concrete`, `rock`, `ground`, `brick`, `sand`, `metal_brushed`, `grass`, `bark`, `bark_pine`. |
| `aro_paint`, `aro_metal`, `aro_glass`, `aro_emit` | Paint, plastic and ceramics (with clear coat); polished metal (gold, copper, steel); clear glass that shows what is behind it in EEVEE; glowing parts. |
| `aro_toon(obj, color, shade)`, `aro_outline(obj, width)`, `aro_sky(...)` | Cel shading with two hard shadow bands; an ink outline (inverted hull, width in scene units); a painted gradient sky with optional stars. |
| `aro_bevel(obj, width)`, `aro_studio_lights(target, distance)` | Rounded edges that catch highlights; key, rim and fill area lights around a subject. |

### Trees, bushes and grass

| Helper | What it does |
|---|---|
| `aro_tree(kind, height, location, seed, season, wind)` | One tree, grown from numbers: `oak`, `ash`, `birch`, `pine`, `acacia`, `baobab`, `palm`, `bush`. Every `seed` is another tree. `season`: `spring`, `summer`, `autumn`, `winter` (bare), `dry`. About 25,000 to 60,000 faces, for a place near the camera. |
| `aro_trees(kinds, count, area, apart, keep_clear, season, ground)` | A wood or background trees: lighter trees that share a few meshes. `keep_clear` holds circles that stay empty (the subject, a road, the camera). `ground` lets them stand on a hill. |
| `aro_grass(area, height, color, density, keep_clear, ground)` | Real blades of grass near the camera. |

Leaves are real shapes, not see-through pictures. No two are the same green, light shines through them from behind, and
they flutter while the whole tree leans in the wind. Everything is worked out from the frame number and the seed, so
all render chunks show the same tree. With `aro_look("cartoon")` the same calls make chunky trees with ink outlines.
The method follows EZ-Tree (MIT, see `THIRD_PARTY_NOTICES.md`).

Measured here on 4 cores (1280x720, 8 samples): an empty lawn 5.8 s a frame, with one oak near the camera 8, with 20 trees 12.
A villa with a garden, 30 trees and grass at 1920x1080: 40 s a frame, against 17 s for the villa alone.

These helpers need a sandbox image built from this version. The Blender engines are off until that image is on the endpoint.

The assets are CC0 (public domain) HDRIs and 2k PBR textures from Poly Haven and ambientCG, about 130 MB, baked into
the sandbox image at `/opt/aro-assets` by `infra/sandbox/image/fetch_assets.py`, which checks every file's SHA-256.
Credits are in `/opt/aro-assets/CREDITS.txt`. Scripts can list what is installed with `ARO_HDRIS` and `ARO_MATERIALS`.
The image selftest renders one realistic and one cartoon scene with every helper, offline.

Example scenes rendered with this pipeline in December 2026 (5 s, 1080p, 24 fps): a glass perfume bottle with amber
liquid and a gold cap on black marble, studio HDRI and area lights, slow push-in with depth of field (realistic); a
toon rocket that squashes, stretches and launches from a tiny planet with puffs of smoke and a starry gradient sky
(cartoon).

## The renderer (`infra/sandbox/handler.py`, mode `blender` with `animation`; mode `join_video`)

- EEVEE needs OpenGL, and the sandbox has no GPU. It renders with Mesa's software renderer (llvmpipe, all CPU cores)
  on a virtual display: Blender runs under `xvfb-run`. The image installs `xvfb xauth libgl1-mesa-dri libegl-mesa0
  libglx-mesa0`, with Mesa from **bookworm-backports (25.x)**: Debian bookworm's own Mesa 22.3 rendered the realistic
  look about 40 times slower (96.8 s against 2.3 s a preview frame, same scene, same base image), so realistic videos
  would never finish. Without EGL, Blender 4.2 won't start EEVEE at all; without Xvfb it prints EGL errors.
- Each chunk is one Blender process: the scene script runs again, with `random.seed(0)`, so every chunk builds the
  same scene. A scene with physics is different: see "Physics" below.
- If the script makes no camera, ARO adds a slow quarter-turn orbit. If it makes no light or world, ARO adds a sun and
  a grey world. ARO never overrides the script's own world.
- The image selftest renders a spinning cube with no camera: the preview sheet, two segments, and the join to a
  0.5-second MP4 with a poster.

## Physics (cloth, falling objects, soft objects, wind)

Scripts can use real simulation through the look kit, on the same CPU workers, with Blender's own solvers:

| Helper | What it does |
|---|---|
| `aro_cloth(obj, kind, pin, cuts)` | Cloth that falls, drapes and flutters. Kinds: silk, cotton, linen, denim, leather, rubber, flag, canvas. `pin` holds one side ("top" for a curtain or banner, "left" for a flag, "corners" for a hammock). A plain plane is subdivided so it can bend. |
| `aro_collider(obj)` | Floors, tables and furniture that cloth and soft objects land on. |
| `aro_rigid(obj, kind, mass, bounce, friction, shape)` | Gravity and collisions: objects fall, bounce, tumble and knock each other over. "passive" for the floor and anything fixed. |
| `aro_soft(obj, kind)` | A soft object that keeps its volume ("squishy" rubber ball, "balloon", "jelly"). It is a closed cloth skin with air pressure. A balloon drifts in wind; a ball or jelly barely moves. |
| `aro_wind(strength, direction)` | Gusty wind, strength 1 (breeze) to 10 (storm). Cloth feels it strongly, solid objects only a little. |

**How it renders consistently in chunks.** Blender simulates a frame only right after the frame before it. Rendering
with motion blur also looks at in-between moments, which would disturb a simulation that is still running. Re-running
the same simulation in each chunk is not reliable either. Tested on this Blender:

- With a fixed wind seed (ARO sets one; Blender seeds gusts from the clock), cloth and rigid bodies came out
  bit-identical in separate runs.
- A falling soft ball differed by 3 cm after 41 frames. Tiny rounding differences grow quickly in collisions.
- Blender's classic soft-body solver differed even on one thread. That is why `aro_soft` uses pressure cloth instead.

So the preview bakes the whole simulation once (`bpy.ops.ptcache.bake_all`, from frame 1), saves the scene with the
bake inside it (`<job>-sim.blend`, compressed), and uploads it with the preview. Every chunk downloads that file and
renders from it, without running the script or simulating again.

- **Measured.** A chunk starting at frame 40 and one starting at frame 36 rendered frame 40 with a mean pixel
  difference of 0.005 (render noise). Re-simulating in each chunk gave 2.45 with visibly different crate positions.
- **Size.** The file for a 5-second scene with two cloths, five crates and a soft ball was 5.3 MB.
- **Fallback.** Files over 45 MB (Storage allows 50 MB) are not stored. Each chunk then simulates on its own, and its
  motion may not match exactly where chunks meet.
- **Cleanup.** The file is deleted with the segments once the video is saved.

**Limits.**

- **Simulation budget.** The preview first bakes 12 frames. If the whole video would take more than 150 s to
  simulate, the script goes back to the writer with advice: fewer cloth vertices, fewer rigid bodies, simpler
  collision shapes.
- **What the writer is told.** Cloth should stay under about 2,000 vertices, with under about 60 rigid bodies and no
  self-collision.
- **Refused.** Fluid, smoke and fire are refused with a clear message, because they need hours of baking. Particles
  aren't offered.
- **Safety.** The baked `.blend` is ARO's own output in the user's job folder. Blender opens it with scripts in files
  disabled (factory startup).

## Measurements (December 2026, 4 vCPU Xeon 2.1 GHz like the sandbox's cpu3c/cpu3g workers, Blender 4.2.23)

Test scene: rocks, a lighthouse, a waving sea, a sky texture, a sun and a camera move, rendered in one Blender process.

| Render | Seconds per frame |
|---|---|
| EEVEE 1920x1080, 8 samples | 6.0 |
| EEVEE 1920x1080, 16 samples | 10.2 |
| EEVEE 1280x720, 16 samples | 8.1 |
| Cycles 1920x1080, 32 samples + denoise | 35 |
| Cycles 640x360, 32 samples + denoise | 4.0 |

8 and 16 samples looked the same at 1080p, so standard is 8. Resolution matters less than samples on llvmpipe. Peak
memory of a 1080p EEVEE render was 1.7 GB, well under the workers' 8 to 16 GB.

The looks cost very different amounts (`STYLE_COST`, times the plain scene above):

| Look (1080p, 8 samples) | Measured | Seconds per frame | 10 s at 24 fps: worker time | Wait (2 workers) | Sandbox cost |
|---|---|---|---|---|---|
| Realistic (glass bottle on marble, studio HDRI, 3 area lights, DOF, motion blur) | 34-36 s | ~33 | ~2.2 h | ~70 min | ~$0.32-0.45 |
| Cartoon (rocket, planet, 80 objects with outlines, toon shading) | 6.85 and 4.59 s | ~5.7 | ~23 min | ~12 min | ~$0.06-0.08 |

Costs are 4 vCPUs at $0.036 to $0.05 per vCPU-hour. Realistic is the default because most requests want it; the 20 s
30 fps maximum takes about 3 hours of rendering, so the job deadline is 4 hours
(`20261217000000_aro_animation_looks.sql`).

## Limits and risks

- Scene complexity: heavy scenes (many lights with soft shadows, volumetrics, millions of faces) can take 20 s or
  more a frame. Chunks adapt (each stops in time), but the wait grows. The script rules ask for under about 300,000
  faces and no volumetrics.
- Script quality depends on the writing model. With ARO 1.5 (4B) alone, expect simple scenes and more fix rounds; the
  look kit gives even short scripts real lighting and materials. With an `ARO_FALLBACK_*` model, or a strong model in
  the Workspace, scenes are richer. The preview step catches scripts that don't run or don't move.
- "Realistic" means a photographic 3D render of objects, places, vehicles and nature, like a product commercial or an
  architectural flythrough. It is not camera footage, and it never shows people: that would need a GPU video model.
- No water, smoke, fire, particles, music, sound effects, people or characters (a voice-over is possible with ARO
  Voice; cloth, rigid bodies, soft objects and wind are possible: see "Physics"). The longest video is 20 seconds (raise
  `MAX_ANIMATION_SECONDS` together with the job deadline).
- The sandbox endpoint runs at most two workers, shared with code runs and other renders: renders queue when it is busy.

## Turning it on

1. Point the sandbox endpoint (aro-sandbox-cpu) at the sandbox image built from this commit (it has Xvfb + Mesa and the
   look kit's assets) and its handler.
2. Set `ARO_CLOUD_BLENDER=on` in Supabase secrets. This also turns on Cloud Blender models.
3. `update public.aro_engines set status = 'live' where id = 'video.blender';`

Until then the engine is off: chat answers 3D animation requests as before, and the Workspace tool is not offered.
