# ARO Video 1.1

Say "make a video about …" in chat. ARO starts at once (no approve tap). About two minutes later an MP4 is in your Library,
and you can play it right there.

```
"Generate a 20-second TikTok video about clean water in Kano"
        │
        ▼  ai-router → orchestrator: a video request → a video.motion job, started at once
 1. direct   ARO 1.5 writes a storyboard: the story, 3–14 beats, a look and a type pairing.
             Beat kinds: title, statement, number, word, list, chart, quote, end, and the product scenes
             product, checkout, success, receipt (see "Product videos" below).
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
  The film keeps to it within about half a second: when the lines run long, text beats are shortened to 75% of their
  reading time and then the longest middle lines are left out (never a product scene), with a note saying so. When the
  scenes themselves need longer, the note says how long it runs ("Runs about 13 seconds: its scenes need that long").
- **Product videos** open on the product (a title beat before it is folded into the product scene as its headline), and
  the brand end shows a short call to action ("Order today ↗", at most 4 words) as a pill above the website, which
  appears once.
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

- No AI footage or actors. When a request asks for these, the plan says so and the video tells the story with animated
  type instead. Music is ARO's own (made by code, below); a song of the user's own can be laid under ARO Animation and
  showcase films.
- Voice-over: with ARO Voice on (`ARO_VOICE=on`), a request for narration gets a script fitted to the video's length,
  spoken by a watermarked ARO voice and mixed into the MP4 (docs/ARO_VOICE.md). Without it, the plan says there is no
  voice-over.
- Videos are up to 60 s and 50 MB.

## Sound, captions and the frame check

Every video now has sound, unless the request says "silent", "no sound", "no music" or "no sound effects" (or the input
sets `sound`, `music`, `sfx` or `captions` to false). It all runs on the CPU sandbox, adds a few seconds to a render and
costs nothing extra. Ideas from kaomei/explainer-video (MIT); the code and sounds are ARO's own (THIRD_PARTY_NOTICES.md).

```
 direct      the director also picks the music's mood and opens on a hook (rules below)
 engine      soundPlan(): music bed, cue sheet (soundCues, timed to each beat's motion), captions on/off
 sandbox     1. voice-over spoken first (Kokoro, watermarked), so the captions can follow it
             2. captions: each sentence's exact start and end from the voice; words timed inside it by length (a pause
                after a comma); lines never span two sentences, break at commas, and stay short (7 words on 16:9, 4 on
                9:16); each word turns from muted to full colour as it is spoken; CJK lines without spaces
             3. frame check in Chromium: every scene at the moment its motion settles, with the widest caption over it
             4. render (HyperFrames), then a blank-scene check on the rendered frames
             5. mix: bed + effects + voice, the bed ducked 9 dB under the voice, mastered to -14 LUFS / -1.5 dBTP
                (two-pass loudnorm), AAC 48 kHz stereo; with a voice-over the whole mix gets ARO's AudioSeal mark
                (the music before and after the voice too) and the mark is checked in the final mix
