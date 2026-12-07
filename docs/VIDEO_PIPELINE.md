# ARO Video 1.1

Say "make a video about …" in chat. ARO starts at once (no approve tap). About two minutes later an MP4 is in your Library,
and you can play it right there.

```
"Generate a 20-second TikTok video about clean water in Kano"
        │
        ▼  ai-router → orchestrator: a video request → a video.motion job, started at once
 1. direct   ARO 1.5 writes a storyboard: the story, 3–14 beats, a look and a type pairing.
             Beat kinds: title, statement, number, word, list, chart, quote, end.
             Code then checks taste and timing (storyboard.ts):
               - one idea per beat, with word limits per beat kind
               - every beat stays on screen long enough to read
               - figures, chart values and quotes must appear in the request: an invented figure is left out, a chart
                 with fewer than two real figures becomes a plain line, and an invented quote loses its attribution
               - no emoji
               - opens on a title and ends on an end beat
 2. render   ARO's motion kit (compose.ts) turns the storyboard into a HyperFrames composition (HTML + CSS):
               - 12 curated looks, with no purple "AI" gradients or glows
               - 5 type pairings, each with a Noto fallback so Hausa (ɓ ɗ ƙ ƴ), Yoruba (ẹ ọ ṣ), Vietnamese,
                 Cyrillic and CJK text never drop to a default font
               - text sized to fit: every line is measured against the real font metrics and shrunk until it fits
                 the frame (more lines on 9:16), and Chinese/Japanese break per character
               - film grain, word-by-word and letter-by-letter reveals, growing chart bars, a slow camera drift
             The sandbox renders it to MP4 with HyperFrames (headless Chromium + ffmpeg) as an unprivileged user,
             from a ready-made image with everything installed and the fonts baked in. It uploads the MP4 and a
             poster frame through one-time signed links.
 3. wait     The job collects the render and shows live stages: "Waiting for a free renderer",
             "Getting the renderer ready", "Rendering the video", "Saving the video to your Library".
             It resumes here if the function restarts.
        ▼
 Library: a video asset (MP4 in the private aro-assets bucket) with a poster thumbnail, the storyboard in its metadata,
 an in-app player, and buttons to make it again as Wide (16:9), Vertical (9:16) or Square (1:1)
```

| Piece | File |
|---|---|
| Storyboard rules, director prompt | `supabase/functions/_shared/video/storyboard.ts` |
| Motion kit (looks, type, fitting, scenes, layout per shape) | `supabase/functions/_shared/video/compose.ts` |
| The job engine, remakes, stage words | `supabase/functions/aro-jobs/video_engine.ts` |
| Remake action (`video_remake`) | `supabase/functions/aro-jobs/handler.ts` |
| Poster links (`poster_urls`) | `supabase/functions/aro-assets/handler.ts` |
| Rendering (sandbox mode `video`, font embedding, stages) | `infra/sandbox/handler.py` |
| Sandbox image, fonts, offline self-test | `infra/sandbox/image/` and `.github/workflows/sandbox-image.yml` |
| App player and shape buttons | `apps/mobile/lib/presentation/widgets/video_widgets.dart`, `apps/web/src/components/AssetDialog.tsx` |
| Chat routing | `supabase/functions/_shared/orchestrator.ts` |
| Engine row, posters RPC | `supabase/migrations/20261208000000_aro_video_engine.sql`, `20261209000000_aro_video_posters.sql` |
| Tests | `supabase/functions/tests/video_test.ts` |

**What you can ask for.** These are read from the request; the Video Studio can also set them directly:

- **Shape.** 16:9 by default. "vertical", "TikTok", "Reels", "Shorts" or "Status" give 9:16; "square" gives 1:1.
- **Length.** 6–60 seconds, 20 by default. Write it as "30-second" or "1 minute".
- **Figures and charts.** Put the numbers in the request ("sales: Kano 1,200, Abuja 800, Lagos 2,400") and ARO can show
  them as a big number or a bar chart. It never makes numbers up.

