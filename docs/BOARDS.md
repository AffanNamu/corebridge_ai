# Circuit boards

ARO's board tool turns parts, pins and currents into a circuit board that KiCad's own checks accept, and writes the files a
factory needs. **Status: built and tested from the request to the files. Switched on live on 28 December 2026; the first design from a real chat is still to be checked.**

- Tool: `supabase/functions/_shared/electronics/pcb_runner.py`
- Pictures: `supabase/functions/_shared/electronics/board_studio.py`, run by Blender
- Job: `supabase/functions/aro-jobs/board_engine.ts` (engine `electronics.board`), with `_shared/electronics/board_design.ts` (form for the
  model, checks, verdict, report) and `board_parts.ts` (ordinary parts)
- Machine: `infra/board/image/Dockerfile` (KiCad 10.0.9, Freerouting 2.6.0, Java 25, Blender 4.2.23), with the job handler of the code sandbox. It also
  holds the chip tools (docs/CHIP_LAYOUT.md)
- Tests: `supabase/functions/tests/board_engine_test.ts` with recorded answers of KiCad (`scripts/record_boards.ts` makes them);
  `infra/board/tests/test_board.py` and `machine.py` (a job through the handler), run by `.github/workflows/board-image.yml` without a network
- Example designs: `infra/board/examples/`

## Who decides what

The model decides the **design**: which parts, which pin on which net, how much current flows, which voltages are allowed. It gives
that as data. Everything after it is done by programs, and the verdict is theirs.

| Step | Done by | Must be true to go on |
|---|---|---|
| Design check | ARO | every part and footprint exists, every pin is on one net or has a reason to stay open, supplies fit what a pin takes, capacitors have at least 20% spare voltage |
| Schematic | ARO writes, KiCad checks (ERC) | 0 errors |
| Netlist | KiCad reads the schematic back | the same as the design, pin by pin |
| Placement | ARO, simulated annealing on the real outlines, four starts at once | nothing overlaps; plugs at their edge, antenna free |
| Tracks | Freerouting; widths from IPC-2221 (10 degrees warmer), at least 0.5 mm from 0.3 A | |
| Ground | poured on both sides, joined at many places and around large ground pads | |
| Board check | KiCad (DRC), pours filled again, schematic compared | 0 errors, 0 open connections, 0 differences |
| Current | ARO, the direct current solved on a 0.1 mm grid | no track or via over its IPC-2221 limit (20 degrees warmer) |
| Heat | ARO, the steady temperature of both copper sheets, the board and every plated hole | no chip over the limit from its data sheet, no place over 105 °C |
| Layout review | ARO, geometry only | notes, no verdict: capacitors close to their pins, fast lines over ground, size of the switching loop |
| Factory files | KiCad | only written when all of the above is true |
| Files read back | ARO, with a reader of its own that shares nothing with KiCad | the copper in the files joins exactly the pins of the design, no copper is missing or too much against the checked board, every hole and size is there, no pad is under the mask, the outline is closed; else the files are deleted |

The reader fills copper areas with a method of its own (`fill()` in `pcb_runner.py`). Until December 2026 it used the drawing library's polygon. In the
version on the board machine (Pillow 11.1), a cut that lay exactly on a row of the grid was drawn as a thin line right across the holes of the area:
copper that isn't there. In a real board file that made 1,090 wrong points, and one run in GitHub's tests refused the sensor board for a short that KiCad's
own check didn't have. Such a fault can only refuse a good board, never pass a bad one, but it cost the user a board. A test now holds the cut exactly on a row.

A fault in the design goes back in words, such as "U1.2 takes 3 to 3.6 V, but net +3V3 is 4.8 to 5.2 V". When the parts do not fit or
a connection stays open, the tool tries again with a larger board, unless the user fixed the size. When the board gets too warm, it is made larger too, because the copper of the board is the heat sink of its parts.
Large pads of warm parts get 4 mm more copper around them.

## From a request to a board

1. **Parts.** The model names the chips it wants. ARO looks each one up in its parts library (docs/PARTS_LIBRARY.md) and gives back the real pins, the package
   and passages of the data sheet. For a part the library does not have, it offers the nearest ones it does have. Some fifty kinds of ordinary parts
   (resistors, capacitors, plugs, buttons) have short names; a test checks every one with KiCad.
