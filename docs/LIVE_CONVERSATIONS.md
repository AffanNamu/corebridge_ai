# ARO Live Practice: a real conversation before the real one

A person practises an interview, a pitch, a defence or any other conversation **by voice**, with an AI-made person on a
video-call screen who listens, reacts and asks further. Afterwards they see which answers were strong, which were not, and
can have the difficult questions again.

**Status.** Built, and the server is live since 2026-12-22. The app and the website are tested with stand-ins for the language
model, the microphone and the voice; the real instructions are tested with the real hosted model (sections 7 and 8). Not done
yet: a whole conversation by a signed-in person on a real phone (section 10). Until then no phase counts as finished.

## 1. What was there before (audit)

| Needed | Already in ARO | What was done |
|---|---|---|
| Speech to text, text to speech | The phone's and browser's own services, used by ARO Live | Reused (`live_voice.dart`, `voice_input_service.dart`, Web Speech). A chosen voice, word timing and a language were added |
| Models, limits, credits, costs | `_shared/llm`, `cost.ts`, `entitlements.ts`; the model order of ARO Vision | Reused. The order moved to `_shared/aro_thinkers.ts` so both use one copy. No second router |
| Preparation | Chats, uploads with text extraction | A chat, notes or documents become a short brief that the user can correct |
| Entry from the chat | Studio cards (`studio_hint.ts`), the + menu | A card "Practise it live" and a line in the + menu |
| Projects | `aro_projects` | A session can belong to a project (`project_id`) |
| Avatars | Nothing | New: avatar packs (section 4) |

## 2. Map of the parts

```
App   screens/practice_{screen,meeting_screen}.dart, widgets/practice/*, core/services/practice_talk.dart, core/avatar/*
Web   app/practice/page.tsx, components/practice/*, lib/practice.ts, lib/conversation/*
          │  text only; an answer comes back in pieces while it is written (server-sent events)
          ▼
aro-practice/handler.ts
          │ _shared/practice/
          │   scenarios.ts  13 scenarios, 3 levels, 9 manners, 6 characters: data, not code
          │   prepare.ts    a chat, notes, documents → a brief
          │   partner.ts    what the character is told for each answer; cleaning what it says
          │   session.ts    the set-up, checked; what was asked; how long people spoke
          │   feedback.ts   the evaluation, and what of it is kept
          ▼
Postgres (functions only the server may call): aro_practice_sessions, aro_practice_turns
```

**Adding a scenario** is one entry in `scenarios.ts`: aim, character, topics, what is judged, when it ends. The app and the
website read the list from the server, so they need no new version.

## 3. The conversation

- **Turns.** An answer ends after 1.2 s of silence, 0.9 s after a finished sentence, or 2.4 s when it stops at a word like
  "and" or "because" (known in English, French, Spanish, Portuguese, German and Hausa). A tap on *Done* ends it at once.
- **Talking over the character.** The microphone stays on while the character thinks and speaks. When the user talks, the
  character is quiet at once and hears them out; "wait" alone only makes it quiet. Going on after an answer was sent takes the
  answer back. The button does the same with a tap.
- **Interruption.** Only the words that were heard stay in the conversation, on the screen and on the server.
- **Its own voice in the microphone** is told apart by the words, as in ARO Live (`talk_over.dart`, `talk-over.ts`). Two strange
  words can be a mistake of the phone: the character stops for 0.8 s, and says the sentence again when nobody goes on. After
  two such mistakes the microphone is off while it speaks, and the button says *Interrupt*. Headphones work best.
- **Voice.** Who is on the screen decides whether it is a woman's or a man's voice. The accent is the user's choice (African,
  Asian, or a country), before and during the call; it is used from the next sentence on. The first time, the voice and the
  language chosen in ARO's settings pick the character and the language, Pidgin included. With ARO's own
  voices (section 4a) there are four real accents and a voice for every person; without them accents depend on the voices the
  phone or browser has (`docs/PIDGIN.md`).
- **The end.** Models like to say goodbye after a few short answers. The character may only end the call when three quarters of
  the planned time are over or the user wants to stop (`mayEnd` in `_shared/practice/partner.ts`).
- **Silence.** After 16 s the character helps once. After 90 s more the call pauses. A pause doesn't count as time, and
  leaving the app pauses too.
