# Circuit boards

ARO's board tool turns parts, pins and currents into a circuit board that KiCad's own checks accept, and writes the files a
factory needs. **Status: the tool works and is tested. ARO's model does not use it yet, and it is not live.**

- Tool: `supabase/functions/_shared/electronics/pcb_runner.py`
- Machine: `infra/board/image/Dockerfile` (KiCad 10.0.9, Freerouting 2.6.0, Java 25)
- Tests: `infra/board/tests/test_board.py`, run by `.github/workflows/board-image.yml` without a network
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
| Factory files | KiCad | only written when all of the above is true |

A fault in the design goes back in words, such as "U1.2 takes 3 to 3.6 V, but net +3V3 is 4.8 to 5.2 V". When the parts do not fit or
a connection stays open, the tool tries again with a larger board, unless the user fixed the size.

## The design file

```json
{"title": "...", "size": [60, 40], "holes": true,
 "parts": [{"ref": "U1", "symbol": "RF_Module:ESP32-S3-WROOM-1", "footprint": "RF_Module:ESP32-S3-WROOM-1", "value": "...", "mpn": "...", "near": "U2.3", "edge": "top"}],
 "nets": {"+3V3": ["U1.2", "C3.1"]},
 "unused": [{"pin": "U1.8", "why": "free GPIO"}],
 "volts": {"+3V3": [3.2, 3.4]}, "limits": [{"pin": "U1.2", "min": 3.0, "max": 3.6}],
 "currents": [{"net": "+3V3", "from": "U2.2", "to": {"U1.2": 0.5}}]}
```

`size` can be left out: ARO then works it out from the parts.

## What was measured

Two boards on 4 processor cores (23 December 2026). Placement ends by the clock, so each run gives another layout.

| | Sensor board (USB-C, ESP32-S3, BME280) | 24 V to 5 V supply, 3 A |
|---|---|---|
| Parts, connected pins | 21, 78 | 11, 25 |
| Board | 63 x 31 mm | 55 x 41 mm |
| KiCad errors, open connections, differences | 0, 0, 0 | 0, 0, 0 |
| Highest load on a track | 31% of its limit | 73% of its limit |
| Time alone, start to factory files | about 50 s | about 46 s |

The current calculation against the formula U = I ρ l / (w t): straight tracks within 1% (4.6% on a track 3 mm wide), slanted tracks
4 to 9% too high, which is the careful side, a plated hole within 0.2%.

The tests also show that wrong designs are refused, that a board too small for its parts gives no factory files, and that a track
taken out of a finished board is noticed.

## Limits

- **Computed and checked by software. No board was built or measured.** An engineer must look at a board before money is spent on it.
- Two copper layers. No four-layer boards, no parts on the back.
- Not checked: heat of the parts themselves, radio and interference (EMC), signal quality of fast lines (USB lines are not routed as a
  pair with a set impedance), distances for mains voltage. **Not for mains voltage.**
- Voltages and pin limits are only compared where the design states them. `result.json` says how many were stated.
- Whether the circuit does its job is a question for the simulation (docs/ELECTRONICS_AND_CHIPS.md), not for the board check.
- Larger boards than the two above were not tried. How often ARO's model writes a good design was not measured.
- The pictures show the bare board. KiCad's 3D models of the parts are not installed.

## Next

1. The engine `electronics.board` in `aro-jobs`: ARO picks parts from its library with their real pins, submits the design, corrects what
   the tool finds, and saves the board with its pictures, schematic, KiCad project and factory files.
2. A board machine on RunPod that costs nothing while idle, from the image above (needs the owner's approval).
3. Electronics Studio in the app and on the website: the board, its checks, downloads.
4. USB and other fast lines as pairs, four layers, 3D models of the parts.
