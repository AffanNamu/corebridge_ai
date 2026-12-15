# ARO Clips 1.0: shorts from a long video

ARO Clips turns a long video the user uploaded (a podcast, a talk, a stream, a lesson) into vertical 9:16 shorts. It
listens to the whole video, picks the best moments, frames each shot on the speaker and adds word-by-word captions.
The shorts and a timed transcript go to the user's Library.

ARO Clips was written from scratch for ARO. Other open projects were read for ideas only; no code was copied.

**Status: deployed; waiting for `ARO_CLIPS=on`.** The sandbox image with the models is built and on the sandbox
endpoint, the engines are in the database and the functions are deployed. A live run on 2026-12-15 (a 20-second video
with no speech) took 11 s to find the moment and 30 s to make a 1080 × 1920 short, for 25 credits. Until `ARO_CLIPS` is
on, chat never offers clips and Make shorts answers "ARO Clips is not available right now" before anything is charged.

A second live run the same day used a 35-second narrated video (an ARO Video with a 23-second English voice-over and a
music bed under it), asking for 2 shorts of about 15 seconds with captions:

- Listening and choosing took 97 s. Whisper heard all 72 words of the script (only the commas were dropped) and found
  the language (`en`). ARO 1.5 chose the moment (`picked_by: aro`): 0:00 to 0:12.5, "Power Cuts Hurt Small Shops".
- The short took 23 s: 1080 × 1920, 12.5 s, word-by-word captions, sound at -14.0 LUFS (true peak -2.1 dB).
- The second short was not made: the speech ends at 0:23, and what was left after the first pick was too short for
  another one. That job ended with "The video only had room for 1 clip" and cost nothing (25 credits in all, not 30).

Not checked live yet: framing on faces (ARO Video has no people in it, so `framed_on_faces` was 0) and a long
upload of several minutes. Both need a real video from a user.

## What people can do

- **Video Studio → Make shorts** (app and web): choose a video from the Library or upload one, then choose how many
  shorts (1 to 4), about how long each is (15, 30, 45 or 60 seconds), captions on or off, and optionally what to look
  for ("the funny parts", "tips about money"). The plan starts at once.
- **Library**: every uploaded video has a **Make shorts** button that opens the same screen with that video chosen.
- **Chat**: "make 3 shorts from my podcast", "cut my livestream into TikToks", "two 45-second clips from my interview
  video without captions". Chat uses the newest video the user uploaded and shows a plan to approve (it costs credits
  and might not be the video they meant). With no uploaded video, chat says how to add one.

Only videos the user uploaded can be cut. ARO's own videos (films, animations) and earlier shorts are not offered.

## Limits

| | |
|---|---|
| Source video | Up to **50 MB** (the storage upload limit, see below) and **60 minutes** |
| Shorts per request | 1 to 4 (a plan has at most 5 steps: finding the moments, then one step per short) |
| Length of a short | 15 to 60 seconds asked; each short ends on a whole sentence, so it can run a little shorter or longer |
| Output | 1080 × 1920 H.264 MP4, AAC audio at -14 LUFS, up to 30 fps, with a poster frame |

**The 50 MB limit is a Supabase project setting** (Storage → Settings → upload file size limit, and the `aro-assets`
bucket's own limit). A 10-minute 1080p phone video is usually larger than that, so users must trim or re-export long
videos until the limit is raised. Raising it above 50 MB may need a paid Supabase plan. This is the owner's decision;
the code reads the limit from one constant in each place (`MAX_FILE_BYTES` in `aro-assets/handler.ts`, `MAX_VIDEO` in
the web page, `maxShortsSourceBytes` in the app).

## How it works

```
Plan: [video.clips: find the moments] ──▶ [video.clip #1] [video.clip #2] … (each after the first)
```

All the jobs of one request share a key; what the first job finds is stored at
`<user>/clips/<key>/analysis.json` in the user's own folder.

1. **Scan** (`video.clips`, sandbox mode `clips_scan`). The video is read in windows of 240 seconds that overlap by 4
   seconds, three windows at a time (the first one alone, to learn the length). For each window, FFmpeg reads the
   video straight from a short-lived signed link (HTTPS only) and, in one pass, measures shot changes, takes two small
   frames a second and makes 16 kHz mono audio. Then, as an unprivileged user:
   - **faster-whisper** (Whisper small, int8, on the CPU) writes down every word with its time and finds the language;
   - **YuNet** finds the faces in each frame;
   - the loudness of each second is measured.
2. **Pick.** The windows are merged (each word, shot change and face once), split into sentences, and the moments are
   chosen. When ARO's text model is reachable it reads the timed transcript and suggests moments with a title and a
   reason; its answer is checked: times must be inside the video, each moment is stretched or trimmed to whole
   sentences and to the asked length, overlaps are dropped, and any missing moments come from the rules. The rules alone
   (used when no model answers) prefer stretches that open with a hook (a question, a number, "here is…"), are full of
   speech and avoid filler; a video with no speech gets its liveliest stretches, starting on shot changes. The scan
   files are deleted and the analysis and a readable transcript (the picks first, then every sentence with its time)
   are saved.
3. **Cut** (`video.clip`, sandbox mode `clips_cut`), one job per short:
   - **Framing**: one fixed 9:16 window per shot, centred on the speaker's face (the middle of the largest face seen in
     that shot). A shot is shown whole over a blurred copy of itself instead when no face is seen in most of it, when
     two people far apart are talking, when the face leaves the window too often, or when the video is already vertical.
   - **Captions**: up to 3 words (18 characters) at a time in the lower third, the word being said highlighted in ARO
     green; Chinese, Japanese, Thai and similar scripts are joined without spaces.
   - **Sound**: evened out to -14 LUFS (two-pass loudness normalisation) with peaks under -1.5 dBTP.
   - The MP4 and its poster are uploaded to the user's `videos/` folder and saved to the Library with where they came
     from (source video, start and end times, shots, captions).

