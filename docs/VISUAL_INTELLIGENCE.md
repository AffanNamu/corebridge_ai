# ARO Vision: working on real things, and remembering the work

Show ARO a circuit board, a machine or an instrument. It points at the parts on the photo, gives one safe test at a time,
compares your readings with the specification, and goes on another day where the work stopped.

**ARO remembers the work, not only the conversation.**

## 1. What was there before (audit)

| Needed | Already in ARO | What was done |
|---|---|---|
| Reading pictures with any model | ARO Vision Gateway (`_shared/vision/`): checks, structured report, zoom, saved reports | Reused for every photo. No second vision path |
| Skills | Registry (`_shared/registry/`) | 15 visual skills added there. No second registry |
| Files | Library assets and private storage (`aro_asset_save`) | Photos and reports are Library assets |
| Projects | `aro_projects` | A visual project always belongs to one |
| Memory | `aro_memory` (facts about the person, opt-in), Discuss, conversation summaries | Left alone. The work's memory is separate because it needs units, sources and status, which facts about a person don't |
| Model choice, limits, usage, costs, safety | `ai-router` pipeline, `_shared/llm`, entitlements | Reused; usage is counted on the same plan |
| Word and PDF | `_shared/office/`, `export-artifact` | Word writer reused. The PDF writer gained pictures and an embedded font |
| Studios, chat buttons | Studio catalogue, `studio_hint.ts` | ARO Vision added as a Studio; the chat can offer "Continue: NAME" |

## 2. Map of the parts

```
App  screens/{vision,live}_screen.dart, services/live_{talk,voice}.dart, widgets/visual/{camera_eye,annotated_photo,visual_memory,answer_parts}.dart, network/visual_client.dart
Web  app/vision/page.tsx, components/visual/*, lib/{visual,live}.ts
          │  one request per message, answered in pieces (server-sent events)
          ▼
aro-visual/handler.ts ── looks ──► _shared/vision/ (gateway) ──► the model that can see
          │ _shared/visual/
          │   marks.ts    parts of a photo, positions, photo quality
          │   skills.ts   which of the 15 skills this message needs
          │   safety.ts   dangers, cautions, steps that are never given
          │   turn.ts     the prompt, reading the reply, checking every claim in it
          │   live.ts     ARO Live: just talk, or work that belongs in a project
          │   play.ts     where in an answer each part is named (Play mode)
          │   measure.ts  numbers, units, tolerances, in range or not
          │   records.ts  memory: state, summary, "let's continue"
          │   report.ts   PDF, Word, text
          ▼
Postgres (functions only the server may call): aro_visual_projects, _images, _annotations, _records, _turns
ai-router ── recall.ts ──► finds the visual project a normal chat message is about
```

## 3. How it works

**One message.** The photo is checked, stripped of place and time, read by the gateway and stored. The model that answers
gets the project's *state* (not the whole conversation): equipment, specifications, readings, causes, last test, next step,
and the numbered parts of the newest photo. It answers in short lines. Code, not the model, then decides what is kept.

**Guesses never become facts.**
- Every entry says where it comes from: *you said*, *read from a meter in a photo*, *from a document*, *seen in a photo*,
  *ARO's idea*. The database refuses a confirmed finding or a reading that rests only on ARO's idea.
- A reading is kept only when its number is in the user's words or on an instrument's display in the photo. In the second
  case the user is asked to check it.
- A finding needs evidence that exists (`[M2]`, `[T1]`). Otherwise it is saved as not confirmed.
- "In range", "too low" and "too high" are computed, never asked from a model. A typical value is labelled as typical.
- When a new reading differs from an old one, both are kept.

**Positions.** Marks are stored in thousandths of the upright photo, so they stay right when the picture is resized, zoomed or
turned. For a closer look only that part is sent, and the marks are moved back to the whole photo.

**Close-ups and Play mode.** Under each of ARO's answers the photo is cut into close-ups of the parts that answer names. **Play**
reads the answer aloud (ARO Voice); while it speaks, the photo moves to each part as it is named and frames it. Tap a close-up
to open the part on the whole photo. `play.ts` finds the parts from the finished text (at most 6), so it uses no model
and costs nothing; the picture is cut on the device. The moment of each part is worked out from its place in the text, so it can be a second or so early or late.
Your own longer messages can be read aloud too.

**Safety.** Mains, high voltage, microwave and picture-tube equipment, gas, big batteries, hot, moving and chemical dangers are
recognised in the message, the photo's report and the equipment. The project then keeps a caution, steps that need live
mains contact are removed whatever the model says, and the user is sent to a qualified person. Medical devices get a
"not for patients until checked" note. ARO gives no diagnosis.