2. **Design.** The model submits parts, connections, voltages, limits, currents, heat, requirements and assumptions. Refused before a machine starts: a part that was not
   looked up, more than 60 V, a chip whose supply has no voltage or no limit, a regulator without its heat, no currents.
3. **Check.** The board machine does everything in the table above. Faults go back to the model, up to 5 rounds. It may not make the examination easier: the limits of the same part,
   the load of an output and the temperature of the air stay as they were first given.
4. **Result.** A report, a picture sheet, a short film, and one package: KiCad project, schematic as PDF, Gerber and drill files, parts list, positions. A board with a
   fault is saved as "Not finished" and has no factory files.

The verdict is worked out again from the single results; the word "passed" of the tool is not enough. Free pins of a chip (in/out and outputs) may stay open
without a word, and the report lists them. Supply pins and inputs never may.

Asked for in the chat ("design a circuit board for …") or in Electronics Studio, "Circuit board". While the engine is off, the chat offers a tested circuit and
says that it can't make the board.

## The pictures

A board that passed is photographed in Blender: the real copper, print and pads from KiCad, with the parts on it, in a dark studio (`hero.png`), and flat from
the front and the back. The sheet (`sheet.jpg`) puts these on one page with the figures and the temperatures.

- **Colour:** black, blue, green, white, purple or red, when the user asks for one (`colour` in the design); otherwise black. Pads are gold. Gerber files carry no
  colour: the READ ME says to choose it when ordering.
- **Shapes:** from KiCad's library. For a part without one, a plain body of the right size is drawn (USB sockets, coils, pin rows, potentiometers, cans, crystals, chips).
  The part number is written on chips and coils, without any maker's logo. The sheet says that shapes are for illustration.
- **Camera:** from the front left or front right, whichever hides fewer parts behind tall ones.
- **Time:** about 60 s of the 265 s on four cores, and less when the design took longer. When less than a minute is left, or Blender fails, KiCad's own plain pictures
  take their place. The verdict and the factory files are ready before the first picture and never depend on one. A board with a fault gets the plain pictures.

## Going live

1. Publish the image: start the workflow "Board tool" by hand with `publish` (a public package `aro-board`). **Done 27 December 2026:** `ghcr.io/affannamu/aro-board@sha256:1fbd0ac903f0551e96cadce28e87fd79c349d222656a04a08924b81a3befb3cc` (2.6 GB to download).
2. RunPod: a serverless **CPU** endpoint with 4 cores from that image, 0 to 1 workers, so nothing is paid while idle.
   Price on 23 December 2026: $0.055 for each core and hour (`cpu5g`), so $0.22 an hour while it works. The supply board took 55 s on GitHub's
   machine without the photographs, about $0.004 for one check; five rounds, about $0.02. The photographs of the board that passed add about a minute, $0.004. Start-up and disk come on top.
   **Done 27 December 2026:** endpoint `yb198w7voxjujc` (`aro-board-cpu`; `cpu5g`, else `cpu3g`; 0 to 1 workers; stops after 5 s without work; 30 minutes at most for a job; no secrets in it).
   Measured with the supply board: passed every check, 141 s of work with the photographs, about $0.009; the very first start took 116 s because the image had to be downloaded.
3. Supabase secret `BOARD_SANDBOX_URL` = `https://api.runpod.ai/v2/yb198w7voxjujc`. **Set 28 December 2026.** The key is `BOARD_SANDBOX_API_KEY`, else `SANDBOX_API_KEY`, else `ARO_MODEL_API_KEY`; it must be allowed to use this endpoint.
   Without the address a board fails, so step 4 waits for it.
4. Deploy `aro-jobs`, `ai-router`, `export-artifact`; then apply `20270125000000_aro_boards.sql`, which switches it on. **Applied 28 December 2026.**

Off again: `update public.aro_engines set status = 'off' where id = 'electronics.board';`

## The design file

