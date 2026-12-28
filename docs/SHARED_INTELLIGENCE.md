# One intelligence for every Studio

A Studio is a place with its own tools and page. It isn't a smaller ARO. In every Studio the user can ask about anything,
ARO knows what it was asked to remember, and work that belongs elsewhere is passed on without the user saying it again.

## What each place had, and has now

"New" is what this work added.

| | Chat | ARO Code | Workspace | ARO Vision and Live | Studios with a form (Image, Music, Research, Electronics, 3D, Video) | Live Practice |
|---|---|---|---|---|---|---|
| Answers any subject | yes | yes | yes | yes | **new**: "Ask ARO" | the character plays a role; **new**: "Ask ARO" on its start page |
| What the user asked ARO to remember | yes | **new** | **new** | **new** (project turns) | through "Ask ARO" | no, on purpose: it is a role-play |
| Engineer's knowledge, when the message is about electronics | yes | **new** | **new** | yes | Electronics Studio; others through "Ask ARO" | no |
| Parts library and data sheets | yes | yes | yes | yes | Electronics Studio; others through "Ask ARO" | no |
| Web search | yes | yes | **new** | no | Research; others through "Ask ARO" | no |
| Exact sums and dates | yes | yes | **new** | no | through "Ask ARO" | no |
| Reads pictures (Vision Gateway) | yes | yes | yes | yes | Image, Electronics, 3D | no |
| Passes work on to another Studio | button | **new**: `hand_over` | **new**: `hand_over` | no | through "Ask ARO" | no |
| Languages, plans and limits, usage records | the same everywhere | | | | | |

## Ask ARO

A button on every Studio page, in the app and on the website. It opens a chat **over** the page, so the work there is untouched.
The server is told which Studio it was asked from (`place`), so "here" is understood. It doesn't get the page's contents, and the
prompt says so: ARO asks for what it needs. Such an answer never comes from the shared answer cache, and ARO doesn't send the user
to the Studio they are already in. The conversation is saved with the others.

## Handing work over

ARO Code or the Workspace meets work that another part makes, such as a film about the app it is building. It calls `hand_over` with the
place and a complete request: the goal in the user's own words, the facts and decisions that matter, what is finished, and the form
of the result.

1. The server checks the place and refuses a request that is too thin or holds a key or a password.
2. The user sees the whole request on a card with one button. **Nothing has started.**
3. A tap opens that Studio with the request in its box. The chat gets it as a message at once, because the user has just read it.
   Video and 3D Studio start from the user's own files, so there the request isn't filled in.

Only apps that show the card (`studioHints: true`) offer the tool to the model. Runs without a person watching (GitHub comments, background
builds that act alone) don't have it.

## Shared knowledge is not shared permission

- Memory is the user's own. It is read only when they switched it on, by their account, and never crosses to another user.
- A hand-over carries text the user can read. It carries no connection, key, file permission or approval: the other Studio asks for its own.
- An approval given in one Studio counts there only.
- The Workspace reads from connected accounts, so `read_webpage` there opens only addresses the user wrote or a web search
  returned. An address found inside a mail or a tool's result isn't opened: that is how a trick text would send private data out.
- Plans, credits and limits are checked on the server in every Studio, as before.

## Where it is in the code

| Part | File |
|---|---|
| Memory and field knowledge for every agent | `_shared/shared_mind.ts` |
| Places, the tool, the check, the "Ask ARO" context | `_shared/handover.ts` |
| Web tools of the Workspace | `_shared/web_tools.ts` |
| Key patterns (also used before a commit) | `_shared/secrets.ts` |
| App | `screens/ask_aro_screen.dart`, `widgets/handover_card.dart` |
| Website | `components/AskAro.tsx`, `components/HandoverCard.tsx` |
| Tests | `tests/shared_intelligence_test.ts`, `apps/mobile/test/message_queue_test.dart` |

## Not there yet

- A project's files and notes are not read by every agent. The chat uses the user's documents; ARO Code sees its repository.
- ARO Vision can't search the web or hand work over.
- A hand-over carries text and links, not files. A file in the Library is chosen again in the other Studio.
- "Ask ARO" doesn't see what is filled in on the page.
- How well the live model writes the request has not been measured. The tests check the code around it.
