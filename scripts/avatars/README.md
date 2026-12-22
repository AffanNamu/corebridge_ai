# The people of ARO Live Practice

Seven people who **do not exist**. How the packs work: [docs/LIVE_CONVERSATIONS.md](../../docs/LIVE_CONVERSATIONS.md), section 4.

## Source and licence

Portraits of six of them: [Synthetic Identity Faces](https://huggingface.co/datasets/willalexm/synthetic-identity-faces) by willalexm,
version `ee3af7a4c93987f58db492149715ed6236c10729`, licence
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Its author made every face from a written description, without a
photograph of a real person, and screened them for likeness to public figures.

The seventh, **Auwal** (`portraits/auwal.jpg`), was made with ChatGPT's picture generator on 22 December 2026 and given by the
owner of ARO, who confirmed that no photograph of a real person was used. OpenAI's terms give the maker of a picture its rights.

**Changes by ARO:** new names; cut to size and compressed; a mesh laid over the picture; further pictures of the same face
(21 mouths, closed eyes, a smile, the head turned) made with LivePortrait; moved while speaking.

The licence asks for this credit, so it stays visible where the people are chosen, in the app and on the website.

The models used to build the packs are not part of the app: MediaPipe (Apache-2.0) finds the face, and
[LivePortrait](https://github.com/KlingTeam/LivePortrait) (MIT, © 2024 Kuaishou Visual Generation and Interaction Center) makes
the further pictures. How a mouth moves was learned with [Ditto](https://github.com/antgroup/ditto-talkinghead) (Apache-2.0,
Ant Group; `scripts/voice/mouth_examples.py`); nothing of it is in the app. LivePortrait's own face finder, InsightFace, is not for commercial use, so it is **not** used here.

## Build

```
pip install pyarrow mediapipe opencv-python scipy numpy onnx onnxruntime
python3 fetch.py people.json work/            # pictures and models, checked against sha256.json
python3 expressions.py people.json work/      # 32 pictures of each person, about 4 minutes a person without a graphics card
python3 build.py people.json work/ ../../apps/web/public/avatars ../../apps/mobile/assets/avatars
```

`mouth.json` says which movements the grid of mouths is made of. It comes from `scripts/voice/mouth_train.py`, which keeps it when it
trains again: a change needs new pictures of everybody.

`shapes.json` holds the sounds and the mouth's places for 15 sentences, so that the app and the website read them alike (write it again
with `deno run -A scripts/avatars/shapes.ts` after a change); `supabase/functions/tests/avatar_test.ts` checks the packs. `fetch.py` has not been run
from start to end yet: the files of the present packs were downloaded by hand and have the same hashes.

## Another person

Only an AI-made person who does not exist, clearly grown-up, with a licence for commercial use and changes. Never a real
person, also not with their picture from the web or from a user.
