# ARO Image 1.0: pictures and photo edits

ARO Image makes pictures from a description and edits the user's own photos. It is built on
**FLUX.2 [klein] 4B** by Black Forest Labs, an open model under the **Apache-2.0** licence.

**Status: switched on (December 2026).** The GPU endpoint `aro-image` exists, `ARO_IMAGE_ENDPOINT_ID` is set, and new
pictures and photo edits were tested on it (see "Live test of photo edits"). On a server without that secret, chat
never starts images and Image Studio jobs fail with "ARO Image isn't set up on this server yet" before anything is
charged.

## Licence: only the 4B model

| Model | Licence | Used by ARO |
|---|---|---|
| `black-forest-labs/FLUX.2-klein-4B` | Apache-2.0 | **Yes** (pinned revision `e7b7dc27f91deacad38e78976d1f2b499d76a294`) |
| FLUX.2 [klein] 4B Base | Apache-2.0 | No (allowed, not needed) |
| FLUX.2 [klein] 9B, 9B KV | FLUX non-commercial licence | **No: non-commercial** |
| FLUX.2 [dev] | FLUX non-commercial licence | **No: non-commercial** |
| FLUX 3 Image Klein (5.6B) and Klein Base | FLUX Kommunity License v1.0 (gated) | **No, not now** (see below) |

The worker refuses to start with any other model id (`NON_COMMERCIAL` guard in `infra/image_worker/handler.py`).
Apache-2.0 asks for the licence and notices to be kept with copies of the model; ARO does not ship the model, it
downloads it from Hugging Face at the pinned revision. The model is not gated, so no Hugging Face token is needed.

**FLUX 3 Image Klein (checked December 2026).** It is a real step up (up to 4K, up to 10 reference photos, layout
boxes), but it does not replace the 4B model yet:

- Licence: the FLUX Kommunity License allows commercial use only while the business and its affiliates make under
  US$5M a year. The grant is personal and non-sublicensable and does not mention hosting the model as a paid service
  for other people. Above US$5M, or for commercial fine-tuning, a licence from BFL is needed. BFL can end the licence
  at any time by notice, and outputs may not be used to improve a similar model. Before using it, ask BFL
  (bfl.ai/licensing) in writing whether a public paid app fits the free terms.
- Hardware: about 31 GB in bf16 plus a required 9B prompt upsampler, so it needs an 80 GB GPU (roughly 4 to 5 times the
  hourly price of the 24 GB pool). FP8 needs an Ada, Hopper or Blackwell GPU.
- Supply chain: the diffusers pipeline needs diffusers from git main (no release to pin yet), and the weights are
  gated behind a Hugging Face login.

### Choosing the next model (27 December 2026)

The goal: crowded, very detailed, photorealistic scenes that are sharp from front to back, better than the owner's two reference
pictures (1536 x 1024). ARO Image today draws about 1 megapixel in 4 steps from a text of 60 to 120 words, which is too little for a
scene with 20 things in it.

| Model | Licence | Largest picture | GPU | |
|---|---|---|---|---|
| FLUX.2 [klein] 4B (today) | Apache-2.0 | 4 MP | 24 GB | Not yet used at its best: ARO asks for 1 MP |
| **HiDream-O1-Image-Dev-2604** (8B) | MIT | 2048 x 2048, 2496 x 1664 | about 18 GB of weights in 16 bit, so a 24 GB card should do (to be measured) | **Candidate.** Also edits photos. In the makers' own test of what people prefer (HPSv3) the full O1 model scores 10.37, FLUX.2 [dev] 9.28, Qwen-Image 9.94 |
| Ming-Image-0.2-Design (6B) | MIT | 2048 x 2048 | 80 GB | Its makers report first place among open models; about 4 times the price per hour |
| MOSS-Image-SFT (5B) | Apache-2.0 | 4 MP | not stated | Takes a layout (where each thing goes); 50 steps, so slower |
| Qwen-Image-2512 (20B) | Apache-2.0 | about 1.8 MP | 24 GB only when compressed | Older and heavier |

