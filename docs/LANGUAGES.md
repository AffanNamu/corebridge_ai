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

If the reading is late (12 seconds, 8 with the user's own key), the message goes on as it is: ARO still answers, in the user's language,
but a tool may not start by itself.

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

- Buttons, menus and status lines of the app and the web are English.
- Read aloud has voices for English, French, Spanish, Italian, Portuguese, Hindi and Chinese only.
- Voice typing listens in the language the phone or browser is set to.

## The detector and its data

`training/language_id/`: `urls.txt` (what to download), `train.py`, `requests_other.txt` (typical requests, written for this),
`write_model.py` (puts the result into the edge functions). Training takes about a minute on a normal computer.

- [Amazon MASSIVE](https://huggingface.co/datasets/mteb/amazon_massive_intent), CC BY 4.0 (FitzGerald et al., 2022)
- [Masakhane InjongoIntent](https://huggingface.co/datasets/masakhane/InjongoIntent), Apache-2.0

`tests/fixtures/languages.json` holds 690 sentences from these two sets under the same licences.
