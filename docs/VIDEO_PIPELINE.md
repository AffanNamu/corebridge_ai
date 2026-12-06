# ARO Video 1.0

Say "make a video about …" in chat. ARO starts at once (no approve tap). A few minutes later an MP4 is in your Library.

```
"Generate a 20-second TikTok video about clean water in Kano"
        │
        ▼  ai-router → orchestrator: a video request → a video.motion job, started at once
 1. direct   ARO 1.5 writes a storyboard: the story, 3–14 beats (title, statement, number, list, quote, end),
             a look and a type pairing. Code then checks taste and timing (storyboard.ts):
               - one idea per beat, with word limits per beat kind
               - every beat stays on screen long enough to read
               - figures and quotes must appear in the request: an invented figure is left out, and an
                 invented quote becomes a plain line with no attribution
               - no emoji
               - opens on a title and ends on an end beat
 2. render   ARO's motion kit (compose.ts) turns the storyboard into a HyperFrames composition (HTML + CSS):
               - curated palettes, with no purple "AI" gradients or glows
               - Google Fonts pairings (OFL)
               - film grain, word-by-word reveals, a slow camera drift, a beat counter
             The code sandbox renders it to MP4 with HyperFrames (headless Chromium + ffmpeg) as an
             unprivileged user. It uploads the MP4 and a poster through one-time signed links.
 3. wait     The job collects the render. It resumes here if the function restarts.
        ▼
 Library: a video asset (MP4 in the private aro-assets bucket), with the storyboard in its metadata
```

| Piece | File |
|---|---|
| Storyboard rules, director prompt | `supabase/functions/_shared/video/storyboard.ts` |
| Motion kit (looks, type, motion, layout per shape) | `supabase/functions/_shared/video/compose.ts` |
| The job engine | `supabase/functions/aro-jobs/video_engine.ts` |
| Rendering (sandbox mode `video`) | `infra/sandbox/handler.py` |
| Chat routing | `supabase/functions/_shared/orchestrator.ts` |
| Engine row | `supabase/migrations/20261208000000_aro_video_engine.sql` |
| Tests | `supabase/functions/tests/video_test.ts` |

**What you can ask for.** These are read from the request; the Video Studio can also set them directly:

- **Shape.** 16:9 by default. "vertical", "TikTok", "Reels", "Shorts" or "Status" give 9:16; "square" gives 1:1.
- **Length.** 6–60 seconds, 20 by default. Write it as "30-second" or "1 minute".

"Write a script for a video" still writes only the script.

**Why it looks made, not generated:**

- The model never writes HTML; it only fills a small storyboard.
- Layout, type, colour and motion come from a fixed, hand-tuned kit. Every frame follows the same grid and the same easing curves (no bouncy defaults).
- The look is chosen from the subject: ink, paper, forest, clay, tide, sun, mono or night.
- Rendering is deterministic: the same storyboard always gives the same frames.

**Cost.** One render is about 3–5 minutes of CPU sandbox time on a cold worker. That covers installing Chromium, ffmpeg and HyperFrames, plus about 1 minute of rendering per 20 s of 1080p video. That is roughly **$0.01–0.02 per video** on RunPod CPU serverless, and nothing while idle. The storyboard is one ARO 1.5 call. The engine is free for users (0 credits); that is set in `aro_engines`.

**Waking ARO.** ARO 1.5's GPU sleeps when idle, and its first answer takes about 1.5–2 minutes. The director asks up to 5 times across
runs before building the storyboard from the request itself. Jobs run in short slices that end before the runtime's
150-second limit per worker, so a slow step is never cut off midway.

**Limits today:**

- No AI footage, actors, voice-over or music. When a request asks for these, the plan says so and the video tells the story with animated type instead.
- Videos are up to 60 s and 50 MB.

## The 16 repositories: what each is and where ARO uses it

Studied 2026-12-02 (shallow clones; licences read from each repo's LICENSE file). Licence decides how each one can be used.

| # | Repo | What it is | Licence | Where it fits in ARO |
|---|---|---|---|---|
| 1 | **HyperFrames** (heygen-com/hyperframes) | HTML + CSS → deterministic MP4 (headless Chrome + ffmpeg), CLI + lint | Apache-2.0 | **Used now: the renderer.** Pinned to 0.9.64 and installed at render time with telemetry off. |
| 2 | **FFmpeg** | The media toolkit | LGPL/GPL | **Used now**, as a binary: encoding (through HyperFrames), probing, poster frames. Later: cuts, captions, audio mix. |
| 3 | **cinetic** (Leonxlnx/cinetic) | A skill for cinematic motion videos (story → beats → motion) | MIT | **Method used now** in the director prompt: story first, one idea per beat, a new beat every few seconds, land the payoff. Its kit is Remotion-based, so none of its code is used. Credited. |
| 4 | **unslop** (heydamir/unslop) | Finds and removes "AI-looking" UI: purple gradients, glows, emoji labels | CC BY 4.0 | **Ideas used now** in the motion kit's rules: no gradients, glows or emoji, real type pairings. Attribution required and given. |
| 5 | **Impeccable** (pbakaus/impeccable) | Design vocabulary plus deterministic "slop" rules for coding agents | Apache-2.0 | **Ideas used now** (taste rules). **Next:** run its deterministic rules as a lint step on compositions before rendering. |
| 6 | **Hallmark** (Nutlope/hallmark) | A design skill: themes, hard quality floor, lint in a real browser | MIT | **Ideas used now:** curated themes and a quality floor. **Next:** more looks and a frame-sheet check, with ARO 1.5 reviewing frames before delivery. |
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

| Stage | ARO Video 1.0 (now) | Next |
|---|---|---|
| **Sketch** | ARO 1.5 storyboard with taste and timing rules | Show the storyboard (Excalidraw-style) to edit before rendering |
| **Shoot** | Motion design: kinetic type, numbers, lists, quotes | Images per beat (ARO image model), then AI footage on a GPU model; 3D scenes (three.js / Blender worker) |
| **Edit** | Beat timing, cuts on the beat | Upload your own clips and edit them by chat (video-use method) |
| **Polish** | Curated looks, grain, camera drift, easing | Impeccable / Hallmark lint on frames; captions, silence and filler removal (Scarlet method); voice-over and music |
| **Post** | MP4 and poster in the Library, 16:9 / 9:16 / 1:1 | One click to all three shapes; share links; captions burned in per platform |

Everything under "Next" that needs a GPU model costs money while it runs. Each one is proposed with its price first and is not switched on without approval.
