# Memory and compaction

ARO keeps long conversations going without forgetting how they started. Two parts do this: chat memory, which is
kept on the server for each conversation, and a session log that the agents (ARO Code and Workspace) keep.

## Chat memory (`_shared/conversation_memory.ts`, `ai-router`)

- **Per conversation, per user.** It is stored in `aro_conversation_memory` (migration
  `20270117000000_aro_conversation_memory.sql`) and keyed by user and conversation id. The app and the web already
  send `conversationId`. Requests without an id work exactly as before.
- **When it compacts.** After ARO answers, it counts the messages that are not in the memory yet. If there are more
  than 24 (`TRIGGER`), the oldest of them are folded into the notes. The newest 12 (`KEEP`) stay as they are. A fold
  always ends on an ARO answer, so a question is never split from its answer. The model that just answered writes
  the notes: headings and short notes, at most 450 words, holding facts, numbers, names, files, decisions,
  preferences and open questions.
- **How it is used.** On the next request, every message up to the last one the memory covers is replaced by the
  notes, which go into the system prompt under "Memory of the earlier part of this conversation". The web sends only
  its newest 30 messages; nothing is lost, because messages are folded in before they fall out of that window.
- **Compacting on request.** "/compact" or "compact this conversation" compacts right away, keeping the newest 4
  messages. ARO then says what it kept.
- **What the user sees.** A work step reads "Compacted N earlier messages into this chat's memory". The chat itself
  still shows every message.
- **Privacy.** Memory rows are deleted with the account (`aro_account_tables`). Rows untouched for 180 days are
  cleaned up.

## Agent session log (`aro-agent/state.ts`)

- **Before.** When a session outgrew the model's window (250k characters, or less for small models),
  `compactTranscript` silently dropped the oldest steps.
- **Now.** The dropped steps become a short log, added to the task message under "Session memory". It records what
  the user said, what ARO said, each tool ARO ran (with its path, query or command) and how each one went (✓ or ✗,
  plus the start of its output). When compaction happens again, the same log grows; there is never a second one.
- **Size.** The log is capped at about a tenth of the window. When it has to shrink, old step lines go first and the
  user's own instructions are kept longest.
- **Compacting on request.** "/compact" in ARO Code or Workspace folds every step except the newest few into the log
  right away (`compactSession`). A status line says how many messages were folded, and the model then lists the main
  points it kept.
- **No extra cost.** The agent log is built without a model call, so compaction never slows a run or adds cost.

## Tests

`supabase/functions/tests/conversation_memory_test.ts` covers:

- folding after an answer;
- notes replacing old messages, whether the app sends the full history or the web sends a window;
- per-user isolation;
- "/compact";
- the agent session log: kept user lines, a single log across compactions, and `compactSession`.
