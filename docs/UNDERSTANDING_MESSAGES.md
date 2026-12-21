# Understanding messages that were spoken, not written

People talk to ARO the way they talk to a person: they start in the middle, repeat themselves, mix three requests, and the
phone's voice typing changes words ("arrow" for ARO, "Net.js" for Next.js, "report" for repo). A model that answers such
a message straight away picks one word and runs with it.

## Every message

`SPOKEN_INPUT_RULE` (`supabase/functions/_shared/spoken.ts`) is in the prompt of the chat, ARO Code and Workspace: read the
whole message, put scattered pieces together, treat a complaint as a request for a change, do every request and not only the
first, and take a word that makes no sense here as the one that sounds like it.

## Long, unstructured messages

`looksSpoken` (`_shared/understand.ts`) finds them: 45 words or more with spoken fillers, many joined thoughts or very long
sentences. Code, logs, lists and well-formed text don't match. Such a message is read once on its own first, with the
user's model, into one JSON object:

```json
{ "meaning": "They want …", "requests": ["…", "…"] }
```

- ARO Code and Workspace say it: "Here is what I understood: …" with the list, then start working. The user can correct it.
- The chat shows a step, "Working out what you mean", then "Understood: …", which opens to the list.
- The model gets the reading next to the user's own words. The user's words always win.

The reading may take 12 seconds in the chat. If it fails, takes too long or returns nothing useful, the message goes on as it was.
Its tokens count like any other call. ARO Discuss doesn't use it.

Tests: `tests/big_jobs_test.ts` uses a real spoken message. How well a model reads such messages in other languages has not
been measured, so don't promise it.