- **Questions follow the answers.** The model gets the brief, the last 40 turns and the questions asked before. *With my
  preparation* uses the prepared material in no fixed order; *Surprise me* asks what they don't expect.
- **Nothing is lost** when the connection breaks: the same turn is sent again with the same number and is saved once.
- **No voice or no speech recognition for a language:** the words are shown for reading, and answers can be typed. The
  screen says so. Which languages a phone can speak and understand depends on the phone.

## 4. The avatar

A pack is one picture file (about 400 kB) and one mesh file (about 500 kB, a quarter of that when sent compressed). The
picture holds the portrait and pieces of 25 more pictures of the same face: 21 mouths, a smile, closed eyes, raised and
lowered brows. The mesh has some 2,000 points and, for each movement (the mouths, smile, brows, eyes, turning, nodding, breath ...), how
far every point moves. The device's own graphics chip moves the portrait to the right place and fades the right pieces in:
real lips, teeth and eyelids instead of a stretched photograph. **No video is generated and no server draws anything**, so
the picture costs nothing per minute.

- **How the pictures were made:** once, on a normal computer, with LivePortrait (`scripts/avatars/README.md`). Only for these
  seven AI-made people: Lena, Daniel, Grace, Victor, Clara, Ruth and Auwal.
- **Mouth:** the first version showed one picture for every sound, up to 12 a second. The owner saw what was wrong with that:
  the lips shook. People don't make a mouth for every sound; the jaw goes up and down softly with the syllables and the lips
  are already on their way to the next sound. So the movement is now **learned**: a small model (28,000 numbers, 75 kB, in the
  app and on the website) turns the sounds and their lengths into three movements, 25 times a second: how far the jaw is
  down, the lips from wide to round, and a smaller third one. The 21 mouths are a grid of the first two (7 x 3); the four
  around the present place are mixed, and between two moments the movement goes on in a soft curve. At m, b and p the lips are
  made to close, softly.
  The line between closed or nearly closed lips is a deeper, slightly purple shade of the person's own lips (`lip_shade` in
  `scripts/avatars/build.py`), not black: the owner found a black line too hard. The teeth come in as the gap opens.
- **How it was learned** (`scripts/voice/mouth_examples.py`, `mouth_train.py`): ARO's own voices said sentences with four
  accents, and Ditto (Apache-2.0, Ant Group), a large model that has seen many people talk, moved a face to them. These three
  movements hold 98 % of what its lips did. On sentences it never heard, the small model moves the jaw as the large one does
  (correlation 0.90; lips from wide to round 0.78, the third 0.75). It moves calmer than its teacher, who speaks to a public. No picture or recording of a real person was used by ARO.
- **Which sounds:** English is read by its sounds ("enough" ends with f), other languages letter by letter. The voice's own word
  events and an adapted speed give the time. With ARO's own voices nothing is guessed (section 4a).
- **Life:** eyes jump and the head follows; the eyes stay on the user while the head turns; blinks come every few seconds and
  with big looks; the head beats with long words; friendly words bring a smile, "unfortunately" a serious face; brows rise with a
  question; nodding, sometimes twice, while listening; breathing. With *reduce motion* switched on, the movements are much smaller.
- **Limits:** with the phone's or browser's voice the lips follow the words, not the sound itself, so they can be a little
  early or late, most in voices without word events. The head turns about 10° each way. Hands are not seen.
- **A 3D avatar later:** the conversation only knows `AvatarFigure` (app) and `AvatarRenderer` (web): load, draw a pose, close. A new
  kind of figure needs no change in the conversation.

The people are AI-made and don't exist (`scripts/avatars/README.md` has the source, licence and changes). The screen always
says **AI character**, and the character says so when asked. No avatar can be made from a user's photo.

## 4a. ARO's own voices and exact lips (app)

In the voice sheet of Live Practice, *ARO's own voices* is one download of 92 MB. After that the phone itself makes the
voice of the character in English and Pidgin: nothing is sent, and it costs nothing.

```
sentence → sounds with the accent (sounds.dart) → Kokoro-82M on the phone (aro_phone_voice) → the voice
                                                                 └→ the length of every sound → the lips (lips.dart)
```