```json
{"title": "...", "size": [60, 40], "holes": true,
 "parts": [{"ref": "U1", "symbol": "RF_Module:ESP32-S3-WROOM-1", "footprint": "RF_Module:ESP32-S3-WROOM-1", "value": "...", "mpn": "...", "near": "U2.3", "edge": "top"}],
 "nets": {"+3V3": ["U1.2", "C3.1"]},
 "unused": [{"pin": "U1.8", "why": "free GPIO"}],
 "volts": {"+3V3": [3.2, 3.4]}, "limits": [{"pin": "U1.2", "min": 3.0, "max": 3.6}],
 "currents": [{"net": "+3V3", "from": "U2.2", "to": {"U1.2": 0.5}}],
 "ambient": 25, "heat": [{"ref": "U2", "watts": 1.02, "inside": 15, "max": 125}],
 "fast": ["USB_DP"], "loops": [{"name": "input loop", "pins": ["C2.1", "U1.1", "D1.1", "C2.2"]}]}
```

`footprint` can be left out: the one that KiCad's library names for the part is taken. With `"free_io": true`, free in/out and output pins need no entry in `unused`. `size` can be left out: ARO then works it out from the parts and their heat. `inside` is the data sheet's thermal resistance from the chip to
its pad in °C per watt, `max` the highest temperature allowed in the chip.

## What was measured

Two boards on 4 processor cores (23 December 2026). Placement ends by the clock, so each run gives another layout.

| | Sensor board (USB-C, ESP32-S3, BME280) | 24 V to 5 V supply, 3 A |
|---|---|---|
| Parts, connected pins | 21, 78 | 11, 25 |
| Board | 63 x 32 mm | 65 x 48 mm |
| KiCad errors, open connections, differences | 0, 0, 0 | 0, 0, 0 |
| Highest load on a track | 31% of its limit | 73% of its limit |
| Hottest place at full load, in still air of 25 °C | 93 °C | 93 to 103 °C |
| Time alone, start to factory files | about 50 s | about 55 s |

The current calculation against the formula U = I ρ l / (w t): straight tracks within 1% (4.6% on a track 3 mm wide), slanted tracks
4 to 9% too high, which is the careful side, a plated hole within 0.2%.

**Heat.** An evenly warmed plate and a strip warmed at one end agree with their formulas within 0.2 and 0.6 °C. Against the maker's figures for an
LM2596S (TI SNVS124G, 7.4: 30 and 20 °C per watt on two copper areas) the tool says 37 and 24, so 19 to 24% too warm, which is the careful side.
On very little copper (0.5 square inches) it is 65% too warm, because the heat that a part gives to the air itself is left out.

This check was worth it at once: the first 24 V supply (55 x 41 mm) passed every rule of KiCad and the check of its
currents. At full load its hottest place would have reached about 141 °C.

The tests also show that wrong designs are refused, that a board too small for its parts gives no factory files, that a board which
gets too warm gives none either, and that a track taken out of a finished board is noticed.

They also damage finished factory files, while the board itself stays right: a track missing, a line across everything, front and back swapped, holes
missing or too small, a pad under the mask, an outline that ends too early. The reader names each one.

## Limits

- **Computed and checked by software. No board was built or measured.** An engineer must look at a board before money is spent on it.
- Two copper layers. No four-layer boards, no parts on the back.
- Heat: still air, no case around the board, no heat sink, no fan. The watts of each part come from the design. Parts without watts count as cold,
  and the heat of the tracks is left out.
- The layout review finds weak places. It does not say that a board would pass an emission test.
- Not checked: radio and interference (EMC) by calculation, signal quality of fast lines (USB lines are not routed as a
  pair with a set impedance), distances for mains voltage. **Not for mains voltage.**
- Voltages and pin limits are only compared where the design states them. `result.json` says how many were stated.
- Whether the circuit does its job is a question for the simulation (docs/ELECTRONICS_AND_CHIPS.md), not for the board check.
- Larger boards than the two above were not tried. How often ARO's model writes a good design was not measured.
- The pictures prove nothing. Parts without a shape in KiCad's library are shown as plain bodies; heights that the name does not give are estimated.

## Next

1. Going live, as above (needs the owner's approval), then a measurement: how many of ARO's own designs pass, and after how many rounds.
2. Simulation of the circuit before the board (docs/ELECTRONICS_AND_CHIPS.md), so that both come from one request.
3. USB and other fast lines as pairs, four layers, 3D models of the parts.
4. A change of a finished board in words. Today a change means a new design.
