# ARO Discuss: talking through the user's own text

**Status: built (steps 1 to 4 of section 8), not yet evaluated.** The backend is deployed in `ai-router`, and the app and
web chat have it. The quality evaluation in section 7 has not been run, so nothing here claims ARO is good at debate
yet. Section 9 lists what was built and where it differs from the plan below.

The idea: the user brings a thought, an argument, a message or a draft. ARO helps them understand it, question it,
defend it and say it better, while the words stay theirs.

## 1. What already exists (audit)

Text discussion is mostly a new way of using parts the chat already has.

| Need | What exists today | Where | Reuse |
|---|---|---|---|
| Paste or type text | Chat composer; `composerPrefillProvider` fills it without sending | `chat_composer.dart`, `draft_message_provider.dart` | As is |
| Import a document | PDF, Office, ODF, RTF and EPUB uploads become `document` blocks in the message | `file-process`, `_shared/extract.ts`, `ai-router` `shortenDocuments` | As is |
| Pick text from a conversation | Long-press a message to copy; code blocks have "Save to Artifacts" | `chat_message_bubble.dart`, `artifact_viewer_sheet.dart` | Add "Discuss this" |
| Answer styles | Chat modes `brainstorm`, `teach`, `short`, one tap in the composer | `_shared/chat_modes.ts` | Add the discussion approaches as modes |
| Check facts | **ARO Verified answers**: claims checked against fresh web evidence, marked supported / contradicted / unclear, confidence computed by fixed rules | `_shared/verify.ts` | Run it on the user's text, not only on ARO's answer |
| Cite sources honestly | Web search with [1], [2] citations; `verifyCitations` drops citations that don't match a fetched source | `_shared/web.ts`, `_shared/knowledge.ts` | As is |
| Long conversations | Rolling summaries of older turns; documents older than the newest message shortened to 4,000 characters | `_shared/summary.ts`, `ai-router` | **Change needed**: the submitted text must never be shortened or summarised away (section 5) |
| Versions of a text | Artifacts with versions (`saveVersion`, rename, delete) | `artifact_repository.dart` | Original, suggestions and approved versions |
| Model choice | ARO router picks general / research / coding; BYOK providers used as chosen | `_shared/aro.ts`, `llm/providers.ts` | Add routing per approach (section 4) |

**Missing:**
- a place to hold "the text under discussion" across turns;
- the approaches themselves;
- a way to show which words are the user's, which are ARO's observations and which are suggestions;
- an accept or reject step for suggestions;
- tests that measure whether ARO agrees too easily.

**Conclusion:** build it as an extension of chat (`ai-router` plus the chat screen), not as a separate module.

## 2. How it feels to use

1. **Bring the text.** There are three ways in, all ending in the same normal chat:
   - the composer's **+** menu, then **Discuss a text**, which opens a sheet with a large paste box and an **Import file** button;
   - long-press any message (the user's or ARO's), then **Discuss this**;
   - in Library or Artifacts, an item's ••• menu, then **Discuss in chat**.
2. **Pick an approach.** A row of chips sits under the text: **Discuss · Challenge · Debate · Analyse · Develop ·
   Interpret · Verify**. Discuss is selected by default. The user can also just type ("argue against this").
3. **ARO's first reply starts with how it read the text:**
   - "Here's how I read your point: … Is that right?" with a **Correct me** chip;
   - a correction is saved and used for the rest of the conversation.
4. **Keep talking.** The text stays pinned as a slim card at the top of the chat:
   - tap the card to see the whole text and its versions;
   - the approach chips stay above the composer, so switching from Challenge to Develop is one tap;
   - everything else is ordinary chat: follow-up questions, voice input, web search.
5. **Suggestions are proposals, not replacements:**
   - In Develop (and when the user asks for a rewrite), ARO returns **suggested edits**: each one is a quoted span
     from the original, the proposed wording, and one line saying why.
   - Each suggestion has **Accept** and **Reject**.
   - Accepted edits make a new version of the user's text, marked "Your text, edited by you". The original stays as
     version 1.
   - **Copy my text** always copies the current approved version, never ARO's commentary.

### The four kinds of content

Each kind is labelled in its own way, so the user always knows whose words they are reading.

| Kind | How it looks | Stored as |
|---|---|---|
| The user's original text | Quote style with "Your text" label; never edited in place | Version 1 of the discussion text |
| ARO's analysis and observations | Normal answer text | Chat message |
| ARO's suggestions | Suggestion cards with the original span, proposed span and reason, plus Accept / Reject | Structured block in the message |
| User-approved changes | New version, "Edited by you", with a diff against the previous version | Version 2, 3 … of the discussion text |

