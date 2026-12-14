# ARO Image 1.0: pictures and photo edits

ARO Image makes pictures from a description and edits the user's own photos. It is built on
**FLUX.2 [klein] 4B** by Black Forest Labs, an open model under the **Apache-2.0** licence.

**Status: built, not switched on.** The worker, the engine, chat routing and the app and web screens are done and tested.
The GPU endpoint has not been created yet: that costs money and waits for the owner's go (see "Switching it on").
Until `ARO_IMAGE_ENDPOINT_ID` is set, chat never proposes image plans and Image Studio jobs fail with
"ARO Image isn't set up on this server yet" before anything is charged.

## Licence: only the 4B model

| Model | Licence | Used by ARO |
|---|---|---|
| `black-forest-labs/FLUX.2-klein-4B` | Apache-2.0 | **Yes** (pinned revision `e7b7dc27f91deacad38e78976d1f2b499d76a294`) |
| FLUX.2 [klein] 4B Base | Apache-2.0 | No (allowed, not needed) |
| FLUX.2 [klein] 9B, 9B KV | FLUX non-commercial licence | **No: non-commercial** |
| FLUX.2 [dev] | FLUX non-commercial licence | **No: non-commercial** |

The worker refuses to start with any other model id (`NON_COMMERCIAL` guard in `infra/image_worker/handler.py`).
Apache-2.0 asks for the licence and notices to be kept with copies of the model; ARO does not ship the model, it
downloads it from Hugging Face at the pinned revision. The model is not gated, so no Hugging Face token is needed.

## What people can do

- **Chat.** "Draw a lion reading a newspaper", "make me a logo for my bakery", "generate 3 poster ideas for a jazz night",
  or a photo with "remove the background". ARO proposes a plan with the price; nothing runs until the user approves.
  "3 images", "two versions" and similar make one job per image, up to 4.
- **Image Studio** (app and web): a description, up to 4 photos to edit, a shape and how many images (1 to 4).
- **Results** show in the chat and the Studio with Download, and are saved to the Library as `image` assets.

Shapes: square 1024 x 1024, portrait 864 x 1152, landscape 1152 x 864, wide 1344 x 768 (16:9) and tall 768 x 1344 (9:16).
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
photos. Changing a real person's body, clothing, actions or identity is refused.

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

## Price

- **10 credits per image** (`aro_engines`, migration `20270103000000_aro_image_engine.sql`). Shown before every start.
- GPU: 24 GB pool (RTX 3090 / A5000 / L4) at **$0.75 per hour** while a worker runs. A warm image takes a few seconds of
  GPU (about $0.002); the first image after a quiet spell loads the model (up to about $0.05). The two Kimi checks cost
  about $0.005 together.

## Switching it on (owner)

1. Commit and push (done with this change), then run `python3 infra/runpod/backup/image_env.py <commit>` to get the
   endpoint's image, start command and env.
2. Create the RunPod endpoint `aro-image`: GPU pool 24 GB, workers min 0 / max 1, idle timeout about 60 s, container
   disk about 40 GB, FlashBoot on. **This is billable and needs the owner's go.**
3. Recommended: in the RunPod console, set the endpoint's cached model to `black-forest-labs/FLUX.2-klein-4B`, so cold
   starts skip the 16 GB download. The worker uses the cache when it is there.
4. Set the Supabase secret `ARO_IMAGE_ENDPOINT_ID` (and `ARO_IMAGE_RUNPOD_API_KEY` if the endpoint is under a
   different RunPod key). Secrets go only into Supabase secrets.
5. Apply the migration, deploy `aro-jobs` and `ai-router`, and make one test image.

## Tests

- Worker: `python3 -B -m unittest discover infra/image_worker/tests` (15 tests, including the watermark).
- Backend: `deno test -A tests/image_test.ts` (14 tests: the engine against a fake RunPod and fake checker, refusals,
  money rules, the stuck queue, chat routing).
- App: `flutter test test/image_studio_test.dart`.

## Not built yet

Masked inpainting, upscaling, signed C2PA manifests, and more than 4 images per request.
