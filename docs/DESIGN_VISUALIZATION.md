# Design visualization: explanations that move

"Show me how an 8-bit processor works" gives a short film of about 15 seconds in a few steps. The user can turn the drawing,
jump to a step, change one step or the whole film, choose how it looks, and ask for an MP4. A circuit or chip that ARO designed and tested gets such a film too, drawn
from its own data. The subject can be from any field of engineering (a gearbox, a bridge, how steel is made). The checked lessons are
about chips and electronics; other subjects are written by the model and are labelled as concept drawings.

## How it works

1. **The question** is recognised in the chat (`_shared/explain/ask.ts`) or comes from "How it works" in the Electronics Studio.
2. **The explanation** (`FilmSpec` in `scene.ts`) says which parts there are, what connects them and what each step shows.
   It comes from one of three places:
   - a lesson that was written and checked by hand (`library.ts`, 12 of them), when it answers the question;
   - ARO's own model, through the same gateway as every other job (`write.ts`), at most 3 tries;
   - the results of the engineering tools for a tested design (`from_design.ts`) or a circuit board (`from_board.ts`: its parts, the way of
     the current, its temperatures and the checks; ready, used as soon as ARO makes boards). No model is involved.
3. **The checks** (`problems`) refuse what can't be drawn, what is too full, and a concept that claims to be measured.
4. **The layout** (`compile`) places the parts, runs the wires around them and sets the length of each step. No model places anything.
   A vertical video turns a wide drawing upright.
5. **The player** draws it. The same second always gives the same picture, so the app, the website and the video renderer share it.
   - `stage.js` is the film set: solid parts with rounded edges, one lens, a key light with soft shadows, reflections, light that runs
     along the wires, and a background that falls out of focus behind what a step is about. It is WebGL 2 without any library.
   - `player.js` moves the camera and draws everything that must stay sharp on top: words, numbers, titles and charts.
   - Where the stage can't work (no WebGL 2, lost graphics, the line drawing look), the player draws flat shapes instead, with the same
     parts, words and numbers. A device that can't keep up gets fewer points, then plainer edges, then the flat drawing.
   - A real board shows only copper that the film holds. Decorative tracks are left out, because somebody could take them for a design.
   After a change run `deno run -A scripts/build_explain_player.ts`.

No image or video model is used, and nothing is sent to an outside service. A generated film clip could not promise that a part
looks the same in the next step, or that a number is right.

## What a picture may claim

Every step carries one of three labels. The code sets it, never a model:

| Label | Meaning | Comes from |
|---|---|---|
| Concept drawing (dashed) | Shows an idea. Not a product, nothing was measured. | Lessons and the model |
| Drawn from the design | The blocks and wires that are really in the design | Yosys, from the code |
| Results of the tools | Numbers, signals and curves from a run | Icarus Verilog, ngspice, SymbiYosys, nextpnr |

A design that is not finished gets a film that says so. Every design film ends by saying that nothing was built or measured. Films from a
design can't be rewritten in words, because their content is not an opinion; only their look can change. `aro-assets` shows a film as more than a concept only
when a job of ARO made it.

## How it looks (`look.ts`)

A film can have any background (one colour, a fade, a grid, dots, stars, a circuit pattern), any colour for the board, the parts, the wires
or a single part, a finish (plain blocks, a real board with chips, coils and sockets, a line drawing, glass, neon), a speed, larger words and
a view from above.

- **Ordinary wishes need no model.** "Blue board, white background, black chips with pins, slower" is read by `readLook` and done at once.
  Wishes in other languages, or that change more than the look, go to the model.
- **Words stay readable.** `paint` works out the colour of every word from the colours chosen, to a contrast of at least 4.5 to 1. A wish for
  yellow words on white can't be made.
- **Only colours and known names get through** (`cleanLook`). What a model or a stored file says never reaches the page as code.
- **Real shapes** come from the name of a part (`shapeOf`): a motor is round, a gear turns, a chip has pins. They are drawings of the kind of
  part, not of its exact package.