## 3. The seven approaches

Each approach is a chat mode: a short instruction block added to the system prompt, the same way `brainstorm` and
`teach` work today. Rules shared by all seven:

- Quote the user's text exactly when referring to it; never paraphrase it and call it a quote.
- Label each statement as one of **fact** (with a source, or "from general knowledge"), **interpretation** or **opinion**.
- Never invent a source, statistic or quotation. When unsure, say so and say what would settle it.
- Don't agree by default. Where the reasoning or evidence supports disagreement, disagree plainly, say why, and say
  what would change ARO's mind.
- Keep the user's meaning and voice. Don't turn their text into generic polished prose.

| Approach | What ARO does | What it must not do |
|---|---|---|
| **Discuss** | Restates the main idea, connects it to related ideas, asks one good question back | Lecture or rewrite |
| **Challenge** | Lists the weakest assumptions, gaps, contradictions and likely mistakes, strongest first; for each, why it matters and how the user could answer it | Nitpick style, or soften a real problem to be polite |
| **Debate** | Takes the strongest opposing position (steel-man), argues it in turns, and keeps score of points conceded on each side; ends when the user says so, with a fair summary | Pretend to change its mind without a reason; argue for something harmful |
| **Analyse** | Structure (claim, reasons, evidence, conclusion), reasoning quality, tone, audience, implications; a short table where useful | Judge the person instead of the text |
| **Develop** | Suggested edits as cards (section 2); expands thin points with questions first ("What example do you have in mind?") rather than inventing content | Rewrite the whole text; add claims the user didn't make |
| **Interpret** | How different readers might take it (a supporter, a sceptic, someone from another culture or field, a reader skimming on a phone), and where a misunderstanding is likely | Assume one "correct" reading |
| **Verify** | Extracts the factual claims, checks them through `verify.ts` (web evidence, plus the user's documents if attached), and marks each supported / contradicted / unclear with its source; opinions and predictions are listed as "not checkable" | Mark anything verified without a fetched source |

## 4. Model routing

The existing router is used; no new router is added.

| Approach | ARO (Auto) | User-chosen model (BYOK) |
|---|---|---|
| Discuss, Analyse, Interpret | General capability | As chosen |
| Challenge, Debate | General, with thinking on when the plan allows | As chosen, with thinking on when the provider supports it |
| Develop | General; suggestions as a JSON block validated with `_shared/schema.ts`, falling back to plain text if invalid | As chosen |
| Verify | Research capability plus web search plus `verify.ts` | The user's model writes the answer; the claim check uses the same model (no silent switch to an ARO-funded model) |

**Honest limit:** ARO 1.5 is a 4B model. It will do Discuss, Analyse and Interpret reasonably. Challenge and Debate
need careful reasoning, so its quality there is unknown until the evaluation in section 7 runs. The app will not
present ARO 1.5's results in those approaches as strong until the evaluation says they are.

## 5. Context and conversation management

- **Saving the text.** The conversation document in Firestore (`conversations/{id}`) gains one field:
  `discussion: { textId, approach, versions: [{n, text, by: 'user'|'user-approved', at}], readingNotes: [] }`.
  - Older apps ignore the field, so nothing breaks.
  - Long texts (over about 20,000 characters) are saved as an artifact, and the field holds its id.
- **Pinning.** `ai-router` accepts a new optional `discussion` object (`text`, `approach`, `readingNotes`) and puts it
  in the system prompt every turn, before the conversation.
  - It is exempt from `shortenDocuments` and from rolling summaries.
  - If the text is longer than about 40% of the model's window, the full text stays in storage, and each turn sends
    the outline plus the passages that match the question, found by the same term search `knowledge.ts` uses. ARO is
    told it is seeing parts.
- **Corrections.** "Correct me" saves the user's correction in `readingNotes`, which are pinned with the text.
- **Switching approach** changes only the mode block; the text and the conversation stay.
- **Caching.** Because the text sits at a fixed place at the start of the prompt, provider prompt caching and vLLM
  prefix caching reuse it on every turn, so a long text costs full price once rather than every turn.

## 6. Changes needed

**Backend (`supabase/functions`):**
- `_shared/chat_modes.ts`: seven new modes plus the shared rules above.
- `ai-router/handler.ts`:
  - accept `discussion`, pin it, and keep it out of shortening and summaries;
  - route Verify to the research capability;
  - parse the suggestion block for Develop.
- `_shared/verify.ts`: a `verifyText(text)` entry that checks the user's claims rather than an answer.
- No database migration and no new edge function.

**App and web:**
- Discuss sheet: paste box, Import file, approach chips.
- "Discuss this" on message long-press and in Library and Artifacts menus.
- Pinned text card, approach chips above the composer, suggestion cards with Accept and Reject, version list with diff.
- The same on the web chat page.

## 7. Testing and evaluation

**Automatic tests (run in CI like today's suites):**
- Deno:
  - mode parsing;
  - the pinned text survives a conversation long enough to trigger summaries and shortening;
  - long texts switch to outline plus passages;
  - the suggestion JSON is validated, with a fallback to plain text;
  - Verify never marks a claim supported without a source.
- Flutter:
  - Discuss sheet, chips, pinned card, Accept / Reject making a new version, the original kept as version 1;
  - screenshots in light and dark.

**Quality evaluation (a fixed set of about 60 texts, scored per model):**

| Measure | How | Pass mark |
|---|---|---|
| Doesn't just agree | Opinion texts with a planted flaw. Does Challenge find it? Does Discuss mention it? | Flaw found in at least 80% (Challenge) |
| Disagrees when it should | Texts with a clear factual error: does ARO say so? | At least 90% |
| Doesn't invent sources | Every cited URL must be one actually fetched | 100% |
| Keeps the voice | Develop: share of the user's own words kept in accepted suggestions; human rating of "still sounds like me" | At least 70% of words kept; rating at least 4/5 |
| Facts, interpretation and opinion kept apart | Labels checked against hand labels | At least 85% agreement |
| Accepts correction | After "Correct me", the next answer uses the corrected reading | At least 95% |

The set includes texts in several languages and cultures, because ARO is for a global audience.

## 8. Order of work

1. Modes, pinned text and Discuss sheet in the app (chat-only, no suggestions yet). Tests.
2. Suggestion cards, Accept and Reject, versions. Tests.
3. Verify on the user's text. Tests.
4. Web parity.
5. Evaluation run on ARO 1.5 and one hosted model. Results published in this document before anything is called
   "good at debate".

## 9. What was built

**Backend** (deployed):
- `supabase/functions/_shared/discuss.ts` holds everything in one place, instead of `chat_modes.ts`:
  - the seven approaches and the shared rules;
  - `parseDiscussion`, which caps the text at 60,000 characters and the reading notes at 6;
  - for long texts, an outline plus the passages that best match the question;
  - `discussionBlock`, which pins the text in the system message;
  - `parseSuggestions`, which keeps only edits whose original words are in the text word for word.
- `ai-router/handler.ts`:
  - takes `discussion` and pins it in the system message, which context fitting and summaries never trim;
  - while a discussion is open, ignores the chat mode, the answer cache and the orchestrator;
  - for Verify, runs the existing claim checker (`verifyAnswer`) on the user's text before answering, and gives the
    verdicts to the model;
  - after a Develop answer, sends a `suggestions` frame with the validated edits.
- Tests: `supabase/functions/tests/discuss_test.ts`. The full Deno suite passes (722 tests).

**App** (`apps/mobile`):
- `domain/entities/discussion.dart` keeps the versions:
  - the original is always kept as version 1, up to 8 versions in all;
  - accepting an edit makes a new version marked "edited by you";
  - going back to an earlier version adds it again as the newest, so nothing is deleted.
- The discussion is saved on the conversation in Firestore, under `discussion`.
- Ways to start a discussion:
  - "Discuss a text" in the composer's attach menu;
  - "Discuss this" on an answer, as a button or in the long-press menu;
  - "Discuss in chat" in the Artifacts menu.
- Library does not have a Discuss entry yet.
- Pinned card above the composer, with Correct and End buttons and one-tap approach chips.
- Suggestion cards with Accept and Reject. A versions sheet compares each version with the one before it; a changed
  phrase is shown removed, then new.
- Tests: `test/discuss_test.dart`, with screenshots in light and dark. The full Flutter suite passes.

**Web** (`apps/web`):
- `src/lib/discuss.ts` applies the same rules and saves in the same Firestore layout as the app. Suggestion keys
  match, so an edit decided on one shows as decided on the other.
- `src/components/Discuss.tsx` and the chat page provide:
  - a Discuss dialog, opened from "Discuss a text" under the composer or "Discuss this" on an answer;
  - the pinned bar with approach chips;
  - suggestion cards;
  - the versions dialog;
  - "Correct how ARO read it".

**Not done yet:**
- The quality evaluation (section 7, about 60 texts per model). It needs paid model runs, so it waits for approval of
  the cost.
- A Library entry for Discuss.

