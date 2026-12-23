# Parts library and data sheets

ARO knows 20,888 real electronic parts: their pins, their packages, and the address of the maker's data sheet. When a question needs a
figure, ARO opens that data sheet, reads it, and gives the figure with the page it stands on. This is one piece of code for the
whole app, not a feature of Electronics Studio.

| Where | What it does |
| --- | --- |
| Chat | Parts named in the message (or in the one before: "and its maximum current?") are looked up before the answer. The data sheet is linked under it. |
| ARO Code, Workspace | The tool `look_up_part`, offered when the work is about hardware. |
| ARO Vision | Parts named by the user or read from the marking in a photo. Live talk gets the pins only, so that it stays fast. |
| Electronics design | Real parts of the brief go into the design turn, and each transistor and diode is tested against the maker's limits. |
| Electronics Studio | "Look up a part": search, pins, package, data sheet. |

## The library

`scripts/build_parts.py` turns the KiCad symbol library 10.0.9 into rows (212 libraries, 6,143 different sets of pins, about 28 MB in
the database). Nothing is added or guessed. Licence and attribution: `THIRD_PARTY_NOTICES.md`.

`20270124000000_aro_parts.sql` makes the tables and three functions, for the server only:

- `aro_parts_find`: the part behind a name as people write it. It says how sure that is: `exact`, `order` (an ordering code such as
  LM358N), `family` (names that begin the same way), `mention` (a board that carries it), or `none`. The model is told which.
- `aro_parts_search`: parts by what they do ("3.3 V LDO 500 mA SOT-223").
- `aro_part_get`: one part with its pins.

## The data sheets

`_shared/parts/sheet.ts` opens the PDF at the maker's address, puts the columns of its tables back in order, and picks the passages
that answer the question. Long sheets are read by their bookmarks, limits first, because a function has about two seconds of computing
time. A sheet stays in memory for an hour and is never stored. Only the address is asked for; nothing about the user is sent.

Some makers refuse programs (Analog Devices, Nexperia, NXP and others). ARO respects that, gives the link and asks the user to attach
the PDF.

**Quotes are checked by code.** After the answer, every figure with a mark like `[LM317 p. 6]` is looked for on that page. A figure
that isn't there is named under the answer.

## Limits of transistors and diodes

`_shared/parts/ratings.ts` reads voltage, current and gate voltage from the table of maximum ratings without a model. It reads tables
with a column for each part, tables with a row for each part, and rows that take more than one line. When a table can't be read
without doubt the answer is "not found". A second lock compares the value with the library's own description.

A design whose stated limit is higher than the maker's is tested against the maker's. The report says for each part where its limit
comes from: the data sheet and page, "typical", or why the sheet couldn't be read.

## What was measured

Against the makers' own sheets, opened on 23 December 2026:

| Check | Result |
| --- | --- |
| 39 everyday part names | 36 found. 2N2222, HC-05 and AD8232 are not in the source, and ARO says so |
| Questions on data sheets, tuned on | 22 of 22 passages held the answer |
| Questions on data sheets, not seen before | 14 of 14 that opened; 6 of 20 sheets were closed |
| Limits, 22 parts tuned on | 48 right, 3 not found, 0 wrong |
| Limits, 18 more parts | 38 of 43 found, none contradicts the library. The first run on them showed one wrong value (BC817) and unread ± signs; both were corrected, so this is no longer an unseen set |

These check the reading, not the model's answers. How well ARO's model uses the passages has not been measured yet.

## What it can't do

- Passives (single resistors and capacitors), prices and stock are not in the library.
- Scanned data sheets without text can't be read.
- Maximum ratings hold for the temperature and cooling the maker names. ARO quotes them; it doesn't work out the cooling.
- The simulation still uses general models of the parts, not the makers' own.

## Loading it

```
curl -LO https://gitlab.com/kicad/libraries/kicad-symbols/-/archive/10.0.9/kicad-symbols-10.0.9.tar.gz
python3 -I scripts/build_parts.py kicad-symbols-10.0.9.tar.gz parts/
```

Apply the migration, then run the numbered files in order. They can be run again. Without the tables every use fails softly: ARO
answers as before.