"Write a script for a video" still writes only the script.

**Another shape in one tap.** Open a video in the Library and choose Wide, Vertical or Square. ARO renders the same
storyboard (same words, look and timing) laid out for the new shape. There is no model call, the job starts at once, and the
new video is linked to the original (`derived_from`, `meta.remade_from`). The storyboard goes through the current rules again,
so a video made by an older version gets today's facts guard too.

**Why it looks made, not generated:**

- The model never writes HTML; it only fills a small storyboard.
- Layout, type, colour and motion come from a fixed, hand-tuned kit. Every frame follows the same grid and the same easing
  curves (no bouncy defaults).
- The look is chosen from the subject: ink, paper, forest, clay, tide, sun, mono, night, dusk (music, film), linen
  (weddings, fashion), ember (sport) or slate (finance, school, reports). Every look passes WCAG contrast (text ≥ 7:1,
  secondary text ≥ 4.5:1, accent ≥ 3:1); a test checks this.
- Rendering is deterministic: the same storyboard always gives the same frames.

**The sandbox image.** `infra/sandbox/image/Dockerfile` builds `ghcr.io/affannamu/aro-sandbox` (public) on every change to
`infra/sandbox/**` or `compose.ts`. It holds Python 3.12, Node 22, Playwright's Chromium, ffmpeg, HyperFrames 0.9.64 and
11 font families from Fontsource (OFL), including Noto Sans, Serif and Mono. CI renders a test video with the network
switched off and checks its size, length, fonts, poster and stages before pushing the image. The endpoint pins the image by
digest, so a new image goes live only when the endpoint is updated. The fonts are embedded into each composition, so
HyperFrames never fetches anything from Google at render time.

**Cost.** A 20 s 1080p video is about 1–2 minutes of CPU sandbox time, including a cold start: **under $0.01 per video**
on RunPod CPU serverless, and nothing while idle (a measured remake cost $0.008). The storyboard is one ARO 1.5 call;
remakes need none. The engine is free for users (0 credits); that is set in `aro_engines`. See docs/COSTS.md.

**Waking ARO.** ARO 1.5's GPU sleeps when idle, and its first answer takes about 1.5–2 minutes. The director asks up to 5 times
across runs before building the storyboard from the request itself. Jobs run in short slices that end before the runtime's
150-second limit per worker, so a slow step is never cut off midway.

**Limits today:**

- No AI footage, actors or music. When a request asks for these, the plan says so and the video tells the story
  with animated type instead.
- Voice-over: with ARO Voice on (`ARO_VOICE=on`), a request for narration gets a script fitted to the video's length,
  spoken by a watermarked ARO voice and mixed into the MP4 (docs/ARO_VOICE.md). Without it, the plan says there is no
  voice-over.
- Videos are up to 60 s and 50 MB.

## The 16 repositories: what each is and where ARO uses it