**Continue.** "Let's continue" is answered from the records without a model call: the problem, the last readings, the likely
cause, what was done last and what is next.

**Live camera.** A call, not a form: it is ARO Live (below) with the video on. One tap, and ARO looks, says what it sees, asks
one question and listens. Nothing has to be typed. The app has the light, pinch to zoom and tap to focus. The video button
turns the camera itself off, and so does leaving the app, the page or the tab.

**The user's control.** View, correct and delete photos, marks, readings and every other entry; mark as solved; archive; download
everything as JSON; delete the project with its photos.

**ARO Live: talking, with or without the camera.** A simple screen with three buttons: microphone, video, end. It opens from
the chat, from ARO Vision, and inside a project. A small keyboard button is there for loud places.
- The device listens (its own speech recognition) and speaks (its own voice), so an answer starts at once. ARO Voice sounds
  better but can take 20 to 40 seconds to wake up.
- The user can talk at any time, as in a call: see "Talking over ARO".
- When the camera goes on, ARO speaks first (`first` with `watching`), in the device's language if nobody has spoken yet.
- With the video on, one still picture goes with everything the user says. ARO also speaks by itself when the picture
  clearly changes and is still again: the device compares a 32 x 24 brightness copy twice a second, and sends at most 20
  pictures, not more often than every 12 seconds. The video itself never leaves the device.
- A look nobody asked for is never stored. Inside a project it knows the project's summary, and only reads it.
- ARO's own looks count like questions (100 a day, fewer or more on some plans). They stop when 3 are left, so the last ones
  are for the user's questions.
- It ends a sentence after 0.95 seconds of silence, 0.65 after a finished one ("?"), 1.9 after a word like "and" or "because".
  Who goes on talking while ARO thinks is not cut off: the words are added to the question.
- One request per sentence (`live` in `aro-visual`). The model's first line says what this is: `TALK`, `WORK <field>` or
  `QUIET`. Just talk is answered and not stored. Real work (repairing, measuring, designing) becomes a project in the right
  field, the screen shows "ARO Vision · Electronics", and closing opens it there. Dangerous work always becomes a project,
  without asking the model, because the safety rules live there.
- In a project the whole answer is checked before it is spoken, with the safety warnings of the next step. So that nobody
  waits in silence, ARO first says "Okay, let me look at that" (`moment`; in English, Pidgin, French, Spanish and Portuguese).

**Quick answers** (`_shared/llm/talk_stream.ts`, also used by Live Practice).
- The hosted model answers first, with and without the camera. ARO 1.5's own GPU sleeps when nobody uses it and needs up to
  two minutes to wake up: on 22 December 2026 a question without the camera waited 70 seconds for it and got no answer.
  It stays the last choice.
- A model that says nothing for 7 seconds (11 with a picture) is left for the next try, and the app waits at most 30 seconds
  (90 for work in a project). Then ARO says aloud that it could not answer. "Thinking" can't stay for ever.
- Whole sentences are spoken as they arrive. The instructions ask for a very short first one.
- The hosted model's stream often breaks off with an error after its last word. Then nothing is lost. In the middle of a
  sentence the rest is asked for once.
- Checks run side by side. `ready` warms them and the connection when the screen opens, and the picture is taken in the pause.

**Talking over ARO** (`services/talk_over.dart`, `lib/talk-over.ts`; both pass `test/fixtures/talk_over.json`).
- The microphone stays on while ARO thinks and speaks. When the user talks, ARO stops at once, listens until they have
  finished, and answers that. It remembers how far it came.
- The device also hears ARO from the loudspeaker. ARO knows its own text: words that follow it, also a little misheard, are its
  echo. "Yeah" and "mm-hmm" don't stop it. One word like "stop", "wait" or "abeg" does. After "stop" alone it only listens.
- Two or three strange words may be a mistake: ARO is quiet for 0.8 seconds, then goes on with the same sentence or listens.
  After two such mistakes the microphone rests while ARO speaks, for the rest of that talk; a tap still interrupts.
- A device writes down speech in one language. When ARO speaks another one, the microphone rests while it speaks.
- Headphones work best: then there is no echo.

## 4. Status of every part

*Tested here* means automated tests with real database migrations and the real server code, but a scripted model. The live
model, a real phone and real users are a different test.

