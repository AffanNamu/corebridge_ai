# Posters, flyers and covers

ARO draws posters with its own code, so every letter, date and number is exactly what the user wrote. A picture model
(ARO Image) paints letters and often misspells them; here the words are real text on top of a drawn picture.

It costs 0 credits: one short answer from ARO 1.5 and a few seconds of the sandbox. No GPU is used for drawing.

## What the user gets

- A poster, flyer, invitation, cover, square post, story or banner as a sharp PNG, and a **PDF for printing** in the right paper size.
- In the chat it appears as a picture with two buttons, *PDF* and *Download*. It is saved in the Library.
- Changes in plain words: "make it square and gold", "take off the cross", "change the time to 5 pm". Each change is a new
  version of the same item; the older one stays.

## How it works

1. `ai-router` sees that a poster, flyer, invitation or cover is asked for (`_shared/poster/ask.ts`). Only when the engine
   `poster.make` is switched on; otherwise the request goes to ARO Image as before.
2. ARO 1.5 fills in a small form (`_shared/poster/write.ts`): title, sentence, facts, colours, picture, letters, layout.
   It never writes code or HTML.
3. `_shared/poster/spec.ts` checks the form. `honest()` removes every number, day and link that the user did not say, and
   says so under the picture. It also removes a church, a cross, a mosque or a crescent unless the user named that faith:
   ARO does not guess anybody's religion.
4. `_shared/poster/page.ts` sets the page, `_shared/poster/art.ts` draws the picture. There are 16 (orbit, ribbon,
   horizon, blocks, crystal, circuit, leaves, city, sound, halftone, cloth, contour, flowers, rings, church, mosque), and
   6 small signs (cross, crescent, rings, heart, star, flower). Each one is drawn from a number, so two posters are not the same.
5. `_shared/poster/poster_runner.py` runs in the sandbox: Chromium draws the page, and the real picture is measured. Text
   outside the page, cut or overlapping text, and weak contrast (under 3:1 for large letters, 4.5:1 for small ones) are faults.
6. With a fault, `aro-jobs/poster_engine.ts` sets the page again: another layout, then without the sentence, then with fewer
   facts, at most 4 drawings. Whatever is left out is named under the picture. A poster that still has a fault is not given out.

Letters: ARO's own free fonts (Open Font Licence). Yoruba marks, Hausa and Fulfulde hooked letters, Adlam, Arabic, Chinese
and others use Noto, because the display fonts lack them.

## Tested

32 posters drawn with the real program: 10 everyday ones, 12 hard cases (Arabic, Yoruba, Hausa, Adlam, Chinese, emoji, very
long text, yellow on yellow) and 10 for weddings and worship. All without faults, contrast 4.8 to 18, 1 to 4 seconds each.
Tests: `supabase/functions/tests/poster_test.ts`, `assets_test.ts`, `apps/mobile/test/image_plan_test.dart`.

Not measured yet: how well ARO 1.5 itself fills in the form, because that needs the live system.

## The user's own pictures

A photo, a logo or a design they like can come with the request ("put this photo on a flyer for my shop"), or be a picture from
earlier in the chat ("use the picture you made"). At most three are sent, and one photo and one logo go on the poster.

1. `ai-router` keeps them in the user's own folder; `poster.make` gets `photo_paths`.
2. The vision model looks once (`_shared/poster/photo.ts`): may they be used, and is each one a photo, a logo or a finished design?
   Anything but a clear yes is a no. A finished design gives only its look and its words, never its picture.
3. ARO 1.5 gets one sentence about the photo, so that the colours suit it. It never gets the file, and what is on the photo is
   not a fact it may write.
4. `poster_runner.py` turns the photo upright, removes its hidden notes (place, camera) and finds the faces (YuNet). The page then
   places the photo so that every face is whole and free of words. If that fails, the words get their own half of the page.
5. The photo itself is never changed. The logo gets a plain ground only when it could not be seen without one.
6. When the photo has too few points for paper (under 110 an inch), the answer says so.

A change keeps them. "Remove the photo", "put my logo on it" and "use this photo" need no writing model. Asking for another drawn picture takes
the photo off.

Checked with real drawings: fourteen posters in all four layouts and five page shapes, with one face, a crowd, no people, a sideways phone photo
and three kinds of logo. Where words would have covered a face the check found it. Not measured yet: the look at the pictures by the live vision model.

## To switch it on

Deploy the functions, then apply `supabase/migrations/20270127000000_aro_posters.sql`. The sandbox needs nothing new.
After changing `poster_runner.py`: `deno run -A scripts/build_eda_runner.ts`.

The method (idea of the picture first, few elements, then refine) comes from Anthropic's `canvas-design` skill, Apache-2.0.