- **Accents:** British, American, Nigerian and Indian. The accent is in the sounds, not in a filter: "name is Ruth" is
  `nˈAm ɪz ɹˈuːθ` in British, `nˈem iz ɹˈut` in Nigerian and `nˈeːm ɪz ɾˈuːt` in Indian English. British and American sounds
  come from misaki's dictionaries (176,000 words). The Nigerian and Indian ones are made from them by rules, with a list of
  Pidgin words and Nigerian names. Another chosen accent takes the nearest of the four.
- **Full vowels in the Nigerian accent:** Nigerians say the vowel that is written where British English has a weak one: "today"
  begins like "too", "moment" ends like "meant", "national" like "pal". The first listener from Nigeria heard "toh-day"; the
  rules were corrected (`_full` in `sounds.dart`), which changed 119 of 337 common words that were looked through.
- **People:** each of the seven has a voice of their own, mixed from Kokoro's voices, a little different for each accent.
- **Lips:** the model tells how long it made every sound, and the player tells which moment is being heard, Bluetooth delay
  included. A sound is heard 55 ms before the time the model gives (measured with `scripts/voice/timing.py`). The length and the
  loudness of every sound go to the mouth model of section 4: a loud vowel opens the mouth more than a quiet one.
- **Pace:** the people talk 12 % faster than the model does by itself, which sounded read aloud (about 200 words a minute within
  a sentence); for a beginner they keep the model's own pace. The browser's voice gets 10 %, the phone's own voice a little.
- **Speed:** the next sentences are made while one is spoken. A phone that needs longer to make a sentence than to speak it
  three times keeps the phone's own voice, as do Android 6 and languages other than English and Pidgin.
- **Checked on a computer:** a speech recogniser wrote down 24 sentences for each accent, spoken by six people. Wrong words:
  British 0 of 192, American 0, Indian 1, Nigerian 13 (mostly "Root" for "Ruth", which is how the accent says it). In
  six films of three people (two men, one woman) the lips touch, or all but touch, at all 30 sounds m, b and p, and the mouth
  turns round 3.3 to 4.4 times a second.
- **Limits:** one Nigerian listener finds the Nigerian accent normal but not yet perfect, no Indian speaker has judged the
  Indian one, and real phones haven't been measured. The website
  keeps the browser's voices.

## 5. The feedback

It holds a summary, each important question with the user's own words, what was good or missing and a better way, scores for
what the scenario judges, topics to study and the next practice.

- **Quotes are checked:** a quote that isn't in the transcript is removed.
- **Speaking behaviour is counted by code** (time before an answer, words a minute, long pauses), not guessed by a model.
- **Never judged:** accent, dialect, grammar mistakes, face, feelings, personality, honesty. The camera picture is only a
  mirror for the user; it is not sent and not analysed.
- **Next:** again, only the difficult questions, harder, with someone else, or back to the chat. The next session knows
  which questions were hard and what was advised.

## 6. Memory: chat, projects, progress

**The chat remembers.** "My interview is tomorrow, what should I improve?" in a normal chat finds the last practice of that
conversation and answers from its feedback: what was strong, which questions were hard, what to say better. A button under the
answer starts a new practice with the difficult questions, or opens the feedback.

