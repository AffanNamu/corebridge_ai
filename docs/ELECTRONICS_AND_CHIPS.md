# Electronics and chips

ARO designs circuits and digital chip blocks, and real engineering tools decide whether they are right. The model writes; the
tools judge. This page is the audit, the plan and the honest limits (specification "General Intelligence, Domain Routing &
Specialized Engineering", section 11). General behaviour across subjects: [GENERAL_INTELLIGENCE.md](GENERAL_INTELLIGENCE.md).

**State: built and tested, not switched on.** Nothing below reaches users until the three steps under "Deployment" are done.

## What is claimed, and what shows it

A design is called "tested" or "proven" only from the output of a tool that ran on exactly that design. The verdict is worked out
in code (`_shared/electronics/design.ts`, `judge`) from the tools' numbers. The model never gives it.

### Digital designs (SystemVerilog)

| Step | Question it answers | Tool |
|---|---|---|
| Code check | Are there faults such as lost bits, latches or missing drivers? | Verilator |
| Simulation | Does it give the expected results, with unknown values made visible? | Icarus Verilog |
| Second simulation | Does another simulator by other people agree, and which lines do the tests reach? | Verilator |
| Independent model | Does it do what the contract says, as someone else understood it? A separate turn writes a model of each block in Python from the contract alone; 5,000 random clock cycles with resets are compared | Python, Icarus Verilog |
| Random power-up | Does it still work when the registers wake up with anything in them, as in a real chip? Four starts | Verilator |
| Two clocks | Is every signal that goes from one clock to another protected? An unprotected one is a fault; the others are listed with what protects them | Yosys, ARO follows the wires |
| Synthesis | Can it be turned into gates, and how many? | Yosys with slang |
| Tests on the gates | Do the gates do the same as the code? | Icarus Verilog |
| Proof | Are the rules true for **every** input and **every** state? | SymbiYosys (ABC PDR and Yices) |
| Planted faults | Would the tests and rules notice a wrong gate? Up to 16 faults are put in, one at a time | Yosys |
| Place and route | How fast is it on a real chip type, with the real distances? | nextpnr, Lattice ECP5 LFE5U-85F, speed grade 6 |
| Built and measured | Always "Not done" | none |

Large designs are made block by block (at most 12). Each block has a contract, its own tests and its own rules, and must pass
before the next is built on it. At the end every block is checked again inside the finished design.

What makes a proof worth something here:
- A proof made under assumptions that can't happen counts for nothing: a separate run must show twelve possible clock cycles.
- Different clock edges are counted from the netlist, because a proof that treats two clocks as one can be false.
- "Proven for the first 20 cycles" is reported as that, never as "proven".
- What the proof takes for granted is printed in the report.
- Between rounds the model can't remove or weaken a requirement, a check or a rule (`loosened`).

### The independent model

The tests, the rules and the code of a block come from the same turn. When that turn reads the contract wrongly, all three agree and
everything passes. So another turn writes a model of the block in Python (`REFERENCE_SYSTEM` in `electronics_engine.ts`). It gets the
contract, the header and the requirements, and never the code, the tests or the rules, not even when the two differ. The runner
(`second_opinion` in `eda_runner.py`) makes the inputs itself: random ones, the largest and smallest numbers, and resets in the middle of
the work. It plays them to the design in Icarus Verilog and to the model, and compares every output in every clock cycle.

- When they differ, the writer of the model looks first. It corrects the model, or stands by it with the sentence of the contract that the
  design breaks. Only then does the design go back to be corrected.
- A model that can't be run, leaves outputs out or limits its inputs too much is asked again. After three turns the design goes on without
  the comparison, and the report says "Not done" with the reason.
- What the contract leaves open is listed in the report ("What the contract leaves open").
- The model runs in Python without files, network or other modules than `math`, `collections`, `itertools` and `functools`, and for at most ten seconds.
- The limit: both turns are the same AI model and read the same contract. A mistake in the contract itself is repeated by both.

The idea is cocotb's (https://github.com/cocotb/cocotb): check hardware against a model in Python. None of its code is used.

### ARO's own mistakes

A version that a tool finds wrong is kept until its block passes. Then the runner gives it to the **final** tests and rules
(`earlier_version` in `eda_runner.py`), and the report gets the part "Mistakes ARO found and corrected"
(`_shared/electronics/corrections.ts`):

- which tool found it and what it said, the signals when it went wrong, and the changed lines as a patch;
- what the same step says about the finished version;
- whether the old version was shown to be wrong: it fails the final tests, it breaks a rule by proof, or the same tool measured
  both (speed, latches, load). When the old version passes the final tests and rules too, the report says that the *test* was wrong
  and not the design. When nothing showed it, the report says "No".

The only words of the model here are its explanation of the cause, and they are marked as such. The record can't hold a mistake that
no check, rule or measurement looks for; planted faults measure how large that gap is.

### Long specifications

A specification of up to 40,000 characters starts a design (`MAX_BRIEF`). Its beginning decides what it is, so a last page that asks
for slides or an animation doesn't turn it into something else. The architecture is made from all of it; each block gets the parts
that concern it (`excerpt`), at most 8,000 characters. The model lists everything the user asked to receive; code, not the model,
says for each whether it is done (`delivered`), and power, chip layout and GDSII are "Not done" in
this report. The layout is a job of its own, made from the finished design (docs/CHIP_LAYOUT.md).

- **Optimised version**: when asked for, a second version is written from the measured slowest path and must pass the same tests and
  rules. It is kept only when it is faster or smaller, next to the first one. At most two tries.
- **Package**: *Design files* in the Library and the chat gives a ZIP with the code, tests, rules, corrections, report, SHA-256 marks
  and `run.sh`, which runs every step again on the user's own computer. `run.sh optimised` does it for the optimised version, and
  `run.sh corrections` puts each corrected mistake back and shows that the final tests or proofs see it.

### Circuits

| Step | Question it answers |
|---|---|
| Measurements | Is every requirement met, with its figure? |
| Load on the parts | What voltage, current and power does each part see, against its limit? More than 100% fails; more than 80% is reported |
| Temperatures | Is it still met at the coldest and the hottest? |
| 100 builds | How many meet everything with the real tolerances of the parts? |
| Circuit diagram | Is the drawing the circuit that was simulated? It is read back from its own lines and compared with the netlist |

Tool: ngspice. Resistor and capacitor values must be ones that shops sell (E24, for resistors also E96).

### The circuit diagram

`schematic.py` draws the diagram from the netlist that was simulated, never from the model's words: signals from left to right, supplies above,
ground below. It places the parts with a random search, leads the wires around the parts, and keeps the best of several drawings.

- A drawing can lie. ARO reads each one back from its own lines, joins what touches, and compares every part, pin and value with the netlist.
  When anything differs there is no drawing, and the report says so. More than 60 parts are not drawn.
- The voltages next to the nets come from ngspice: the average in the second half of the simulation over time, else the voltage at rest.
- The package holds `circuit.sch` for the program xschem, with ARO's own symbols inside the file. `infra/sandbox/tests/test_schematic.py`
  lets the real xschem make a netlist from the drawings of eight circuits; it must be the one that was simulated.

### From a picture

A schematic, a hand drawing, a board, a breadboard, or a block, state or timing diagram can start a design: in Electronics Studio
(up to four pictures, or the live camera), or in the chat with a message such as "simulate this circuit".

1. ARO Vision reports what is there, part by part, with what it is sure of (docs/VISION_GATEWAY.md).
2. A model sorts that report into parts, connections and figures (`_shared/electronics/read_picture.ts`).
3. Code decides what may be used (`_shared/electronics/picture.ts`). A value that neither the report nor the user holds is removed and
   asked for. A model can lower how sure a value is, never raise it. Colour bands and codes such as 103 are worked out by rule, only
   for pictures of real parts, and only when the result is a value that is made.
4. The user sees the list, corrects values, and starts the design. In the chat it starts by itself only when nothing was unclear.
5. Before the first simulation the netlist is compared with the picture. A part that changed or is missing, or parts that are no longer
   joined, go back to the model until the design keeps them or names the change in its assumptions. The report shows both, part by part.

ARO Live opened from the studio leads the talk to the design; "Use for the design" hands over the present picture and the user's own
words. Nothing is designed or tested during the talk, and ARO is told to say so.

Not proven yet: how well ARO Vision reads real photos of dense boards. Tracks under parts or on the other side can't be followed from a
photo, and ARO asks instead of guessing. A correct reading of a hand-drawn page needs a sharp picture.

### Measured on examples

These two designs were written by hand to test the tools. They are **not** evidence of how well ARO's model designs.

| Design | Result |
|---|---|
| 4 × 4 int8 matrix multiplier (systolic array, the core operation of a neural network) | 24 of 24 checks, rules proven, 16 of 16 planted faults noticed, 11,857 gates, 110.4 MHz (100 needed) |
| 1 kHz low-pass filter | every requirement met, 100 of 100 builds good |
| The array from a three-page specification, with 1,000 random matrix pairs | 25 of 25 checks; optimised version 110.4 to 139.6 MHz (+26.4%), gates −30.4%, flip-flops +37.5%, 14 of 16 planted faults noticed |
| A sign fault put into the array's element | fails 4 of 7 final checks |
| A result that is ready two cycles too early | passes all 24 checks; only the proof sees it |

`infra/sandbox/tests/test_electronics.py` also gives the checker 12 wrong or special designs and checks that each is caught: a
result one cycle early that only the proof sees, wrong arithmetic, a missing reset, a latch, two clocks taken for one,
contradicting assumptions, overloaded parts, a diode that fails when hot.

## The plan (section 11 of the specification)

1. **Existing architecture that is reused.** Chat and routing (`ai-router`), plans and jobs with cost, progress, retry and cancel
   (`aro-jobs`, `aro_engines`), the locked-down sandbox (`infra/sandbox`), the registry (`_shared/registry`), experts
   (`_shared/experts.ts`), the Library (`aro_assets`), report writers (`_shared/visual/report.ts`), ARO Vision for photos of boards.
2. **What was missing.** No simulator, no synthesis or proof tool. Hardware questions were routed like general ones. A model
   could have said "I simulated it". Word and PDF exports printed tables as raw text.
3. **Added.** `_shared/electronics/` (recognising, design rules, verdict, report, checker), the engine `electronics.design`, the
   tools in the sandbox image (`infra/sandbox/image/fetch_eda.py`, one pinned release with a checked SHA-256), a `hardware`
   expert for ARO Code, the result sheet in chat and Library.
4. **Changed.** `ai-router` adds engineering instructions for messages about electronics only; `routeAroModel` sends hardware code
   to the coding capability and worked-out engineering to the reasoning one; `export-artifact` writes real tables.
5. **Backward compatibility.** No table is changed. One engine row and two functions (`aro_asset_posters`, `aro_asset_delete`) are
   extended and give the same as before for everything else. Older apps show the report as text without its picture.
6. **Tests.** `tests/electronics_test.ts` (recorded output of the real tools), `infra/sandbox/tests/test_electronics.py` (the real
   tools, also run inside the built image), `tests/general_intelligence_test.ts`, `tests/markdown_report_test.ts`,
   `apps/mobile/test/report_text_test.dart`.
7. **Deployment and rollback.** Below.

## Limits

- The FPGA speed is for the ECP5 only. Timing, layout, DRC, LVS and GDSII for a chip of one's own (ASIC) come from another
  engine (docs/CHIP_LAYOUT.md), once it is switched on.
- Analogue circuits on a chip are not laid out: a circuit ends as a tested diagram and netlist, not as silicon.
- No VHDL and no LTspice files. Circuit boards with Gerber and KiCad files are made by another engine (docs/BOARDS.md), once it is switched on.
- A design must fit an ECP5-85F: about 83,000 logic cells, 156 multipliers, 3.7 Mbit of memory. A chip that runs a whole AI model is
  larger; ARO then designs its core (an int8 matrix unit) and says what the rest needs.
- Part models are typical figures written into the netlist, not the maker's models. The report says that the data sheet decides.
- Power use, heat of a chip, electromagnetic noise and radiation are not checked.
- Nothing is ever sent to a factory, and no report says "ready for manufacture".
- How often ARO's own model reaches a passing design has **not been measured**. That needs live runs (see "Next").

## Safety and privacy

- Designs run as the sandbox's unprivileged user, like all other code there. The tools need no network: the image is tested with
  the network off. Verilog that reads or writes files or calls the system
  (`$system`, `$fopen`, `$readmemh`, ...) and ngspice lines outside a short list are refused before that.
- A picture for a design is not stored. ARO Vision keeps its written report on it for the user (docs/VISION_GATEWAY.md), and the checked
  reading is stored with the job.
- A design is private to its owner and stored in their Library; deleting it deletes its picture.
- The report names the version of every tool. The sources (code, tests, rules, netlist) are in the report itself.

## Deployment and rollback

In this order:
1. Pin the new image digest on the sandbox endpoint. Other work in the sandbox is unchanged. Built and tested offline from b5ca3fb:
   `ghcr.io/affannamu/aro-sandbox@sha256:fc168f901c61b3e2eb0bc57e5418cb3ba1e59610aa667fb1095e025a18d1b3cf`.
   Finished designs also get a film of their own blocks, signals and results (`docs/DESIGN_VISUALIZATION.md`).
2. Deploy `aro-jobs`, `ai-router`, `aro-agent`, `aro-studio` and `export-artifact`.
3. Apply `20270122000000_aro_electronics.sql`. Its engine row is the switch.

Off again at once: `update public.aro_engines set status = 'off' where id = 'electronics.design';` The chat then answers
electronics questions itself and says that it can't simulate. The image goes back by pinning the digest used before.

Cost: only sandbox time (CPU) and the model. The two examples took under a minute of tools each; a design with several blocks and
corrections runs the tools once per round. The engine is free for users (0 credits) while it is a preview.

## Next

1. Live runs of ARO's own model on a fixed set of designs, from a counter to a matrix unit, with the pass rate written down here.
2. Electronics Studio, second step: blocks, waveforms and curves that can be opened and zoomed. The first step is built in the app and on the website (`electronics_studio_screen.dart`, `electronics-studio/page.tsx`): the brief, what is tested, the running plan and the finished designs. It says so when the engine is not switched on.
3. Boards: the tool works (docs/BOARDS.md): schematic, layout, KiCad's checks, factory files. ARO's model has to be connected to it. The board shown
   as an example by the owner (24 V input, two 45 W supplies, USB hub) is the goal; it needs more than was tried so far.
4. Chips of one's own: OpenROAD/LibreLane with an open process kit, up to GDSII, with DRC, LVS and timing. A public example of the whole way with
   LibreLane 3.0.19 and SKY130 is itsjslee/sky130-math-core (read for its method only: it has no licence, so nothing of it is used).
   What it teaches: check timing at all corners (slow, typical, fast; its last 18 slew faults show only at the slow ones), run the tests again
   on the routed gates, and say plainly that a clean layout is no tape-out (no input/output cells, no protection against static).
