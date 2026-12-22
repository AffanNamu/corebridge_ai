# The people of ARO Live Practice

Six people who **do not exist**. How the packs work: [docs/LIVE_CONVERSATIONS.md](../../docs/LIVE_CONVERSATIONS.md), section 4.

## Source and licence

Portraits: [Synthetic Identity Faces](https://huggingface.co/datasets/willalexm/synthetic-identity-faces) by willalexm,
version `ee3af7a4c93987f58db492149715ed6236c10729`, licence
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Its author made every face from a written description, without a
photograph of a real person, and screened them for likeness to public figures.

**Changes by ARO:** new names; cut to size and compressed; a mesh laid over the picture; the inside of the mouth taken from a
second picture of the same person; moved while speaking.

The licence asks for this credit, so it stays visible where the people are chosen, in the app and on the website.

The face models used to build the packs (MediaPipe, Apache-2.0) are not part of the app.

## Build

```
pip install pyarrow mediapipe opencv-python scipy numpy
python3 fetch.py people.json work/            # pictures and models, checked against sha256.json
python3 build.py people.json work/ ../../apps/web/public/avatars ../../apps/mobile/assets/avatars
```

`shapes.json` holds the mouth shapes; `supabase/functions/tests/avatar_test.ts` checks the packs. `fetch.py` has not been run
from start to end yet: the pictures of the present packs were downloaded with an earlier version of it.

## Another person

Only an AI-made person who does not exist, clearly grown-up, with a licence for commercial use and changes. Never a real
person, also not with their picture from the web or from a user.
