# ARO in every language

ARO understands messages in other languages, starts its tools from them, and answers in the user's language. This covers chat, ARO Code
and the Workspace, with ARO's own models and with the user's own keys.

Nigerian Pidgin, its texts and the voices: [PIDGIN.md](PIDGIN.md). Which languages come next, and how each is measured:
[LANGUAGE_ROADMAP.md](LANGUAGE_ROADMAP.md).

## Four settings that never touch each other

| Setting | Options now | Left on automatic |
|---|---|---|
| App language | English, Nigerian Pidgin | English |
| ARO answers in | English, Nigerian Pidgin, French, Spanish, Portuguese, German, Arabic, Hindi, Chinese | the language of the message |
| ARO listens for | the same languages, as far as the device can hear them | the device's language |
| Who speaks and the accent | woman, man; the accents the device has | the device's voice |

- App: `core/l10n/speech_choice.dart`; website: `lib/speech.ts`; server: `ANSWER_LANGUAGES` in `_shared/languages.ts`. A test fails when
  the three lists differ, and one checks that changing a setting leaves the other three as they were.
- A chosen answer language goes before the language of the message. The user's own words are never translated or rewritten, and code,
  commands and file names keep their language.
- Only languages in which ARO 1.5 answered correctly in the live run below are offered (and Pidgin, with its reference sheet). A language joins
  the list after it has passed its measurement, not before.

## How it works

Code: `supabase/functions/_shared/message_language.ts`.

1. **Is it English?** `looksForeign` decides at once and for free. Other scripts are seen directly. Text in Latin letters goes
   through a very small model (8 KB) made for this. Code, links, file names, attached files and quoted text don't count.
2. **Read it in English.** A message in another language gets one short model call that returns the language and the message in
   English. ARO's tools (pictures, videos, 3D, documents, web search, connected services, memory, "compact this chat"…) are found from
   English wording, so they look at this reading. English messages never make this call.
3. **The user's own words win.** The model that answers always gets the original message. A background job gets the original
   with the English reading next to it, and is told which language to write in (a picture request leaves that note out).
4. **Answer in the user's language.** The rule is in the instructions of every ARO agent. Code, commits and file names keep the
   project's language.
5. **ARO's own replies and plans** are translated too. A translation is used only if it kept every number, link, file name and
   "ARO"; otherwise the English text stays. So a price on a card you approve can't change in translation.