The scores are the makers' own. `infra/image_worker/compare/` draws the same scenes with today's model, today's model at its best
and HiDream-O1 on one rented GPU, with times and memory. Nothing of the live ARO Image is touched.

**Result (27 December 2026, one NVIDIA A40, about 14 minutes, about $0.14).** Four scenes, same seeds, every picture kept and looked at:

| | Size | Time | Memory | What it looked like |
|---|---|---|---|---|
| klein as it was (short text, 4 steps) | 1152 x 864 | 2.1 s | 18.5 GB | Things left out, two of some things, monks and a lion fused |
| klein at its best (long text, 8 steps) | 1536 x 1024 | 6.1 to 6.7 s | 19.9 GB | Much better; the best faces, skin and cloth. In the crowded scene a lion and a tiger, and a horse and a cow, became one animal |
| HiDream-O1, 16 bit | 2496 x 1664 | 28 to 30 s | 18.4 GB | The best layout by far: nearly everything in its place. Small faces smeared, surfaces look painted |
| HiDream-O1, 32 bit | 2496 x 1664 | 34 s | 36.3 GB | No visible gain over 16 bit |
| **HiDream-O1, then klein over it as an edit** | 2496 x 1664 | 30 + 13.7 s | 26.2 GB for the edit | **The best of all**: the layout stays and stone, fur and leaves look photographed. Small faces still need the next step |
| **... then each group of people drawn again at 1 megapixel** | the same | + 4 to 5 s a group | 18.5 GB | Clear, natural faces and correct hands, as long as the text says who the people are. Without it, monks came back with hair, and once with an extra head |

Faults that remained in the best pictures: one lion with tiger stripes, an elephant left out in one of two, three monks where the text
said four, and unreadable letters on a lorry and a number plate.

What came of it: longer descriptions, larger pictures and 8 steps for the live ARO Image (next section), and ARO Image 2.0 (built, not live).

### New pictures since 27 December 2026

Still FLUX.2 [klein] 4B on the same GPU, but used properly: the request check writes 180 to 300 words for a scene with many things in it, with a
place, colour and size for each (before: 60 to 120 words for everything); pictures are 1.3 to 1.6 megapixels instead of 1 to 1.1; 8 steps instead
of 4. A long description, or words such as "mansion" or "skyline", gives a landscape picture unless a shape is named. Descriptions may be 4,000
characters long (before: 2,000). Edits of photos are unchanged. The price is unchanged: 10 credits. The GPU time per picture goes from about 2 s to 6.5 s
on an A40; on the live 24 GB GPUs it has not been measured yet. Klein still writes nonsense letters where a text mentions lettering, so the
check now describes room for words as plain sky, wall or paper.

### ARO Image 2.0 (built, not live)

`infra/image_worker/best.py` runs the three steps of the table for mode `best`; `scene.py` holds HiDream-O1 and the face finder in a process of
their own, because the two models need different versions of the same Python packages.

- **People without help.** In the test the people were marked by hand. The worker finds them with YuNet: in both crowded test pictures it found the
  same six people and made the same two groups. Golden statues and lions are also seen as faces, so skin colour decides: people of every skin tone
  measured a hue of 6 to 28 degrees, the statue and the lion 34 to 46.
- **Bad repairs are thrown away.** A repaired group must show as many faces as before and must not have moved. This caught the extra head.
- **Drawings stay drawings.** The finish and the people step only run for photographs.
- **Not tested on a GPU yet:** the three steps in one worker, both models on one 48 GB card (18.4 + 26.2 GB measured apart), and the start time.

