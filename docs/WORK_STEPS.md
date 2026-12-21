# Work steps: what ARO is doing

While ARO answers, the app and the website show each thing it does, one line per step with an icon, as it happens:

```
◎ Searched the web · 5 results                1s
│ latest Flutter stable version
◌ Reading 2 pages                     (spinner)
```

When the answer starts, the steps fold into one line above it ("4 steps · 14s"). Tap it to open them again. A step that
used pages or documents opens on tap to list them, with links. The steps are saved with the answer (`steps` on the
Firestore message), so they still show in past conversations.

## Chat

ai-router streams a `step` frame for each step (`supabase/functions/_shared/steps.ts`). A step is sent when it starts
(`state: "running"`) and again with the same `id` when it ends (`"done"` or `"error"`, with `ms`):

```json
{ "step": { "id": "s1", "kind": "search", "title": "Searched the web · 5 results", "detail": "latest flutter version",
            "state": "done", "ms": 1400, "items": [{ "title": "Flutter 4.2 released", "url": "https://…" }] } }
```

| kind | Step | When |
| --- | --- | --- |
| `docs` | Searched your documents · 3 passages from 2 documents | The user has a Knowledge Base |
| `memory` | Recalled 2 memories, Saved to memory, Removed 1 memory | Memory is on |
| `help` | Checked ARO help | Questions about ARO or the app |
| `compute` | Worked out 1 exact value | Arithmetic and dates, done by exact tools |
| `search` | Searching the web, then Searched the web · 5 results | Web mode, or the user asked to search |
| `read` | Reading 2 pages, then Read 2 pages | After a web search |
| `think` | Thought for 8s | Added by the app: the wait before the answer's first word, when it is 3 seconds or more or the model showed its reasoning |
| `think` | Working out what you mean, then Understood: … | A long spoken message; opens to list each request ([UNDERSTANDING_MESSAGES.md](UNDERSTANDING_MESSAGES.md)) |
| `continue` | Kept writing the long answer | A long answer went past the length cap |
| `verify` | Checked 3 claims · 3 supported · high confidence | Verify is on |
| `review` | Double-checked the code · no problems found | Answers with 30 or more lines of code |
| `plan` | Made a plan · 2 steps | The request became background jobs |

A plain question sends no steps. While nothing is written yet the app shows a live "Thinking… 5s" line. Steps still
running when the answer ends or fails are marked as failed. The older `status` frames are still sent, so older app
versions keep working.

## ARO Code

The coding agent (aro-agent) and the Workspace agent (aro-studio) already stream `tool` and `tool_result` events. Each
tool step shows what it did and on what, with its own icon ("Read lib/main.dart", "Edited", "Ran flutter test",
"Searched the web"), a spinner until its result comes back, and the full input and output on tap. Several steps in a
row fold into one line that says what they did ("Read 4 files, edited 2 files, ran 1 command") and stays open while ARO
works on them.

The live line under the steps shows the time since the user's message and what ARO is doing in plain words
("1m 2s · Reading lib/main.dart", "Thinking about the next step: the cart screen"). A thought longer than 15 seconds reads
"Still thinking…", and after 45 seconds "This one needs a longer thought…". The time keeps counting over the rounds of a
long job, and at the end a line says "Worked for 12m 40s".

Work done at the same time (`work_in_parallel`) shows one row per task with its own spinner, what it is doing and how
long it took. The server sends `{"type":"task","id","title","state":"running|done|error","text","ms"}`, and the row is
updated in place.

Copy, read aloud and 👍/👎 sit under ARO's last message before the user's next one. The notes on the way there have none.

### Notes between the steps

Both agents talk the user through the work in short notes between their step groups, like a colleague thinking aloud:

```
Let me look at the login flow first, since the crash happens after sign-in.
  ▸ Read src/auth.ts · Searched for "token" · Read src/session.ts
Found it: auth.ts line 42 reads the token before login finishes, so user is null. Fixing it now.
  ▸ Updated plan · Edited src/auth.ts
Fixed the null check. Now let me run the tests to make sure nothing else breaks.
  ▸ Ran flutter test
The test still fails, so it is not only the null check. Let me check the token refresh.
```

The rule (`supabase/functions/_shared/progress_notes.ts`) asks for one or two plain sentences before starting, when it
finds something (what, where, what it means), after a change (what it fixed, what it checks next) and when a check
fails or something blocks it. If the model runs two tool-call replies in a row without a note, the next tool results
carry a reminder for the model. The user never sees the reminder.

Code: `supabase/functions/aro-agent/activity.ts` (the live line), `apps/mobile/lib/core/utils/agent_story.dart`,
`apps/mobile/lib/presentation/widgets/live_work.dart`, `work_steps.dart`, `repo_agent_screen.dart`, `workspace_screen.dart`;
`apps/web/src/components/WorkSteps.tsx`, `CodeChat.tsx`.
