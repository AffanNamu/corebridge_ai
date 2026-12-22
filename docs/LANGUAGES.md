# ARO in every language

ARO understands messages in other languages, starts its tools from them, and answers in the user's language. This covers chat, ARO Code
and the Workspace, with ARO's own models and with the user's own keys.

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

If the reading is late (12 seconds, 8 with the user's own key) or unusable, the message goes on as it is: ARO still answers, in the
user's language, but a tool may not start by itself.

Arabic, Hebrew, Persian, Urdu and other right-to-left messages start from the right in the app and on the web. Code stays left to right.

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

**Not measured yet:** how good the *answers* are in each language. That depends on the model that answers and needs live runs. So
these numbers must not be read as "ARO speaks 63 languages well".

## Hausa, Yoruba, Igbo and Fulfulde

ARO 1.5 on ARO's own GPU made up words in these languages in earlier tests. Until a better model passes:

- it answers in short, simple sentences and adds the same answer in English;
- it still declines to translate whole sentences *into* them;
- ARO's own fixed replies and plan cards stay in English.

A larger cloud model (OpenRouter, Felo, Bedrock) has no such limit on whole-sentence translation, but is still told to warn when
unsure. The setting `ARO_SENTENCE_TRANSLATION_LIMITED` (codes, default `ha,yo,ig,ff`; empty = no limit) lifts it after testing.

## Not covered

- Buttons, menus and status lines of the app and the web are English.
- Read aloud has voices for English, French, Spanish, Italian, Portuguese, Hindi and Chinese only.
- Voice typing listens in the language the phone or browser is set to.

## The detector and its data

`training/language_id/`: `urls.txt` (what to download), `train.py`, `requests_other.txt` (typical requests, written for this),
`write_model.py` (puts the result into the edge functions). Training takes about a minute on a normal computer.

- [Amazon MASSIVE](https://huggingface.co/datasets/mteb/amazon_massive_intent), CC BY 4.0 (FitzGerald et al., 2022)
- [Masakhane InjongoIntent](https://huggingface.co/datasets/masakhane/InjongoIntent), Apache-2.0

`tests/fixtures/languages.json` holds 690 sentences from these two sets under the same licences.