```

**Music beds** (all generated, seeded per job, so a re-render sounds the same): `calm` (76 bpm, gentle pad and arpeggio),
`warm` (92 bpm, electric-piano chords), `pulse` (108 bpm, steady bass and hats), `bright` (116 bpm, upbeat plucks and claps),
`drive` (124 bpm, four-on-the-floor), `deep` (70 bpm, dark pad and sub). Each is a seamless four-chord loop with a room
reverb; the drums come in after two bars. The director chooses the mood (`music` in the storyboard, or `none`); otherwise the
look decides (ember → drive, forest → calm, night → deep, …).

**Sound effects** follow the motion: a soft boom on the title, a whoosh on each cut, a pop when a big number lands, a stamp on
a one-word beat, a tick for each list item and chart bar, a riser into the end beat and a chime on the payoff. Under a
voice-over they are 30% quieter.

**Captions** are on whenever there is a voice-over (sound-off viewing and accessibility), and sit where each shape's
viewers expect them: low on 16:9 and 1:1, above the bottom fifth on 9:16 (clear of phone apps' own buttons). The scenes
leave room for them.

**The frame check** measures every text box in every scene before the render. Text outside the frame is shrunk to fit;
text that overlaps other text or the caption makes the scene's block smaller and lifts it. Up to three passes. What it
fixed and anything it could not fix is in the video's notes ("Scene 3 may still look crowded…") and in `meta.frames`. After
the render, a scene whose settled frame shows only background is reported as empty.

**Director rules** (storyboard.ts): the first beat is a hook readable in under 2 seconds (a question, a surprising fact
from the request, or the promise of the payoff); no beat holds longer than 5 seconds; never three beats of the same kind in
a row; the end pays off the hook.

| Piece | File |
|---|---|
| Sound plan, notes, summary | `supabase/functions/aro-jobs/video_engine.ts` (`soundPlan`, `frameNotes`, `withWhat`) |
| Cue sheet, beds by look, caption layout | `supabase/functions/_shared/video/compose.ts` (`soundCues`, `musicFor`, `CAPTIONS`) |
| Synthesis, mix, master, captions, frame check | `infra/sandbox/handler.py` (ARO Sound, `check_frames`) |
| Tests | `supabase/functions/tests/video_test.ts`, `infra/sandbox/tests/test_sound.py` (run in the image by CI), and the offline self-test's sound render |

**Going live.** The engine already sends the sound plan; a sandbox running the older handler ignores it, so nothing
breaks. The sound, captions and frame check start once the sandbox endpoint gets the new `handler.py` (its
`SANDBOX_HANDLER` and `SANDBOX_HANDLER_SHA256` env, see docs/AGENT_RELIABILITY.md). No new image is needed: NumPy, ffmpeg and Chromium are already in it.

## The look of an old tape

"…in VHS style", "make it look like it was recorded in the 90s", "a worn old tape look", "a subtle retro TV effect": `_shared/video/tape.ts` finds the wish
in ordinary words and how strong it should be (`tape_light`, `tape`, `tape_worn`). A subject is not a look: "explain how a VHS recorder works" and "our shop
opened in the 1990s" change nothing. It works for every kind of ARO video: motion design, 3D animation, car films, and explanation films, where "make it look
like an old VHS tape" and "remove the VHS effect" also change a finished film and the player on the screen shows it.

The sandbox plays the finished video over a tape (`_tape` in `infra/sandbox/handler.py`), at 480 lines, as on a television of that time: brightness and colour
are split; brightness loses its finest detail and gets the recorder's hard rims; colour is far softer, comes a little late and bleeds down; then grain, white
specks, trembling lines and a torn bottom edge. The same video always gives the same result. The steps and bandwidths follow the core library of ntsc-rs; the
code is ARO's own (NumPy).

- Words stay readable with the light and normal look; small print suffers with the worn one, as it did.
- The sound keeps its voice, without the deepest and highest tones. The self-test of the image checks that ARO's voice mark is still found in it.
- Grain is dear: at most 8 Mbit/s and 40 MB. An 18-second 1080p film came to 18.7 MB (537 frames in 82 s on four cores that were also rendering 3D).
- The scenes of an explanation film are rendered clean and kept, so adding or removing the look only repeats the join.
- When the look fails, or an older sandbox does not know it, the user gets the clean video and a note that says so.

## Product videos: moving shop pieces, not only words

For selling a product, course, app, shop item or service, the director can use four product scenes
(`_shared/video/scenes.ts`) between ordinary beats, and end on the brand:

| Scene | What moves |
| --- | --- |
| `product` | The product on a card that flies in and tilts in 3D, two related products fanned behind it, a chrome emblem turning on the card, sparkles, an orbit line, a hand-drawn line under the headline |
| `checkout` | A price card: the price rolls up digit by digit, the button pops in, a cursor glides to it and clicks (press and ripple), the camera pushes in |
| `success` | One second of the accent colour: a white disc pops, a tick draws itself, rays and a ring burst |
| `receipt` | A printer slot, a receipt that prints out with the item, price and a barcode, a stamp ("Paid") with confetti, a "+price" chip, and a coin that spins in |
| end, with `brand` | The accent colour fills the frame; the brand's mark (its initial) spins in, its name wipes in, the website fades in under it |

Everything is ARO's own drawing in HTML, CSS and SVG: no images and no other company's marks. The art on a card is an
abstract chrome emblem picked from the product's name, and the brand mark is the brand's initial. A new `studio` look
(soft grey, near-black type, one strong orange) suits these videos; every other look works too, with two extra card
colours each. The same rules as before keep the facts honest, with more checks:

- a price is shown only if the request gives that figure, written as given;
- the brand name must be in the request, and so must the website;
- labels are cut short (a name in 4 words, a tag in 3), and every text is escaped.

The sound follows the motion: a pop when the card lands, a tick on the click, a hit and a chime on the burst, ticks as
the receipt prints, a stamp, a pop for the coin, and a hit on the brand. The frame check passes on all three shapes, and
`tests/scenes_test.ts` covers the rules, the HTML and the cue timing.

## Ads for the user's business

Business owners ask for ads the way they talk: "pls i need advert for my shop, we sell shoes and bags cheap price, Kano,
call 08031234567 make it fine". ARO turns that into a finished ad video without asking anything back.

```
 chat        isAdRequest(): "advert / ad / promo / commercial for my …", "make an ad video". Questions ("how do I run
             Facebook ads?") and written ads ("write an ad", poster, flyer, caption, slogan) are answered in chat instead.
             The plan starts at once: "Ad: Mama Ngozi Kitchen", or "Job ad: hiring" for a vacancy.
 facts       adFacts(): the contact (phone, WhatsApp, email, website, Instagram/TikTok handle), prices and offers
             (₦1,500, 20% off, free delivery, buy 2 get 1, 1 year warranty), the business name and place, hiring or not.
             The plan's notes show them "exactly as you wrote it", or tip the user to add a contact.
 direct      adDirection() tells the director how a small-business ad is built (hook under 6 words → what they sell →
             why them, only reasons the request gives → the offer as a number beat → call to action with the contact) and
             to write clean copy in the request's language, never copying its typos.
 guard       guardAd(): a phone, email, website or handle that is not the user's is removed; a scene with a figure the
             user did not give (customer counts, ratings, made-up prices) is dropped; the contact goes on the last scene.
 fallback    adFallback(): if the director does not answer, the ad is built from the user's own phrases, without the
             asking ("make it fine"), with the price as its number scene and "Call now" / "Apply today" + the contact.
```

Ads default to vertical 9:16 and 15 seconds (WhatsApp Status, Instagram, TikTok); "wide", "square" or a length in the
request wins. They get music, sound effects and, with a voice-over, captions, like every video. Code:
`supabase/functions/_shared/video/ad.ts`, `proposeAd` in `_shared/orchestrator.ts`; tests in `tests/ad_test.ts`.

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
| 7 | **Taste Skill** (Leonxlnx/taste-skill) | Front-end taste rules for agents | MIT | **Used** (December 2026): its page checks and word rules are in ARO Code's `ui-design` skill, with Anthropic's frontend-design (see [OPEN_SOURCE_STUDY.md](OPEN_SOURCE_STUDY.md), section 6). |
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
