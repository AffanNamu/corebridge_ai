# ARO Showcase 1.0: vehicle films

"Make a video of a red sports car driving at sunset" or "a turntable video of my truck model" becomes a finished MP4 in
the Library. It brings ARO 3D Studio's vehicle auto-rig and showcase film into CoreBridge.

## How ARO picks the video pipeline

ARO decides by itself (`_shared/orchestrator.ts`, `proposePlan`). It picks the tool that is most realistic and
fastest for the request:

| Request | Pipeline | Why |
| --- | --- | --- |
| A film of the user's own 3D model ("my model", "my keke model", "the truck I made") | **video.showcase** with that model | A real model, rigged and filmed under real light: the most faithful, and about 5-8 minutes |
| A car film with no model named ("a sports car driving at sunset", "a car in a showroom") | **video.showcase** with ARO's concept car | Photoreal paint, glass and wheels at once; no scene has to be invented |
| Any other 3D scene, or a bus or truck ARO has no model of | **video.blender** (ARO Animation) | Blender builds the scene from the description |
| Stories, explainers, ads for a business, words and numbers ("a promo for my car wash") | **video.motion** (ARO Video) | Motion design tells it best |

People and characters are never filmed by the 3D tools. A "my model" request with an empty Library is not a showcase.
Scripts and questions are answered, not rendered.

## What the film does

1. **Probe** (sandbox, `mode: showcase, probe: true`): loads the GLB and finds the wheels. This uses the same tests as ARO
   3D Studio's `autorig.py`: round from the side, tyre proportions, on the ground, outboard. It splits the wheels out of
   shared meshes, straightens front wheels that were modelled turned, and puts each wheel on a `Steer_*` and a `Spin_*`
   pivot (brake callipers steer but do not spin). It saves the rigged GLB to `<user>/models/<job>-rigged.glb`.
2. **Film**: three.js in headless Chromium (CPU, SwiftShader).
   - Lighting: a real Poly Haven HDRI for light and reflections, with sun shadows.
   - Grading: Khronos PBR Neutral tone mapping, bloom only on lamps and glints (with a highlight clamp), motion blur from
     averaged sub-frames.
   - Driving: a car drives on a PBR asphalt road with lane lines and roadside posts. The wheels roll exactly with the
     distance travelled and the front wheels steer.
   - Turntable: a car with no separate wheels (usual for photo-made models) is shown on a turntable, in a studio with
     softbox area lights and a floor that fades into the backdrop.
3. **Chunks**: the frames are split across two workers when the film takes more than about two minutes to render. A chunk
   that runs short of time keeps its frames and the rest is queued again.
4. **Join**: `join_video` joins and compresses the film, makes a poster and saves it to the Library. The video's meta
   holds the wheels found, the notes, the credit and the rigged model.

The settings come from the request's words (`_shared/showcase.ts`):

- **Look**: sunset, day, night or studio.
- **Motion**: drive or turntable.
- **Camera**: tracking, side or chase.
- **Length**: 4-20 s, 8 by default.
- **Shape**: 16:9, 9:16 or 1:1; "1080p" or "high quality" gives full HD.
- **Paint**: a colour, when the request says "a red car".
- **Speed**: e.g. "fast" or "slow".
- **Title**: quoted text in the request.

## Speed and cost

These were measured in the sandbox image's browser on 4 vCPUs:

- A 6-second 720p drive with motion blur took 392 s in one worker, about 1.3 s for each rendered pass.
- An 8-second 720p drive is two chunks of about 4 minutes running side by side, so it is in the Library in about
  8 minutes, cold start included.
- A turntable needs no motion blur and takes about 6 minutes.

Sandbox time is about $0.03-0.06 for an 8-second 720p film.

## Turning it on

It is shipped **off**. It needs the new sandbox image, which has three.js 0.186.1, the showcase page, the concept car
and the asphalt texture (`infra/sandbox/image/Dockerfile`).

1. Build the image (GitHub Actions `sandbox-image.yml`) and point the sandbox endpoint at it.
2. Set `ARO_SHOWCASE=on` in the Supabase secrets.
3. Run `update public.aro_engines set status = 'live' where id = 'video.showcase';`

## Free tools and assets for commercial use (research, December 2026)

| What | Licence | Used? | Notes |
| --- | --- | --- | --- |
| three.js (+ GLTFLoader, HDRLoader, EffectComposer, UnrealBloomPass, RectAreaLight) | MIT | **Yes** | The renderer |
| Poly Haven HDRIs and textures (sky, studio, asphalt_02) | CC0 | **Yes** | Light, reflections and the road |
| ambientCG textures (grass) | CC0 | **Yes** | The roadside |
| Khronos glTF Sample Assets: Car Concept (Eric Chadwick, Darmstadt Graphics Group) | CC BY 4.0 | **Yes** | ARO's concept car. **The credit must be kept**: it is in the video's notes and meta |
| Blender 4.2 (EEVEE) | GPL (output is the user's) | Yes, in ARO Animation | Other 3D scenes |
| rgsdev "Free Low Poly Vehicles Pack", Kenney Car Kit, Quaternius vehicles | CC0 | Not yet | Low-poly cars with separate wheels: good for a cartoon look and for trucks and buses later |
| three-gpu-pathtracer | MIT | No | Path-traced realism, but far too slow on the CPU sandbox; worth it on a GPU |
| Wan 2.2 (text/image to video) | Apache-2.0 | No (future) | Realistic AI video, needs a GPU (about 8 GB for the 5B model); a later option for footage-like clips |
| LTX-Video | Free only under $10M revenue | No | The licence is not open enough |

Poly Haven has no drivable cars. Branded cars (Lamborghini, Toyota and so on) are never shipped: trademarks and
trade dress. A user who wants their own car filmed turns a photo of it into a 3D model in 3D Studio first.

## Limits

- No sound yet (no voice-over for showcase films).
- One library vehicle, a car. A truck, bus or keke needs the user's own model or goes to Blender.
- Models made from one photo have their wheels fused to the body, so they get a turntable instead of a drive.
- No people or characters.
