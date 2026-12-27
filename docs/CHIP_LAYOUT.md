# Chip layouts

ARO draws a digital design that it has finished and tested as real silicon: cells, wires and every layer, up to the file a chip factory reads (GDSII).
**Status: built and tested from the finished design to the files. Not switched on: the machine has to run first ("Going live").**

- Tool: `supabase/functions/_shared/electronics/chip_runner.py`; pictures and page: `chip_studio.py`, run by Blender
- Job: `supabase/functions/aro-jobs/chip_engine.ts` (engine `electronics.chip`), with `_shared/electronics/chip_design.ts` (design out of the report, verdict, report)
- Machine: the one of the circuit boards (`infra/board/image/Dockerfile`), with LibreLane 3.0.19 (Yosys, OpenROAD, Magic, KLayout, Netgen) and the open 130 nm process SKY130
- Tests: `supabase/functions/tests/chip_engine_test.ts` with a recorded result; `infra/board/tests/chip.py` and `machine.py` with the real tools, run by
  `.github/workflows/board-image.yml` without a network

## Who decides what

No model is asked. The design comes out of the report of `electronics.design`, only when it passed all of its tests there (docs/ELECTRONICS_AND_CHIPS.md). The tools draw it and
measure it, and ARO works the verdict out again from every single number: a missing number is a fault, and the word "passed" of the tool is not enough.

| Check | Done by | Must be |
|---|---|---|
| Drawing rules of the process (DRC) | Magic, KLayout and the router, one after the other | 0 faults in all three |
| Silicon against circuit (LVS) | Magic reads the circuit back out of the drawing, Netgen compares | 0 differences |
| Two drawings of the same chip (XOR) | Magic and KLayout draw it separately, KLayout compares | 0 differences |
| Antenna rule (long wires that would harm a gate while the chip is made) | OpenROAD | 0 wires |
| Pins, load, edges | OpenROAD, OpenSTA; edges against the cell library's own limit, 1.5 ns | 0 faults |
| Speed: too slow, too fast | OpenSTA with the real wires, in nine conditions: slow, usual, fast silicon (100 °C at 1.6 V, 25 °C at 1.8 V, -40 °C at 1.95 V), each with low, usual and high wire load | 0 paths |
| Is it still the design? | Yosys and ABC: a proof, for every input and state, that each register of the finished netlist takes the same next value as in the code | no difference; when the proof takes too long, the report says so |
| Does it still do its job? | the design's own test bench, run again on the finished gates | every check passes, and the bench comes to its end |

**What is refused before anything is drawn.** Registers on a clock that is made inside the design: the speed is measured from the one clock at the edge, so theirs would
be measured wrongly. (Until 27 December 2026 such a design passed all nine checks.) Start values in the code: an FPGA loads them, silicon can't.

**How far the proof goes.** Before it compares, the code goes through the same rebuilding of state machines and adders as on its way to silicon, else no multiplier could be
compared in reasonable time. A fault in that one step would show in the tests, not in the proof.

**The clock.** The tool draws for the clock the design asks for. When this process can't reach it, the finished chip is measured once more at the clock it does reach, rounded to the
careful side, and the report, the chat and the picture say both: "It was designed for 100 MHz; this process gives 70 MHz." 130 nm is a process from about 2001; speeds of new factories are not possible in it.

A layout with a fault is saved as "Not finished" with its open points, and has no layout file.

## What the user gets

A report, a page with pictures (`sheet.jpg`), a short film (docs/DESIGN_VISUALIZATION.md), and one package: layout (`chip.gds`, and the same as the smaller `chip.oas`), gates, outline for a larger
chip (LEF), clock file, the settings to run it again, and every number. A large chip comes without `chip.gds`, because the way back from the machine carries 4 MB; `chip.oas` holds the same.

The pictures are made from the finished layout itself: its real metal, cells and vias, lit in a studio. The layers are drawn apart and coloured so that one can see them; the page says so.

In the chat, "design a chip that … and give me the GDSII" makes a plan of two jobs, design and silicon. "Now draw the silicon" does it for a design that is finished, and so does the button
**Draw the silicon** on its report. A design for an FPGA, or plain "write it in Verilog", stays code. While the engine is off, none of this is offered.

## What was measured

On 4 processor cores (26 December 2026).

| | Multiply-accumulate element (`infra/board/examples/mac_pe.json`) | 4 x 4 matrix multiplier for int8 (16 elements) |
|---|---|---|
| Cells after synthesis | 715 | 11,614 |
| Outline | 0.14 × 0.14 mm | 0.53 × 0.53 mm |
| Clock asked, reached in the worst condition | 100, 69.9 MHz | 50, 48.8 MHz |
| Faults in the nine checks | 0 | 0 |
| Own tests on the finished gates | 7 passed | 24 passed |
| Same as the code, proven | all registers, in 2 s | all 695 registers, in 43 s |
| Time, start to package | 224 s | about 1,100 s |

The time of the matrix multiplier is that of a run without a break under slightly weaker settings: it ended with 16 faults in slow silicon (2 gates that drove too much, 14 slow signals). With more to
spare in the repair of weak lines (`DESIGN_REPAIR_MAX_*_PCT` in `chip_runner.py`) there are none; that run was cut once by a restart of the computer, so its own time is not known.

`infra/board/tests/chip.py` also spoils a finished chip on purpose. Each time the check that has to see it does: a strip of metal too thin to make (KLayout), one drawing that differs from the other
(XOR), one gate in the circuit that is not the one in the silicon (Netgen), one wrong gate (the test bench and the proof). Wrong code and a design that is too large are refused before anything is drawn.

## Going live

The machine is the one of the circuit boards (docs/BOARDS.md, "Going live"), with the same endpoint and the same secret `BOARD_SANDBOX_URL`. What is different:

1. The endpoint must allow a job of 30 minutes. The image itself lets a command run for 25 (`ARO_REPO_SECONDS`); the code sandbox stays at five.
2. Price at $0.22 an hour for 4 cores (23 December 2026): about $0.02 for the small element and $0.07 for the matrix multiplier. Start-up and disk come on top. Not measured on RunPod yet.
3. Deploy `aro-jobs`, `ai-router`, `export-artifact`; then apply `20270126000000_aro_chips.sql`, after the one for boards, which switches it on.

Off again: `update public.aro_engines set status = 'off' where id = 'electronics.chip';`

## Limits

- **Checked by software. No chip was made or measured.** A chip engineer must look at it before money is spent.
- It is a **block**, not a whole chip: no pads for wires to the outside, no protection against static electricity (ESD). To be made it goes into a frame that has them, such as those of the shuttle
  runs for open chips, and through the factory's own checks.
- One clock, which comes from outside. At most 25,000 cells after synthesis. No analogue parts, and no ready-made memories: storage is made of flip-flops, so it is large.
- **SKY130 is not for products.** Its makers call the open files an experimental preview, not intended for production; they are for learning and for test chips.
- One process, SKY130 with the cells `sky130_fd_sc_hd`, 1.8 V.
- Power is an estimate with the tool's usual activity, not from the work the chip really does.
- Not checked: crosstalk between wires, ageing, testability after manufacture (no scan chain), and the safety margins a factory's customer would add.
- How many of ARO's own designs come through was not measured.
