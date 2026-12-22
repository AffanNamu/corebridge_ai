# ARO Voice 1.0: read aloud and voice-overs

ARO Voice turns text into natural speech. It does three things:

- **Read aloud.** Chat answers and documents have a speaker button in the app and on the web. ARO reads the answer in
  a voice that matches its language.
- **Voice-overs in ARO Video.** Ask for narration ("…with a voice-over", "narrated", "with a calm female voice") and
  ARO writes a script that fits the video's length, speaks it and mixes it into the MP4.
- **Voice-overs in ARO Animation.** Blender animations get the same voice-over when the request asks for one.

Every clip ARO Voice makes carries an inaudible **AudioSeal watermark** that marks it as AI-made by ARO. ARO Voice only
reads text. It does not clone voices, and it cannot copy a real person's voice.

The voices of the characters in Live Practice are made on the phone instead (`docs/LIVE_CONVERSATIONS.md`, section 4a).

## Languages

ARO Voice has 49 voices in 9 language variants:

- English (US and UK)
- Spanish
- French
- Hindi
- Italian
- Portuguese (Brazil)
- Mandarin Chinese

Japanese is left out because its dictionary would add 700 MB to the image.

The language is detected from the text (`speechLanguage` in `_shared/voice.ts`).

ARO Voice does not speak Hausa, Yoruba, Igbo, Swahili or Arabic yet. Text in those languages gets a clear "ARO Voice
can't read this language yet" message (HTTP 422). It never reads them with an English voice, because the result would
be gibberish and a bad experience for exactly the users ARO serves first. Phase 2 plans those voices on a GPU model;
see "Next" below.

## How it works

```
app / web ── aro-voice (speak/status) ──┐
                                        ├── sandbox (mode "speech")
aro-jobs (video / animation) ───────────┘     Kokoro-82M (ONNX, CPU) → AudioSeal mark → AAC → Storage
```

### The speech engine

The speech engine is `infra/sandbox/handler.py`, in the "Voice" section.

- **Model.** Kokoro-82M v1.0 as ONNX, running on the sandbox's CPUs with onnxruntime. There is no PyTorch in the image.
  It speaks 2 to 3 times faster than real time on 4 vCPUs.
- **Text to sounds (phonemes).**
  - English uses misaki: a pronunciation dictionary and spaCy, with eSpeak NG for unknown words.
  - Chinese uses misaki's ZH front end (jieba and pypinyin).
  - The other languages use eSpeak NG.
- **Sentences.** The text is split into sentences, and Kokoro's quiet start and end are trimmed from each one. The
  sentences are joined with 0.3 s gaps.
- **Watermark.** AudioSeal (Meta, MIT) adds a 16-bit ARO mark to every clip.
  - The generator and detector were exported to ONNX at image build time (`image/export_watermark.py`). They run on
    3-second windows at 16 kHz.
  - The detector reports a score from 0 to 1 and how many of the 16 bits match. "ARO-made" means a score of at least
    0.5 with at least 13 of 16 bits matching.
  - Measured results:
    - Marked clips score 0.98 to 0.9999 with 16/16 bits, even after AAC at 64 kbit/s.
    - Unmarked speech and tones score at most 0.13.
  - `speech_job` checks the mark on the encoded file before uploading it.

### Model files

- Model files are fetched at image build time from pinned revisions, and every file is checked against its sha256
  (`image/fetch_voice.py`).
- The voice layer is about 425 MB. It also includes spaCy's small English model and eSpeak NG.

### Read aloud

Read aloud is handled by `supabase/functions/aro-voice`.