Studied 2026-12-02 (shallow clones; licences read from each repo's LICENSE file). Licence decides how each one can be used.

| # | Repo | What it is | Licence | Where it fits in ARO |
|---|---|---|---|---|
| 1 | **HyperFrames** (heygen-com/hyperframes) | HTML + CSS → deterministic MP4 (headless Chrome + ffmpeg), CLI + lint | Apache-2.0 | **Used now: the renderer.** Pinned to 0.9.64, baked into the sandbox image, telemetry off. |
| 2 | **FFmpeg** | The media toolkit | LGPL/GPL | **Used now**, as a binary: encoding (through HyperFrames), probing, poster frames. Later: cuts, captions, audio mix. |
| 3 | **cinetic** (Leonxlnx/cinetic) | A skill for cinematic motion videos (story → beats → motion) | MIT | **Method used now** in the director prompt: story first, one idea per beat, a new beat every few seconds, land the payoff. Its kit is Remotion-based, so none of its code is used. Credited. |
| 4 | **unslop** (heydamir/unslop) | Finds and removes "AI-looking" UI: purple gradients, glows, emoji labels | CC BY 4.0 | **Ideas used now** in the motion kit's rules: no gradients, glows or emoji, real type pairings. Attribution required and given. |
| 5 | **Impeccable** (pbakaus/impeccable) | Design vocabulary plus deterministic "slop" rules for coding agents | Apache-2.0 | **Ideas used now** (taste rules). **Next:** run its deterministic rules as a lint step on compositions before rendering. |
| 6 | **Hallmark** (Nutlope/hallmark) | A design skill: themes, hard quality floor, lint in a real browser | MIT | **Ideas used now:** curated themes, a quality floor and a contrast test for every look. **Next:** a frame-sheet check, with ARO 1.5 reviewing frames before delivery. |
| 7 | **Taste Skill** (Leonxlnx/taste-skill) | Front-end taste rules for agents | MIT | **Next:** taste rules for the Code Studio's generated sites (the same "made, not generated" goal). |
| 8 | **video-use** (browser-use/video-use) | Edit raw footage by chatting: transcribe, cut, assemble → final.mp4 | MIT | **Phase 2 (edit):** "edit my footage" jobs. Upload clips; ARO transcribes, cuts dead air, assembles and renders with ffmpeg in the sandbox. |
| 9 | **Scarlet** (Forward-Future/scarlet) | Open-source AI video editor: ums, retakes, framing, captions | MIT | **Phase 2 (polish):** its editing rules (filler and silence removal, auto-captions, reframing to 9:16) as sandbox steps. |
| 10 | **Motion Canvas** | Code-driven animation library and editor (TypeScript) | MIT | **Later:** diagram and explainer scenes (code, maths, charts) where CSS is not enough. It renders through the browser like HyperFrames. |
| 11 | **Excalidraw** | Hand-drawn style whiteboard | MIT | **Phase 2 (sketch):** hand-drawn diagrams as a scene type ("explain how X works"), and as a storyboard sketch to approve before rendering. |
| 12 | **three.js** | WebGL 3D library | MIT | **Later (ARO 3D):** 3D title scenes and product spins. Needs WebGL in the renderer; the CPU sandbox today has only software GL. |
| 13 | **Blender MCP** (ahujasid) | Drive Blender from an AI over MCP | GPL-3.0 | **Later (ARO 3D), as a separate program only:** a GPU worker running Blender. ARO talks to it over its protocol and never links GPL code into ARO. Needs a GPU, so approval and a top-up first. |
| 14 | **Open Design** (nexu-io/open-design) | A collaborative AI design-agent workspace | Apache-2.0 | **Later:** ideas for a shared canvas where users tweak a storyboard (colours, words, order) before rendering. |
| 15 | **Remotion** | React → video framework | Custom (free for individuals and companies with ≤3 people; company licence above that) | **Not used.** ARO is a product for everyone, and Remotion's licence would need a company licence and limits reselling. HyperFrames does the same job under Apache-2.0. |
| 16 | **Remotion Skills** | Agent skills for Remotion projects | No licence file (all rights reserved) | **Not used.** Read for reference only; nothing copied. |

## Roadmap: sketch → shoot → edit → polish → post

| Stage | ARO Video 1.1 (now) | Next |
|---|---|---|
| **Sketch** | ARO 1.5 storyboard with taste and timing rules | Show the storyboard (Excalidraw-style) to edit before rendering |
| **Shoot** | Motion design: kinetic type, numbers, words, lists, bar charts, quotes | Images per beat (ARO image model), then AI footage on a GPU model; 3D scenes (three.js / Blender worker) |
| **Edit** | Beat timing, cuts on the beat | Upload your own clips and edit them by chat (video-use method) |
| **Polish** | 12 curated looks, measured text fitting, global fonts, grain, camera drift, easing | Impeccable / Hallmark lint on frames; captions, silence and filler removal (Scarlet method); voice-over and music |
| **Post** | MP4 and poster in the Library, in-app player, one tap to another shape | Share links; captions burned in per platform |

Everything under "Next" that needs a GPU model costs money while it runs. Each one is proposed with its price first and is not switched on without approval.
