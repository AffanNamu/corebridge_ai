# A button to the right Studio

People who just installed ARO don't know there is an ARO Code. When they ask the chat for an app, or talk about programming,
a card under the answer takes them there with one tap. The other Studios work the same way.

## What the user sees

- They want something made ("I want to build a delivery app"): **Build it in ARO Code**.
- They talk about the subject ("my app crashes when I open the database"): **Open ARO Code**.
- The card has a ✕. A Studio closed once is not offered again in that chat.

| Studio | Opens with |
|---|---|
| ARO Code | ARO asks which repository (or a new one, or none), then starts the request there with this chat's last messages. Without a repository, the request is in the box, ready to send. |
| Music, Image, Research | The request in the box. Nothing starts until the user taps the Studio's own button. |
| ARO Vision | The start page with the camera and photos, or, for "continue the board", that project where it stopped ([VISUAL_INTELLIGENCE.md](VISUAL_INTELLIGENCE.md)). Only for apps that send `visualProjects: true`. |
| Live Practice | The set-up with this chat as the preparation, and the kind of conversation already chosen ([LIVE_CONVERSATIONS.md](LIVE_CONVERSATIONS.md)). Only for apps that send `practice: true`. After an earlier practice of the same conversation: its difficult questions again, or its feedback, for apps that send `practiceSessions: true`. |
| Video, 3D | The Studio's page (they start from the user's own files). |

## How it works

`studioHint()` in `supabase/functions/_shared/studio_hint.ts` reads the user's newest message, with rules and no model call:

- After a word like *build*, *make*, *write* or *fix*, the **first** thing named decides: "build an app that makes videos" is ARO
  Code, "create a video for my app" is Video Studio.
- Otherwise a clear programming word (Flutter, SQL, "null pointer", a code block) or two weaker ones (app + crash) count.
  One weak word doesn't: "is a python dangerous" and "Taylor Swift" are not about code.
- "Recommend an app for learning English" is about using an app, so there is no card.
- A short "yes, do it" is read together with the message before it.

The answer's `meta.studio` carries `{studio, label, want, task}`, and the model is told what the button does, to answer first, to
mention it in a sentence, and never to say it already opened anything.

There is no card when ARO already offers to open a repository by name ([OPEN_FROM_CHAT.md](OPEN_FROM_CHAT.md)), when the
request becomes a job in the chat itself (a picture, a video, a song, a report), while discussing a text, or for questions
about ARO itself. The app and web send `studioHints: true`; older app versions have no card, so ARO doesn't mention one there.

**Limits.** The rules know English words. A request written fully in another language gets no card unless it uses such words
("ina so a gina min app" does not count yet). Studios that are not built yet are never offered.

App: `widgets/studio_card.dart`. Web: `lib/studio_hint.ts`, `app/chat/page.tsx`. Tests: `supabase/functions/tests/studio_hint_test.ts`,
`connect_phase_c_test.ts`, `apps/mobile/test/message_queue_test.dart`.

The way back, from ARO Code or the Workspace to another Studio, is in [SHARED_INTELLIGENCE.md](SHARED_INTELLIGENCE.md).
