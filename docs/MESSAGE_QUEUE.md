# Messages that wait while ARO works

Users can keep writing while ARO is busy. Each message they send waits in a numbered list above the box (1, 2, 3, 4…),
and ARO takes them one by one, in that order, when it finishes.

**Where:** ARO Code (repository chats), Workspace (no repository) and the normal chat, in the app and on the web.

## What the user sees

- The box and the Send button work while ARO works. Stop is next to Send.
- "Waiting · 3" with the messages numbered; a long list scrolls. Each one can be removed.
- When ARO finishes, message 1 is sent by itself and the others move up.

## When the next message starts by itself

Only when the work is really finished. ARO keeps the messages waiting, with a **Send next now** button, when:

- the user tapped Stop,
- the task ended with an error, a dropped connection or a pause that needs Continue,
- ARO waits for an approval or an answer. A new message would cancel the approval, so a waiting one is never sent
  over it. After the user answers and ARO finishes, the list goes on.

A long job finishes all its automatic rounds ([BIG_JOBS.md](BIG_JOBS.md)) before the next message.

If a waiting message can't be sent (for example, GitHub needs connecting again), it goes back to place 1.
When ARO opens another repository ([OPEN_FROM_CHAT.md](OPEN_FROM_CHAT.md)), the waiting messages go along.

## Limits

- The list is kept in the open screen, not on the server. Leaving the chat, starting a new one or closing the app drops it.
- Each message is one ARO request, the same as when it is sent by hand.

## Code

| Part | App | Web |
|---|---|---|
| The list | `widgets/message_queue.dart` | `components/MessageQueue.tsx` |
| ARO Code | `repo_agent_screen.dart` (`_queue`, `_sendNextWaiting`) | `CodeChat.tsx` (`queue`, `ready`) |
| Workspace | `workspace_screen.dart` | `CodeChat.tsx` |
| Chat | `chat_screen.dart` (`_sendOrQueue`), `chat_composer.dart` | `app/chat/page.tsx` (`sendOrQueue`) |

Tests: `apps/mobile/test/message_queue_test.dart`.