If the reading is late (12 seconds, 8 with the user's own key), the message goes on as it is: ARO still answers, in the user's language,
but a tool may not start by itself.

Arabic, Hebrew, Persian, Urdu, Fulfulde in Adlam and other right-to-left messages start from the right in the app and on the web. Code stays left to right.

## Fulfulde in Adlam (𞤀𞤣𞤤𞤢𞤥)

Adlam and the Latin alphabet write the same language. The models get Fulfulde in Latin letters, and the user gets the answer in the script
they wrote in. Code: `supabase/functions/_shared/adlam.ts`, used by chat, ARO Code and the Workspace.

Why not let the model read Adlam itself? Measured on 100 sentences of Google SMOL:

| Pieces (tokens) the model has to read | Qwen3-4B (ARO 1.5) | AfriqueQwen3.5-4B |
|---|---|---|
| English | 1,771 | 1,771 |
| Fulfulde in Latin letters | 3,939 | 4,155 |
| The same in Adlam | 31,140 | 31,139 |

So Adlam costs about eight times as much time and money, and there is hardly any Adlam text a model could have learned from.

- All 862 Fulfulde sentences of SMOL come back the same from Latin → Adlam → Latin (Ɲ and Ñ, two ways to write one letter, become Ñ).
- Code, links, file names and "ARO" stay in Latin letters. An English line inside an answer stays English.
- An Adlam message is known to be Fulfulde, so ARO's small model isn't asked to guess the language.
- Plan texts are turned too; the user's own words in a plan or a job are kept in Latin letters.
- This is only the script. **How well ARO knows Fulfulde depends on the model**, and ARO 1.5 doesn't know it yet (below).
- Not covered: Adlam inside an otherwise English message ("what does … mean?") goes to the model as it is, and so does "write my name in Adlam".
  Fulfulde in Arabic letters (Ajami) isn't converted.
- Phones and browsers draw Adlam with their own fonts; ARO brings none.

## What was tested

Noticing the language, on sentences the detector never saw (Amazon MASSIVE and Masakhane InjongoIntent):

| Messages of three words or more | Result |
|---|---|
| 41 other languages written in Latin letters | 99.8% noticed (lowest: German and Filipino, 98.9%) |
| 22 languages with another script (any length) | 96–100% noticed (the misses were English words inside the Arabic set, or single letters) |
| English | 0.2% taken for another language (costs one extra short call, nothing else) |

One word in Latin letters is never read into English, and two only in a clear case: they start none of ARO's tools, and short English
messages ("Buy milk") were often misjudged. ARO still answers them in the user's language.

`tests/message_language_test.ts` repeats this with 690 of those sentences, and runs the whole path with a stand-in model: a
question, a picture request, a user's own key, the Workspace, and a reading that fails.

### Real answers from ARO 1.5

One live run on 22 December 2026: the same small question ("I sell 3 shirts at 2,500 each. How much do I get? Give me a tip to sell more")
in ten languages, with ARO's instructions slightly shortened. One question per language shows whether it works at all, not how good it is.

| Language | Message read into English | Answer |
|---|---|---|
| French, Spanish, German, Portuguese, Arabic, Hindi, Chinese | correct | right sum, in the user's language (small slips: a misspelt word in German, "I" for "you" in Spanish, an odd tip in Hindi) |
| Swahili | copied back unread | wrong sum, confused text |
| Hausa | copied back unread, taken for Fula | right sum when given the English, but answered in English |
| Yoruba | **an invented meaning** | right sum when given the English, then made-up words |

Every other language is not measured. The numbers above only say that ARO *notices* 63 languages, not that it speaks them well.
A larger model (the user's own key, or a cloud account for ARO) has not been measured here either.

The run also showed that ARO 1.5 "thought" before each reading, which costs time it doesn't have. Readings and translations now switch
that off, as chat answers already did.

## The next model

A new base model reads and writes Hausa, Yoruba, Igbo and Swahili far better than ARO 1.5 in a small test (for example Hausa into English 41
instead of 17 out of 100). It doesn't know Fulfulde, can't use tools and ignores ARO's formats, so it needs a training run of ours. That run is
built and waits for the owner's go. Results, data, price and rules: [TRAINING_NEXT_MODEL.md](TRAINING_NEXT_MODEL.md).
**Until it has passed and is live, everything below still holds.**

## Languages ARO 1.5 can't read yet

Swahili, Hausa, Yoruba, Igbo, Fulfulde and other African languages, and any language it copies back untranslated. With ARO's own small model:

- the reading is thrown away, so no tool, plan or job can start from a guess;
- ARO answers in simple English, asks when it isn't sure, and a line under the answer says so and offers what helps (English, French or
  Arabic, or a larger model with the user's own key);
- ARO Code and the Workspace are told to change nothing on a guess;
- translating whole sentences *into* Hausa, Yoruba, Igbo and Fulfulde is still declined.

If the model server is only just starting, the reading can be late and this check doesn't run; then only the general rule applies
(never make up words).

A larger cloud model (OpenRouter, Felo, Bedrock) has none of these limits, but is still told to warn when unsure. An empty
`ARO_SENTENCE_TRANSLATION_LIMITED` lifts them for ARO's own model in chat, once a better one has been tested.

## Not covered

- Buttons, menus and status lines of the app and the web are in English and Nigerian Pidgin only.
- Read aloud has voices for English, French, Spanish, Italian, Portuguese, Hindi and Chinese only.
- Voice typing uses the hearing of the phone or browser: it can listen only for languages that has.

## The detector and its data

`training/language_id/`: `urls.txt` (what to download), `train.py`, `requests_other.txt` (typical requests, written for this),
`write_model.py` (puts the result into the edge functions). Training takes about a minute on a normal computer.

- [Amazon MASSIVE](https://huggingface.co/datasets/mteb/amazon_massive_intent), CC BY 4.0 (FitzGerald et al., 2022)
- [Masakhane InjongoIntent](https://huggingface.co/datasets/masakhane/InjongoIntent), Apache-2.0

`tests/fixtures/languages.json` holds 690 sentences from these two sets under the same licences.