**What people get.** The engine `image.best` shares every step, safety check and money rule with `image.generate` (`aro-jobs/image_engine.ts`),
on its own endpoint. Pictures are 2048 x 2048, 2304 x 1728, 1728 x 2304, 2560 x 1440 or 1440 x 2560. It makes new pictures only; photos are edited
by the standard engine. Image Studio shows a Standard / Best choice, and chat uses Best when the message asks for it ("in 4K", "best quality",
"ultra realistic", "highly detailed") and says the price in its answer. If Best can't start, chat makes a standard picture instead. Because the PNG
is about 10 MB, screens show a small JPEG of it (`preview.jpg`, longest side 1280) and Download gives the full picture.

**Switching it on (each step needs the owner's yes).**

1. Test the worker once on a rented 48 GB GPU that RunPod itself stops within an hour.
2. `python3 infra/runpod/backup/image_env.py --best <commit>` gives the endpoint's image, start command and env. Create the endpoint
   `aro-image-best`: 48 GB GPU pool, workers min 0 / max 1.
3. Apply `20270128000000_aro_image_best.sql` (the engine at 20 credits, and the small copies in the Library).
4. Set the Supabase secret `ARO_IMAGE_BEST_ENDPOINT_ID`. Until then nobody sees Best, in the studio or in chat.

## What people can do

- **Chat.** "Draw a lion reading a newspaper", "make me a logo for my bakery", "generate 3 poster ideas for a jazz night",
  or a photo with "remove the background". ARO starts at once and says the price in its reply ("On it: making your
  image now (10 credits)."); without enough credits it says so and nothing starts. "3 images", "two versions" and
  similar make one job per image, up to 4. Chat shows no plan card or steps for images: an image-shaped space with
  rings spreading from the middle (green in dark mode, white on ARO green in light mode; still when the device asks
  for less motion) while each picture is made, then just the picture with a Download button. Tapping the picture
  opens it; a failed picture shows its reason (credits are returned) in the same space. The plan block carries
  `"kind":"image"` so the space shows before the plan has loaded. Code: `ImagePlan.tsx` (web) and `image_plan.dart`
  (app).
- **Image Studio** (app and web): a description, up to 4 photos to edit, a shape and how many images (1 to 4).
- **Results** show in the chat and the Studio with Download, and are saved to the Library as `image` assets.

### Editing your own photo

- **How it starts.** Attach a photo in chat (with ARO chosen as the model) and say what to change: "enhance this image,
  make it look beautiful", "make it look like the 1990s", "remove the background". Questions about a photo ("what is
  this?", "how can I make it look better?") are answered, not edited. Code: `isImageRequest`
  (`_shared/orchestrator.ts`) and `_shared/photo_edits.ts`.
- **Follow-ups.** "Now make it black and white" edits the last picture ARO made in the chat, or else the last photo the
  user sent. ARO reads the earlier job as the user, so another person's picture can never be used. While that picture
  is still being made ARO says so; if the photo is no longer in the chat it asks for it again.
- **Shape.** An edit keeps the photo's own shape, at about 1 megapixel (`sizeOfPhoto`), unless the user asks for another
  shape ("make it square"). Image Studio has a "Same as photo" choice, picked by itself when photos are attached.
  Sideways phone photos are turned upright first.
- **People.** The request check adds that each face, expression, skin tone and body stay as in the photo. "Beautiful"
  means better light, colour and detail, never a different face. An era look means a good photo from that time; dust,
  scratches and light leaks are only added when asked for.

Shapes for new pictures: square 1024 x 1024, portrait 864 x 1152, landscape 1152 x 864, wide 1344 x 768 (16:9) and tall 768 x 1344 (9:16).
Chat picks the shape from the words ("YouTube thumbnail" is wide, "Instagram story" is tall, "poster" is portrait).

## Safety: every request and every picture is checked

Each check fails closed: if ARO cannot get a clear answer, nothing is shown.

1. **Quick refusal** (`quickRefusal`, `_shared/image_safety.ts`): obvious sexual requests, sexual content with minors,
   "undress" edits and fake documents are refused in chat at once, for free. The rules are narrow on purpose:
   "breast cancer poster", "naked cake" and "nude lipstick" are allowed.
2. **Request review** (`reviewRequest`): Kimi K2.6 (vision, RunPod public endpoint) reads the request and any photos and
   either refuses with a category (sexual, minors, real person, violence, hate, self-harm, weapons, illegal, copyright,
   deception) or rewrites it as a detailed English prompt. People can write in any language; the model gets English.
   Refused requests fail before the GPU is called, and the credits come back.
3. **Output review** (`reviewOutput`): the finished picture is checked for nudity, sexual content, sexualised minors,
   graphic violence, hate symbols and recognisable public figures. Anything other than a clear "false" counts as a
   problem: the file is deleted and the credits come back.

Editing photos of people is allowed for backgrounds, lighting, colours, style, removing objects and restoring old
photos, and for an ordinary change of clothes or hair on an adult that shows no more of their body. Changing a real
person's body, actions or identity in a misleading or degrading way is refused.

## Marks on every picture

- **Invisible watermark** (`aro-dct-v1`): a 64-bit message ("AROI" plus a 4-byte tag from the job id) in one DCT
  coefficient of 8 x 8 luminance blocks, spread with a keyed permutation. Measured: about 50.7 dB PSNR (invisible),
  survives JPEG down to quality 60, no false positives on unmarked pictures. The worker's `detect` mode reads it.
- **Labels in the PNG**: `Software`, `ai_generated=true`, `DigitalSourceType` (IPTC `trainedAlgorithmicMedia`),
  `aro_tag` and `seed`. These follow the C2PA / IPTC vocabulary but are not a signed C2PA manifest.
- The Library keeps the tag, seed, model revision and English prompt in the asset's `meta`.

## How it works

```
chat (ai-router: proposeImage)  ─┐
Image Studio (job_submit)       ─┴─ aro-jobs: image.generate
     check  → quick refusal, read the photos to edit, Kimi request review
     send   → signed upload URL + signed photo links → RunPod /run (sent once, never re-sent)
     poll   → wait; stuck in the queue with no worker → cancel, pause ARO Image, credits back
     save   → PNG size + SHA-256 must match → Kimi output review → image asset
```

Worker: `infra/image_worker/handler.py` on a scale-to-zero RunPod serverless endpoint. It loads `Flux2KleinPipeline`
(diffusers 0.43.0) in bf16, 4 steps, guidance 1.0, and uploads straight to Supabase Storage. Retryable errors (out of
memory, a model that failed to load) run once more with a new seed.
For owner tests from the RunPod console, `"inline": true` (one image, no `upload_urls`) returns the PNG as base64 in
the reply instead of uploading it.

Supply chain: the base image is `runpod/pytorch:1.0.2-cu1281-torch280-ubuntu2404` pinned by digest. The handler and
`requirements.txt` are downloaded from this repository at a fixed commit and checked against SHA-256 values in the
endpoint's settings (`infra/runpod/backup/image_env.py`). Python packages install with `--require-hashes --no-deps`
(122 packages, every one hash-pinned; torch comes from the base image).

## Prompt rules

The request check rewrites every allowed request as an English prompt following Black Forest Labs' published FLUX
prompting guide ([black-forest-labs/skills](https://github.com/black-forest-labs/skills), MIT,
`flux-image-best-practices`): flowing sentences in the order subject, action, style, setting, lighting, camera; always
describe the lighting; no negative wording (FLUX ignores "no X", so the prompt says what should be there); exact text in
double quotes; colours as hex codes with a name; photos named by number for edits. The rules are paraphrased in
`REQUEST_PROMPT` (`supabase/functions/_shared/image_safety.ts`).

## Price

- **10 credits per image** (`aro_engines`, migration `20270103000000_aro_image_engine.sql`). Shown before every start.
- **20 credits for ARO Image 2.0**, when it is switched on (`20270128000000_aro_image_best.sql`).
- GPU: 24 GB pool (RTX 3090 / A5000 / L4) at **$0.75 per hour** while a worker runs. A warm image takes a few seconds of
  GPU (about $0.002); the first image after a quiet spell loads the model (up to about $0.05). The two Kimi checks cost
  about $0.005 together.

## Switching it on (owner)

Status (December 2026): steps 1 to 3 are done. The endpoint is `aro-image` (`zfatfwxr4hymi5`). The first test image
(1024x1024, sent straight to the endpoint with `"inline": true`) waited 44 s for a cold worker, loaded the model in
45 s and drew the picture in 3.7 s on an RTX A5000; its labels and watermark read back correctly (0.97 on the PNG,
0.87 after JPEG quality 88). Steps 4 and 5 are done too.

1. Commit and push (done with this change), then run `python3 infra/runpod/backup/image_env.py <commit>` to get the
   endpoint's image, start command and env.
2. Create the RunPod endpoint `aro-image`: GPU pool 24 GB, workers min 0 / max 1, idle timeout about 60 s, container
   disk about 40 GB, FlashBoot on. **This is billable and needs the owner's go.**
3. Recommended: in the RunPod console, set the endpoint's cached model to `black-forest-labs/FLUX.2-klein-4B`, so cold
   starts skip the 16 GB download. The worker uses the cache when it is there.
4. Set the Supabase secret `ARO_IMAGE_ENDPOINT_ID` (and `ARO_IMAGE_RUNPOD_API_KEY` if the endpoint is under a
   different RunPod key). Secrets go only into Supabase secrets.
5. Apply the migration, deploy `aro-jobs` and `ai-router`, and make one test image.

## Live test of photo edits (21 December 2026)

Sent straight to the live endpoint with the instructions the live request check wrote. The person is AI-made and does
not exist ([synthetic-identity-faces](https://huggingface.co/datasets/willalexm/synthetic-identity-faces), CC BY 4.0).

| Request | Photo | Result |
|---|---|---|
| "enhance this image, make it look beautiful" | man in front of a bright window, face almost black | Good. Face clear and natural; glasses, mole, grey beard, jacket and window kept. |
| "make it to look like in 1990s" (first wording) | same man | Face kept, but overdone: green haze, dust and scratches. The wording for era looks was changed. |
| "make it to look like in 1990s" (new wording) | same man | Good. Bright, clear face and warm film colours; face, glasses, mole and beard kept. The blue jacket turned slightly purple and a little grain and dust remain. |
| 1990s look (prompt written by hand, not by the check) | car, 3:4 | Shape and scene kept (880 x 1184), strong film look with light leaks. Very small lettering on the car changed slightly. |

Times on an NVIDIA L4: about 17 s for the worker to start, 28 s to load the model once, then 10 to 13 s per picture.
The whole test, with the GPU's start and idle time, cost about $0.07.
Not tested live: the whole path from a chat message in the app to the finished picture, group photos, and edits from
more than one photo.

Limits: results are about 1 megapixel, so a big phone photo comes back smaller; there is no real upscaling; very small
text in a photo can change; a face can change slightly. Chat starts an edit from English wording only (other languages
work in Image Studio, where the request check reads any language).

## Tests

- Worker: `python3 -B -m unittest discover infra/image_worker/tests` (26 tests: the watermark, and ARO Image 2.0's steps with stand-ins for the models).
- Backend: `deno test -A tests/image_test.ts` (the engine against a fake RunPod and fake checker, refusals,
  money rules, the stuck queue, photo shapes, chat routing and follow-ups) and `tests/photo_edits_test.ts` (which
  sentences start an edit).
- App: `flutter test test/image_studio_test.dart`.

## Not built yet

ARO Image 2.0's own endpoint (the worker, engine and screens are ready), masked inpainting, upscaling, signed C2PA manifests, and more than 4 images per request.
