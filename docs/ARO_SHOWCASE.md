# ARO Showcase 1.0: vehicle films and music videos

"Make a video of a red sports car driving at sunset", "a turntable video of my truck model" or "a music video for my song
with a luxury car in the city" becomes a finished MP4 in the Library. It brings ARO 3D Studio's vehicle auto-rig and
showcase film into CoreBridge.

## How ARO picks the video pipeline

ARO decides by itself (`_shared/orchestrator.ts`, `proposePlan`). It picks the tool that is most realistic and
fastest for the request:

| Request | Pipeline | Why |
| --- | --- | --- |
| A film of the user's own 3D model ("my model", "my keke model", "the truck I made") | **video.showcase** with that model | A real model, rigged and filmed under real light: the most faithful, and about 5-8 minutes |
| A car film with no model named ("a sports car driving at sunset", "a car in a showroom") | **video.showcase** with ARO's concept car | Photoreal paint, glass and wheels at once; no scene has to be invented |
| A car among buildings ("a Lamborghini cruising downtown", "a luxury car between skyscrapers") | **video.showcase**, city scene | A downtown avenue of glass towers with lit windows and street lamps. A named brand is filmed as the concept car, and the plan says why |
| A music video with a car ("a music video for my song Lagos Nights with a car") | **video.showcase**, city scene, camera cuts, the user's song | Night by default, 15 s, cuts between six angles, and the user's song from the Library under it |
| A building or place with no people and no sales pitch ("a video tour of a luxury villa at sunset", "a skyscraper at night") | **video.blender**, realistic | Blender designs the building and moves the camera through or around it |
| Any other 3D scene, or a bus or truck ARO has no model of | **video.blender** (ARO Animation) | Blender builds the scene from the description |
| Stories, explainers, ads for a business, words and numbers ("a promo for my car wash") | **video.motion** (ARO Video) | Motion design tells it best |

People and characters are never filmed by the 3D tools, so "a woman walking into a hotel lobby" goes to motion design.
A property promo with prices or contacts ("an advert for my real estate agency") is motion design too. A "my model"
request with an empty Library is not a showcase.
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
   - City (`scene: city`): procedural towers 14-95 m high on both sides of a wide avenue, with facade textures in
     1.6 m x 3.6 m panels, mullions, blinds and whole floors lit together at night. The towers are tinted, metallic
     glass that reflects the sky. Street lamps stand every 30 m, and the city repeats out of sight behind the fog. It is
     ARO's own made-up city, not a real place, from a seeded random generator.
   - Camera cuts (`camera: cuts`): a new shot every 2.4 s (1.5-4 s with `shot_seconds`), in the order tracking, low,
     side, crane, chase and orbit. The shot is chosen from the frame's own time, so motion-blur sub-frames never mix two
     shots and chunks join cleanly.
   - Turntable: a car with no separate wheels (usual for photo-made models) is shown on a turntable, in a studio with
     softbox area lights and a floor that fades into the backdrop.
3. **Chunks**: the frames are split across two workers when the film takes more than about two minutes to render. A chunk
   that runs short of time keeps its frames and the rest is queued again.
4. **Join**: `join_video` joins and compresses the film, makes a poster and saves it to the Library. The video's meta
   holds the wheels found, the notes, the credit and the rigged model.
5. **Soundtrack** (music videos): when the job's `from_assets` holds a song from the user's Library (`kind: audio`, in
   their own folder), the join gets it as `music_url`. It finds the song's most energetic part (the loudest window,
   by RMS in half-second steps, skipping the first 5%), unless `music_start` gives a start in seconds. It cuts that
   part to the film's length, fades it in and out, and muxes it as AAC at 192 kbps. The note says which song and from
   where ("from 1:48"). A song that can't be read leaves the film silent, with a note saying why.

The settings come from the request's words (`_shared/showcase.ts`):

- **Look**: sunset, day, night or studio. A music video or luxury request is filmed at night unless another look is asked for.
- **Motion**: drive or turntable.
- **Scene**: road, or city when the request mentions a city, streets, buildings, luxury, a skyline, or a music video.
- **Camera**: tracking, side or chase; cuts for a music video or "multiple angles".
- **Length**: 4-30 s, 8 by default (15 for a music video).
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
- A 15-second 720p music video is about 720 passes, so about 8 minutes on each of the two workers, or about 10 minutes
  in all. The city costs no more to render than the road (about 0.75 s per pass at 960x540).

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

- Sound is the user's own song only: no voice-over or sound effects for showcase films yet.
- A music video shows the car and the city, not the artist: their performance shots are cut in later.
- Real car brands and real cities are never shown. A Lamborghini request is filmed with the concept car, and "Dubai" or
  "Lagos" makes it a city, not that city.
- Buildings filmed on their own go to ARO Animation (Blender), which has no soundtrack yet.
- One library vehicle, a car. A truck, bus or keke needs the user's own model or goes to Blender.
- Models made from one photo have their wheels fused to the body, so they get a turntable instead of a drive.
- No people or characters.