A short whose moment wasn't found (a 70-second video only has room for one or two) or that keeps failing ends with a
clear message and costs nothing.

## Languages

Whisper recognises about 99 languages. It is most accurate in widely spoken languages and weaker in many others,
including several African languages, so the screens tell users to check the captions before they post. The user can
name the spoken language (an ISO 639-1 code such as `en`, `ha`, `fr`) through the engine input; otherwise Whisper finds
it. ARO does not claim caption accuracy for any language that has not been tested; the end-to-end test so far is in
English.

## Credits and cost

| Step | Credits | What it costs ARO (estimate, CPU sandbox) |
|---|---|---|
| Find the moments | 20 | about $0.02 for a 10-minute video (more for longer ones) plus one text-model call |
| Each short | 5 | under $0.005 |

Credits are reserved when the plan starts and returned for any step that fails. See `docs/COSTS.md`.

## Privacy

The source video stays in the user's own storage folder; the sandbox reads it through a link that expires after an
hour. The only part of the video that goes anywhere else is the transcript text, sent to the text model that picks the
moments (the same models that answer in chat). The per-window scan files are deleted after the pick.

## Switching it on

Each of these needs the owner's go-ahead (some cost money):

1. Rebuild the sandbox image (`.github/workflows/sandbox-image.yml`), which now installs faster-whisper, OpenCV and the
   checked model files and runs the ARO Clips self-test.
2. Point the sandbox endpoint at the new handler commit and image (`infra/runpod/backup/sandbox_env.py`; the update
   replaces the whole environment map).
3. Apply the migration `supabase/migrations/20270104000000_aro_clips_engine.sql` (the two engines and their prices).
4. Deploy `aro-jobs` and `ai-router`.
5. Set `ARO_CLIPS=on` in the Supabase function secrets (`SANDBOX_URL` must already be set).
6. Run one paid live test with a short video.

An older sandbox image still works: the first scan installs the packages and the checked model files on the worker,
which makes that job a few minutes slower.

## Licences

| Part | Licence |
|---|---|
| faster-whisper 1.2.1 (SYSTRAN) | MIT |
| Whisper small weights (OpenAI), CTranslate2 conversion `Systran/faster-whisper-small` at a pinned revision | MIT |
| OpenCV (`opencv-python-headless` 4.14.0.94) | Apache-2.0 |
| YuNet face detector (`opencv/face_detection_yunet`, pinned revision) | MIT |
| FFmpeg, libass, Noto Sans (already in the sandbox image) | as listed for ARO Video |

Every model file is downloaded at a pinned revision and checked by SHA-256 (`infra/sandbox/image/fetch_clips.py` and
`CLIPS_FILES` in `infra/sandbox/handler.py`, which a test keeps identical). Details are in `THIRD_PARTY_NOTICES.md`.

## Code and tests

| Where | What |
|---|---|
| `infra/sandbox/handler.py` (Clips section) | `clips_scan`, `clips_cut`, framing, captions, loudness |
| `supabase/functions/_shared/clips.ts` | settings, windows, merging, sentences, picks, the plan, chat intent |
| `supabase/functions/aro-jobs/clips_engine.ts` | the two engines |
| `supabase/functions/aro-jobs/handler.ts` | `kit_submit` with `kit: 'clips'` |
| `supabase/functions/ai-router/handler.ts` | chat routing |
| `apps/web/src/app/video-studio/shorts/page.tsx`, `apps/mobile/lib/presentation/screens/shorts_screen.dart` | Make shorts screens |
| `infra/sandbox/tests/test_clips.py` | framing, filters, captions, a real cut with FFmpeg, the model table |
| `supabase/functions/tests/clips_test.ts` | picks, plans, the full flow on the real migrations, chat and `kit_submit` |
| `apps/mobile/test/shorts_test.dart` | the app screen |

## Seeing the output

Files in Storage are private, so live-test results are fetched through `aro-preview`. Whoever has database access
creates a ticket for one file of the `aro-live-test` user
(`insert into aro_preview_tickets (path) values ('aro-live-test/videos/<file>') returning id`), then opens
`/functions/v1/aro-preview?t=<id>`. A ticket works once and only for 10 minutes, and it opens a 2-minute signed link.
Other users' files can never be ticketed (the table refuses any path outside `aro-live-test/`).