- **`speak { text }`**
  - The text is cleaned for speech (`speechText`): code blocks, links, tables and Markdown symbols are skipped.
  - With an English voice, units and signs are said as words (`unitsAloud`): "1.2 V" is "1.2 volts", "±5%" is "plus or minus 5
    percent".
  - The text is cut at 6,000 characters, at a sentence end where possible.
  - The voice is chosen by language (or the user's pick).
  - If the clip is not ready within 25 s, the answer is `{state: 'running', job, key}`. The client then calls `status`
    until the clip is ready. A cold worker takes about 20 to 40 s the first time.
- **Caching.** Clips are cached per user at `<uid>/voice/<sha256(voice|speed|text)>.m4a`.
  - Playing the same answer again is instant and costs nothing.
  - Only new clips count against the user's request limits.
- **`check { storage_path }`** (admins only) runs the watermark detector on any audio or video in Storage.
- **Clients:**
  - App: `lib/core/network/voice_client.dart` and `lib/presentation/widgets/read_aloud.dart`. It plays the m4a through
    `video_player`, which the app already uses.
  - Web: `src/components/ReadAloud.tsx`, using an HTML `<audio>` element.
  - ARO Vision's **Play** button uses the same voice and moves the photo along with it (`docs/VISUAL_INTELLIGENCE.md`).
  - Only one answer plays at a time.
  - The button is hidden while ARO Voice is off.

### Voice-overs in videos

The voice-over code is in `aro-jobs/video_engine.ts` and `aro-jobs/animation_engine.ts`.

- **Choosing the voice.** `voicePlan` decides whether the request wants a voice-over, and picks a voice from the
  language and hints such as "male", "British" or "calm".
- **The script** comes from the first of these that exists:
  - the user's own script (in quotes, or after "say:"/"narration:");
  - otherwise the script the director wrote with the storyboard;
  - otherwise the on-screen text.

  Numbers the user never gave are removed, because ARO must not invent prices or statistics. The script is then fitted
  to a word budget (`wordBudget`: about 2.3 words a second, or 3.8 characters a second for Chinese).
- **Fitting the speech to the video.** The sandbox speaks the script and fits it into the video:
  - It reads up to 1.3× faster if needed.
  - If that is not enough, it drops whole sentences from the end.
  - As a last resort, it fades out the end.
- **Mixing.** The speech starts 0.3 s in and is padded or trimmed to exactly the video's length. It is mixed in as AAC
  at 128 kbit/s before the automatic compression step.
- **Errors.** A voice-over error never fails the video. The video is saved without sound, and the error goes into the
  notes.
- **Results.**
  - The video's `meta.voiceover` records the voice, language, text and timing facts.
  - The app and web show "Voice-over: Heart, English (US) · watermarked as AI-made" under the player.
  - A remake in another shape keeps the same voice.

## Costs

Speech runs on the same RunPod CPU sandbox endpoint as code runs and renders, so it is cheap but not free. That
endpoint has 4 vCPUs at about $0.036 to $0.05 per vCPU-hour, which is about $0.15 to $0.20 per hour.

| Clip | Worker time (measured RTF 0.3–0.6) | Cost |
|---|---|---|
| A 30-second answer | 10–20 s | ~$0.0005–0.001 |
| A 2-minute document section | 40–75 s | ~$0.002–0.004 |
| A voice-over for a 10-second video | 3–6 s, plus mixing | <$0.001 |

- Cold starts add worker time. The endpoint scales to zero, so there is never an always-on bill.
- Cached replays cost nothing.

## Licences

All the parts below are free for commercial use.

| Part | Licence | Where it runs |
|---|---|---|
| Kokoro-82M (hexgrad), ONNX export by onnx-community | Apache-2.0 | ARO's servers |
| misaki (hexgrad) | Apache-2.0 | ARO's servers |
| spaCy + en_core_web_sm | MIT | ARO's servers |
| AudioSeal code and weights (Meta) | MIT | ARO's servers |
| onnxruntime | MIT | ARO's servers |
| jieba, pypinyin, cn2an, ordered-set | MIT | ARO's servers |
| num2words | LGPL-2.1 | ARO's servers |
| eSpeak NG (through espeakng-loader and phonemizer-fork) | GPL-3.0 | ARO's servers only |

**The GPL-3 note.** eSpeak NG and its Python wrappers are GPL-3. They run only inside ARO's server-side sandbox image,
never in the app or website that users download. Running GPL software on your own servers does not oblige you to
publish your code; distributing it would. If the image itself is ever given to others (for example, as a public
Docker image), its source must be offered with it. The image's OCI label lists the licences.

Generated audio has no licence restrictions from these parts. It is the user's, subject to ARO AI's terms.

`THIRD_PARTY_NOTICES.md` has the attributions.

## Turning it on

1. **Point the sandbox endpoint at the new image.** Set the sandbox endpoint (aro-sandbox-cpu) to the image built from
   this commit by the "Sandbox image" workflow, together with its handler. This needs a RunPod balance, and the switch
   must be agreed first.
2. **Set the secret.** Set `ARO_VOICE=on` in Supabase secrets. `SANDBOX_URL` must already be set.
3. **Deploy the functions.** Deploy `ai-router`, `aro-jobs` and the new `aro-voice` function with `--no-verify-jwt`.
   The functions check the Firebase token themselves.
4. **Check it works.**
   - Ask for "a 10-second video about our new coffee shop, with a voice-over".
   - Press the speaker on a chat answer.
   - As an admin, call `aro-voice check` on the saved video's storage path. It should return `"aro": true`.

To switch it off, remove `ARO_VOICE`. The buttons disappear, and video plans stop offering voice-overs.

Privacy: the text that is read aloud is sent to ARO's own sandbox, not to a third party. The clips are stored in the
user's own Storage folder. Add a line about voice clips to the privacy policy when the lawyer reviews it.

## Next (phase 2)

- Voices for Hausa, Swahili and Arabic, and voice cloning with consent checks. This needs a GPU model (VoxCPM2 or
  similar), a consent recording flow and cloning safeguards.
- Music and sound effects under voice-overs.
- A Nigerian Pidgin voice of its own: the data and its licence are in [PIDGIN.md](PIDGIN.md). Until then Kokoro's English voice reads it.

Who speaks (woman or man) and a British accent are chosen in Settings → Language and voice.