- Nobody asked for a look: ARO varies its own, so that not every film is the same.
- Not possible yet: the user's own picture as the background.

## Changing the whole film

In the studio ("Change the film", with ready looks) or in the chat right after a film ("make the background white"):

| Film | What can change |
|---|---|
| Concept | Everything: subject, parts, steps, words, language, look. A new version of the same item. |
| A tested design | The look. Its words and numbers stay as the tools found them. The changed film is an item of its own, and the design's report stays as it is. |

If the rest of a wish can't be drawn after 3 tries, the part about the look is still done. After a video, the chat changes the film and makes
the video again. If anything else was made or code was written since, the chat answers as usual.

## Changing one step, and what is reused

- "Change this step" makes a new version of the same item. The other steps stay as they are; the old version stays in the history.
- An MP4 is rendered step by step (`explain.video`). Each rendered step is stored under a mark made from everything that decides its
  pictures. The next video of that user takes the unchanged ones as they are. A changed step also renders the one after it, because
  that one starts from its last picture.
- Stored steps are in the user's own folder (`<user>/films/`). Nothing is shared between users.
- When the words don't fit in the old length, the camera's path changes and every step is rendered again.

## Cost

Playing costs nothing: the device draws it. Measured here on 4 processor cores (not on the live sandbox yet):

| | |
|---|---|
| One step of 3.1 to 4.1 s, 1080p, 30 pictures a second, on the stage | 90 to 99 s of work |
| A whole film of 17.9 s on the stage | about 8 minutes of work (it was 75 s with flat shapes) |
| Time limit of one step | 540 s |
| Neighbouring pictures across the four joints of a film | SSIM 0.991 to 0.994; 0.991 is the middle value inside the steps too, so the joints can't be seen |
| Checked lesson | no model call |
| Written explanation | one model call, at most three |

Each video stores its own figures in `work`: steps, rendered, reused, failed, seconds of rendering, and seconds per step. A job stops for good after more
than 2 failed renders, however many steps it has. Videos are made only when the user presses the button. The price of a second on the live sandbox, storage and
traffic are **not measured yet**, so no price or allowance is set here.

## Plans

`aro_plan_engines(plan_id, engine_id, daily_limit)` says which plans include which kind of job, for any engine. It is checked on the server
when a plan of jobs starts, before anything is charged. The table is **empty**: then everybody may use it. The owner decides with rows, for example:

```sql
insert into public.aro_plan_engines values ('<plan id>', 'explain.video', 20);
```

From that moment only the listed plans have it. Others read which plan includes it, nothing starts, and the chat still explains the subject in words.
Failed and cancelled jobs don't count for the day. Prices belong in the financial model, not here.

## Where it shows

| | Website | App |
|---|---|---|
| Player, steps, change a step, make a video | `components/ExplainFilm.tsx` | `widgets/explain_film.dart` |
| In a chat answer | `ChatResult.tsx` | `chat_result.dart` |
| Electronics Studio, "How it works" | `electronics-studio/page.tsx` | `electronics_studio_screen.dart` |

The page that plays a film can't load or send anything: a closed content policy, and on the website a frame without rights to the
site around it.

## Switching on and off

1. Deploy `aro-jobs`, `ai-router` and `aro-assets`.
2. Apply `20270123000000_aro_explain.sql`.

Off again: `update public.aro_engines set status = 'off' where id in ('explain.film', 'explain.video');` The chat then explains in
words, and films that exist still play. Rendering and joining
use modes that the sandbox had before; they have not been run there with a film yet.

## Limits

- How good the explanations of ARO's own model are has **not been measured**. It needs live runs.
- There is no sound in the videos yet.
- Parts are blocks or typical shapes (chip, coil, diode, capacitor, socket). They are not the exact package of a part, and a film
  does not show the real layout of a board or chip; the board and chip tools make their own pictures of those.
- 3 to 7 steps, up to 40 parts. A larger subject is better asked in several parts.
- Mechanical, building and science subjects can use the same format, but no lessons or data sources exist for them.