| Part | Status |
|---|---|
| Photos: upload, camera, up to 4 a message | Implemented, tested here |
| Marks on photos: boxes, points, highlights, labels, numbers, confidence | Implemented, tested here. How exact the live model is on real boards: not measured |
| Arrows | Partially implemented: kept as arrows, but shown as a round mark on the part |
| Pointing at a part, naming it, looking closer | Implemented, tested here |
| Comparing two photos, side by side | Implemented, tested here. Laying one photo over the other: planned |
| Live camera as a call, website | Implemented, tested in Chromium with a simulated camera, microphone and voice |
| Live camera as a call, app (speaks first, zoom, light, focus, switch) | Implemented, not fully verified: tested with a stand-in camera and voice, not yet on a real phone |
| Looking by itself on a change | Implemented, not fully verified: website tested with a video, app logic tested, not yet on a real phone |
| Troubleshooting steps, specifications, readings, verdicts | Implemented, tested here |
| Safety rules | Implemented, tested here with fixed examples. They reduce risk; they can't replace a qualified person |
| Continue where the work stopped, in ARO Vision and from the normal chat | Implemented, tested here |
| Correct, delete, archive, export; one user can't see another's work | Implemented, tested here |
| Reports as PDF, Word and text, with marked photos | Implemented; PDF and Word were opened and looked at. The text report can be edited in the Library; the Word file in Word |
| Reading an instrument's display | Implemented, not fully verified with real photos |
| Using a datasheet or service manual | Partially implemented: the user gives the value and ARO keeps it as their word. ARO doesn't search the manual itself: planned |
| 15 skills | Implemented as preview skills in the registry |
| Close-ups of the parts in an answer | Implemented, tested here |
| Play mode: the answer read aloud, the photo following | Implemented, tested here with a stand-in voice; not yet with the live voice or on a real phone. Only in ARO Voice's languages: not Hausa, Yoruba, Igbo, Swahili or Arabic yet |
| ARO Live: talk by voice, with or without video, going over into a project | Implemented in the app and on the website, tested here with stand-ins for voice, microphone and models; not yet with a real account on a real phone |
| ARO Live languages | Those the phone or browser can hear and speak. Without a voice for the language ARO writes the answer and says so |
| Voice input for writing | The normal dictation button |
| Measuring voltage, current, temperature or size from a photo | Not supported, on purpose |
| Diagnosis of people | Not supported, on purpose |

## 5. Costs

- A photo is made smaller on the device (1568 pixels at most; live pictures 1280 x 720 in the app).
- The same photo and question is not looked at twice. "Continue", corrections, marks, lists and reports use no model.
- ARO 1.5 answers simple turns. A stronger model is used only for photos, dangers and longer troubleshooting.
- Reading one picture cost about $0.001 to $0.002 in the live gateway test (`docs/VISION_GATEWAY.md`).
- ARO Live: one model call per sentence. With a picture that is about the price of reading one picture; the voice is free.
  ARO's own looks cost the same: a call with the video on can have 21 of them, so about $0.02 to $0.04 at most.

## 6. Deploying

1. Apply `supabase/migrations/20270119000000_aro_visual_projects.sql` (only adds tables and functions).
2. Deploy `aro-visual` and `ai-router`, and the other functions that bundle the changed gateway or registry: `aro-agent`,
   `aro-studio`, `aro-jobs`, `aro-github`. For Play mode, also `aro-voice` (it says "1.2 volts" for "1.2 V").
3. Nothing to set: no new secret, no new GPU.
4. Check: a signed-out call to `aro-visual` answers 401; then one photo and one "let's continue" with a test account.

**Live since 22 December 2026** (steps 1 and 2; signed-out calls answer 401). The hosted model was then asked directly with
ARO Live's real instructions and a small picture of a drawn circuit board. This did not go through sign-in or the function:

| Said | Answer | Time | Cost |
|---|---|---|---|
| "What do you think of this? What is it used for?" | `TALK en`, and a right, careful answer in three spoken sentences | 2.4 s | $0.0008 |
| "this one is not coming on again when I plug it, I want to make it work" | `WORK electronics en` | 1.3 s | $0.0004 |

Without these steps the app and website say that ARO Vision is not switched on yet. To take it back: remove the function; the tables
can stay.

## 7. Limits

- Small, long and thin or blurry photos give less exact marks. ARO asks for a better photo when it notices.
- Place and time are removed from JPEG photos only. The website redraws every picture, which removes them from all.
- The words that recognise dangers are mostly English. The answering model is also told the rules in every language.
- The report font covers Latin, Greek and Cyrillic letters. For Arabic, Adlam and others the
  user is told that the PDF lacks letters and to use the Word file.

- Talking over ARO is tested with written examples and stand-ins, not yet with the loudspeaker and microphone of a real phone.
- ARO Live sees still pictures, not movement. The normal limit of messages a minute counts for talking too.
- Firefox can't listen: ARO Live then has a field to type in, and still speaks.

Tests: `supabase/functions/tests/visual_test.ts`, `vision_core_test.ts`, `talk_stream_test.ts`, `talk_over_test.ts`, `apps/mobile/test/vision_test.dart`, `live_talk_test.dart`, `talk_over_test.dart`.
