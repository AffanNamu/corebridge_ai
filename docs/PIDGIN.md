# ARO in Nigerian Pidgin (Naijá), and the choice of voice

Settings → **Language and voice** (app and website, and a button in ARO Live) has choices that **stand on their own**. Changing
one never changes another; the whole picture is in [LANGUAGES.md](LANGUAGES.md).

| Choice | Pidgin in it | What it changes |
|---|---|---|
| App language | English, Naijá (Pidgin) | Menus, buttons and messages, nothing else |
| ARO answers in | Automatic, or one of nine languages, Pidgin among them | What ARO writes and says |
| ARO listens for | Automatic, or a language | Voice typing and ARO Live |
| Who speaks, and the accent | not a language | The sound of the voice only |

The choice is saved on the device and on the account (`users/{uid}.speech`: `who`, `accent`, `app`, `answer`, `hear`), so it follows the user.
Until 28 December 2026 one switch ("Naijá") did all of this at once and stood right above the accents. That is why choosing an accent
seemed to change the app's language. People who had the old switch on keep Pidgin in every place until they change one.

## Answers

Requests carry `answer_in: "pcm"`. `chosenLanguageBlock` (`_shared/languages.ts`) then tells the model to answer in Pidgin,
with the verified reference `LANGUAGE_FACTS.pcm`. Letters, CVs, code and documents stay in standard English unless the user
asks for Pidgin. It works in the chat, ARO Code, Workspace, ARO Vision and ARO Live. Live Practice has Pidgin in its own list
of languages. Without the setting, a message written in Pidgin is recognised by `isPidgin` and answered in Pidgin too.

`isPidgin` was checked on the 1,357 different sentences of WaxalNLP `pcm_tts` (see below): it recognises 806. Most of the
others are short or are also correct English, where the answer follows the rest of the chat.

## The texts of the app and the website

- One list for both: `apps/web/src/lib/pcm.json` (English → Pidgin, about 2,060 texts). `{}` is a changing part.
- After a change run `python3 scripts/build_pidgin.py`: it writes `apps/mobile/lib/core/l10n/pcm.dart`. A test fails when the
  two differ or a changing part got lost.
- App: screens import `core/l10n/ui.dart` instead of `material.dart`. Its `Text` and `InputDecoration` look their words up
  when they are drawn; `tr('…')` does it for tooltips. **`PlainText` is for the user's own words** (names, titles, messages),
  which are never changed.
- Website: `lib/pidgin.ts` watches the page and swaps the texts. It leaves out code, what the user typed and ARO's answers.
- What has no translation yet stays in English. Admin screens and legal texts are English only.
- `test/screen_tour_test.dart` opens every screen in Pidgin too. With `ARO_SHOTS=<folder>` it lists what is still English.

The Pidgin was written by an AI in the spelling the BBC uses (di, dey, wey, make, fit). **A native speaker has not checked it
yet.** Buttons people know in English ("Save", "Cancel", "Settings") stay as they are.

## The voice

ARO Live speaks with the device's own voice, because it starts at once. No common phone has a Pidgin voice, so an English
voice reads it: Nigerian if there is one, then Ghanaian, Kenyan, Tanzanian, South African, else any. The panel says so when
there is no Nigerian one. Microsoft Edge has Nigerian (Ezinne, Abeo), Kenyan, Tanzanian and South African voices; iPhones have
one South African voice (Tessa). What an Android phone has depends on its speech engine, so the list is read on the phone.
When the wanted kind (woman, man) is missing, the voice is made higher or lower.

**African** and **Asian** are always offered. They take the nearest voice the device has: Nigerian, Ghanaian, Kenyan, Tanzanian,
South African; or Indian, Singaporean, Filipino, Hong Kong, Malaysian, Pakistani, Bangladeshi, Sri Lankan. Without one the panel
says so and names the voice that speaks instead. By the open list of the
[Readium project](https://github.com/HadrienGardeur/web-speech-recommended-voices), iPhones have Indian voices (Rishi is there from
the start; Isha, Sangeeta, Veena and others can be added in the settings), Google's Android voices include four Indian ones, Windows has
Heera and Ravi, and Microsoft Edge also has Singaporean, Filipino and Hong Kong ones.

In **Live Practice in the app** there is a real Nigerian accent on every phone, iPhones included: ARO's own voices
(`docs/LIVE_CONVERSATIONS.md`, section 4a). It knows Pidgin words ("wetin", "abeg", "oya") and is made by rules, so Nigerian
listeners should judge it.

For listening, Pidgin uses Nigerian English (`en-NG`) where the device offers it.

## Speech data for a real ARO Pidgin voice (checked December 2026)

| Source | Licence | Verdict |
|---|---|---|
| [google/WaxalNLP](https://huggingface.co/datasets/google/WaxalNLP), `pcm_tts` | CC-BY-SA-4.0 | **Best.** Studio recordings by Media Trust: 1,794 clips, 11.5 hours, 4 women and 4 men. Also has Hausa, Fula, Igbo, Yoruba, Swahili and more ([paper](https://arxiv.org/abs/2602.02734)) |
| [PlotweaverAI/naija-tts](https://huggingface.co/PlotweaverAI/naija-tts) | MIT | Nigerian English model, 3 GB, needs a GPU |
| [travis-moore/sema-tts-afro](https://huggingface.co/travis-moore/sema-tts-afro) | Apache-2.0 | 24 African languages and Pidgin, needs a GPU; its sources are not fully described |
| [saheedniyi/YarnGPT2](https://huggingface.co/saheedniyi/YarnGPT2) | open weights | Trained on films and podcasts: rights unclear, not used |
| [Uphando-ng accent models](https://huggingface.co/Uphando-ng/naija_eng_female_accent_tts) | Apache-2.0 label | Built from Meta MMS weights, whose own terms must be checked first: not used |
| [Dexterity Pidgin dataset](https://huggingface.co/datasets/DexterityLearn/dexterity-pidgin-voice-dataset-v1) | own terms | Forbids speech synthesis: not used |

Nothing of these is in the product. Training on WaxalNLP needs a GPU and the owner's approval. CC-BY-SA asks for credit and
for sharing adaptations under the same licence; a lawyer should say what that means for a trained voice.
