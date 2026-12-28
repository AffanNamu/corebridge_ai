# Which languages next, and how each one is measured

Rule: ARO says it supports a language **in one kind of work only after that work was measured in that language**. "Supports French" is never
one claim; it is five: reading and writing, hearing, speaking, translating, pictures with text.

## Where each language stands (28 December 2026)

"Checked" = the one live question in [LANGUAGES.md](LANGUAGES.md). That shows it works, not how good it is. "–" = not measured.

| Language | Total speakers | ARO 1.5 text | ARO's own voice | App texts |
|---|---|---|---|---|
| English | 1.5 billion | yes | yes | yes |
| Chinese (Mandarin) | 1.2 billion | checked | yes (voices graded D by their maker) | no |
| Hindi | 611 million | checked, an odd tip | yes (C) | no |
| Spanish | 561 million | checked | yes (C) | no |
| Arabic | 335 million (standard) | checked | no | no |
| French | 334 million | checked | yes (B-) | no |
| Bengali | 274 million | – | no | no |
| Portuguese | 269 million | checked | yes, Brazilian (C) | no |
| German | – | checked, a misspelt word | no | no |
| Russian, Indonesian, Urdu, Japanese, Korean, Turkish | – | – | no (the voice model has Japanese, ARO doesn't use it yet) | no |
| Nigerian Pidgin | – | with a reference sheet; no native speaker has checked it | an English voice reads it | yes |
| Swahili, Hausa, Yoruba, Igbo, Fulfulde | – | **fails** (invents words) | no | no |

Speakers: first and second language together, Ethnologue 2026 as repeated by [Babbel](https://www.babbel.com/en/magazine/the-10-most-spoken-languages-in-the-world)
and other sites. Ethnologue's own page could not be opened, so treat them as rounded. Voices:
[Kokoro's own list](https://huggingface.co/hexgrad/Kokoro-82M/blob/main/VOICES.md).

## Order

1. **Now: the languages ARO already answers in** (French, Spanish, Portuguese, German, Arabic, Hindi, Chinese). Measure them properly, then
   translate the app: French and Arabic first, because West and North African users need them and Arabic also proves the right-to-left layout;
   then Spanish and Portuguese, Hindi, Chinese, German.
2. **With the next model** (its training run is built and waits for the owner's go): Hausa, Yoruba, Igbo, Swahili. These matter most for ARO's first
   users and are the ones ARO 1.5 fails. The same run is measured on Fulfulde, which has no good model anywhere yet.
3. **Then large languages nobody has measured in ARO**: Indonesian, Bengali, Urdu, Russian, Turkish, Japanese, Korean. Measure ARO 1.5 and the next
   model first; one that fails goes to a larger model, if the owner pays for one, or stays unoffered.
4. **Speaking** follows text: Japanese is in the voice model already. For Pidgin, Hausa, Yoruba, Igbo and Swahili ARO needs its own voices, trained on
   openly licensed recordings ([PIDGIN.md](PIDGIN.md)).

A native speaker reads the app texts of every new language before it is switched on.

## Measuring, one kind of work at a time

| Work | Test set | What is counted | Needed to be offered |
|---|---|---|---|
| Understanding and answering | [Global-MMLU](https://huggingface.co/datasets/CohereLabs/Global-MMLU) (42 languages, with Hausa, Yoruba, Igbo and Swahili), [Belebele](https://github.com/facebookresearch/belebele) (reading), [AfriMGSM](https://huggingface.co/datasets/masakhane/afrimgsm) (sums) | right answers; share of answers in the asked language | 95% in the asked language, and not more than 15 points under English |
| ARO's own work | 20 real requests per language: a picture, a video, a repair in code, a document, a refusal | the right tool started, numbers and names kept | 19 of 20 |
| Translating | [FLORES+](https://huggingface.co/datasets/openlanguagedata/flores_plus), both directions | chrF++; numbers, links and names kept | chrF++ 45, and no lost number |
| Hearing | [FLEURS](https://huggingface.co/datasets/google/fleurs) (102 languages, CC BY 4.0), plus recordings with noise and accents | words wrong per 100 | 20 or fewer |
| Speaking | 50 sentences read by ARO, heard again by speech recognition, and by two native speakers | words wrong per 100; naturalness from 1 to 5 | 10 or fewer, and 3.5 |
| Pictures with text | 30 signs, forms and screens per language | text read right, letters drawn right | 90% read; drawn text only if every letter is right |

- The limits are ARO's own first proposal, not a standard. They change only before a run, never after seeing its result.
- Each language gets its own line per kind of work. A good average never hides a weak language.
- Test sentences are never used for training; `training/` already checks for overlaps.
- The licences of Belebele, Global-MMLU and FLORES+ must be read before they are used in a run. FLEURS is CC BY 4.0, AfriMGSM Apache-2.0.
- Users' private messages are never test or training data without a separate yes from them.

**Not done yet:** none of these runs. They need the model on a GPU for some hours, so each one is a paid run with its own approval.

## When ARO's own model doesn't know a language

Today: ARO notices it, starts no tool from a guess, answers in simple English and offers a larger model with the user's own key
([LANGUAGES.md](LANGUAGES.md)). A backup model paid by ARO is built (`ARO_PROVIDER_ORDER`), but has no key and is off.