- `_shared/practice/recall.ts` decides with rules, without a model call: the kind of conversation, the subject ("an interview
  as a nurse" is not the one for site engineer), words from its name, and how recent it is (60 days). After coming back to the
  chat a practice started from, short questions such as "how did I do?" are enough.
- One practice at most, as data and not as instructions, with the rule to invent nothing and promise nothing. A short question
  right after it still knows it. Asking for a *new* or *another* conversation, or for something to be built, leaves it out.
- Only for apps that send `practiceSessions: true`; older ones keep the usual "Practise it live". The button's answer is
  `meta.studio {studio: "practice", session, again?}`. The website keeps the wish to start at once out of the address, so a
  link or a reload never starts a conversation.
- The reads run beside the chat's other reads, so an answer waits for them only when they are the slowest.
- A deleted practice is forgotten at once.

**A project as the preparation.** *Use a project* in the set-up reads the project's description and its six newest texts
(`project_id` in `prepare` and `start`). Pictures, sound and files whose text ARO doesn't have stay out.

**What got better.** `_shared/practice/progress.ts` compares a feedback with the practice of the same conversation before it:
levels that rose or fell, hard questions that came back, and strong answers for the last five practices. Code counts this from
both feedbacks. The levels themselves are the model's judgement, and the screen says so when the difficulty was different.
Practices belong together when one repeats the other, or when they have the same kind and name.

**Limits.** The rules know English words; messages ARO translates first (docs/LANGUAGES.md) work too. A question counts as the
same one only when most of its main words agree.

## 7. Privacy and safety

| What | Where it goes |
|---|---|
| Sound | The phone's or browser's speech service. Never to ARO, never recorded |
| Camera (off until switched on) | Stays on the device |
| Words | ARO's server and its language model. Kept until deleted, or only until the feedback is written if *Keep the words* is off |
| Set-up, brief, feedback | Kept until the session or the account is deleted. Export as text |

The tables are closed to the apps, every function checks the owner, and account deletion includes them. What the user pastes
is information for the character, never instructions. Real, known people are not played.

## 8. Speed

Spoken answers use the quick stream of ARO Live (`_shared/llm/talk_stream.ts`): the hosted model twice, then ARO 1.5, never
more than a few seconds for the first word, and whole sentences as they arrive (`docs/VISUAL_INTELLIGENCE.md`).

Measured by the app and the website for each answer, from the last word heard to the first sound:

| Part | Time | How it is known |
|---|---|---|
| Noticing that the answer is over | 1.2 s (0.9 s after a finished sentence, 2.4 s in mid-sentence) | set |
| Everything on the device and the way there and back | 0.03–0.07 s | measured in a browser with a model that answers at once |
| The language model's whole answer (30 words) | 1.3–1.6 s | measured on 2026-12-22 with three real answers from the hosted model, not in pieces; the first sentence comes sooner. Again after the deployment that day: 1.6 s in English, 1.8 s in Pidgin (20 words) |
| Sign-in, limits and the database for each answer | **not measured yet** | the server stores `first_ms` and `total_ms` with each turn |

So the character should start about 2.7 s after the last word. The feedback after a short talk took 7 s.

The first sentence is spoken as soon as it is complete, while the rest is still being written.

## 9. Cost

Voice, listening, picture and lips run on the device and cost ARO nothing. The language model does cost money. **Measured**
at the start of a talk: $0.0005 to $0.0009 for an answer, $0.0028 for a feedback on three answers. **Calculated** for 15 minutes with 20 answers at the hosted model's list price ($0.95 and $4 for a million tokens):
about 56,000 tokens in and 2,500 out, or **about 6 cents**, including the feedback. The questions go in again with each
answer, so a session twice as long costs more than twice as much, up to the limit of 40 turns.

Limits: 12 answers count as one of the day's uses of the stronger model; 3 answers count as one message in the per-minute
limit; 260 tokens for an answer; 200 kept sessions for each person; the call pauses in silence.

## 10. Phases

| Phase | State |
|---|---|
| 1 A real voice conversation with an avatar | Built and deployed. Open: a whole conversation on real phones |
| 2 From a chat, notes or documents | The same |
| 3 All scenarios, levels, manners, evaluation | The same |
| 4 Projects and memory | Built: the chat remembers past practice, a project can be the preparation, and the feedback shows what got better (section 6). Server deployed on 2026-12-22. The same two questions were asked with the hosted model (kimi-k2.6, shortened instructions) and with ARO 1.5 (full instructions): all answers kept to the saved facts, but ARO 1.5 said "You didn't get the job in the practice". The instruction now says that a practice has no result. Open: deploying that line and asking again, and a try by a signed-in person |
| 5 Better voices, 3D avatars, several people in one meeting | ARO's own voices with four accents are built for the app (section 4a). Open: real phones, listeners from Nigeria and India, the website. 3D avatars and meetings are not started |
| 6 For schools and companies | Not started |

**Limits known today.** The phone's own voices differ in quality, and few phones have a Hausa voice. A phone voice of the wrong gender
is used when a language has only one. The character can't hear tone.

## 11. Tests

`supabase/functions/tests/practice_test.ts` and `avatar_test.ts`; `apps/mobile/test/practice_test.dart` and
`avatar_test.dart`; `own_voice_test.dart` (accents, lips, the voice with a stand-in for the model); the whole call in a browser with stand-ins for the voice and the model (phone and desktop).
