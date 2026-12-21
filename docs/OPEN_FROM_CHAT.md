# Opening things by name from a chat

Users can name a repository or a mailbox in ordinary words, and ARO opens or reads it without a trip
through menus.

## "Open corebridge ai and fix the login"

**Where it works:** Chat, Code Studio Workspace (no repository) and a repository chat in ARO Code, in both the app
and the web.

**Which messages count.** A message counts only when it starts with an opening phrase. Messages without one, like
"what's in my repo", "use the repo tool" or a file path, never open anything.

- Opening phrases: *open*, *open up*, *switch to*, *go (back) to*, *move to*, *jump to*, *change to*,
  *work on/in*, *continue in/on/with*.
- "In the X repo, …" at the start also counts.

**How the name is matched** (`supabase/functions/_shared/repo_open.ts`):

1. ARO lists the user's connected repositories: up to 5 source connections (GitHub, GitLab, Bitbucket),
   first page of each. It does this only when the message asks to open something.
2. If the message has `owner/name` anywhere, that wins.
3. Otherwise the bare name after the opening phrase is matched. Separators and case don't matter, so
   "corebridge ai", "corebridge-ai", "CoreBridgeAI" and "corebridge_ai" all fit `corebridge_ai`.
4. The longest name that fits wins. If two of the user's repositories share the name (`acme/app` and
   `beta/app`), ARO asks which one to open.
5. If nothing fits, ARO says nothing about opening and answers as usual.

**What happens next:**

| Where the user asked | What ARO does |
|---|---|
| ARO Code (aro-agent, aro-studio) | Sends `{type:'open_repo', repo or choices, task, text}`, then ends the turn without calling the model. Asking for the repository that's already open does nothing. ARO doesn't open anything while it's waiting for an approval or an answer, or during a GitHub/CI run. |
| Chat (ai-router) | Adds `meta.openRepo` to the answer. The model is told the app shows an "Open in ARO Code" button (or asks which one), so it doesn't claim to have opened anything. |

**What the app and web do:**

- They open a new chat for that repository and show "Opened acme/app from Workspace."
- They start the rest of the message as the task, e.g. "fix the login". With no task, ARO asks what to do.
- Unsaved changes in the previous repository stay in that chat. A new chat that only asked to open something
  isn't saved.

**Carried context.** The conversation so far goes with the first message of the new chat (`carried`,
`carriedFrom`; at most 6,000 characters, newest kept). The server wraps it like this:

```
[Earlier in this conversation, in acme/app, before the user opened acme/site:]
…
[End of the earlier part. Files and changes from there are not in acme/site.]
```

This is how "do the same here" works across two similar repositories.

- App: `repo_picker.dart` (`openRepoFromChat`, `carriedConversation`)
- Web: `lib/open_repo.ts` (hand-off through `sessionStorage`, `?open=1`)

## "Open my Gmail and read today's messages"

This reads a mailbox; it doesn't open one in a browser.

**Requirements:** a Gmail or Outlook connection (Connections → Tool servers), with **Read messages** switched
on. ARO asks Google or Microsoft for read access only when Read messages is picked. Turning it on later starts
a new sign-in; drafting keeps working meanwhile.

**Which messages count.** Chat finds the mailbox from phrases like "my Gmail", "my email", "my inbox" or
"my Outlook". It then runs only read operations:

- `list_messages`: query, since_hours, unread_only, max 20
- `read_message`: one message

**When something's missing:**

- No mailbox connected: ARO says so and offers a Connect button.
- Only drafting allowed: ARO says reading is off and where to turn it on.

**Before going public:** Google treats `gmail.readonly` as a restricted scope. Using it with more than 100
users needs Google's verification and security assessment for ARO's own OAuth app (see
`ARO_SKILLS_PLATFORM.md`).

## Other connections

The same matching works for every connected tool server and API: name it in the chat ("check my Linear
issues", "what's on my Supabase project") and Chat runs its read-class operations.

Anything that writes, sends, deploys, pushes or spends money still goes through ARO Code or a Studio, with the
approval card shown for that operation:

- push, pull or merge requests: aro-agent
- Supabase SQL and settings, Firebase rules: service connections
- RunPod and AWS: official connectors with money controls
