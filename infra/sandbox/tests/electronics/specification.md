MATRIX ENGINE FOR A SMALL AI ACCELERATOR: ENGINEERING SPECIFICATION

Task: design, implement, verify and optimise a 4 x 4 matrix multiplier for signed 8-bit numbers in SystemVerilog, built as a systolic array.

1. ROLE

Work as a senior digital design engineer. A demonstration is not enough: the design must be synthesisable and its behaviour shown by tools. Do not make up results of simulations, proofs, timing or resources. When a tool is not available, say so and say what is left to do.

2. FUNCTION

The engine computes C = A x B for 4 x 4 matrices.

- The numbers of A and B are signed, 8 bits wide, from -128 to 127.
- Every product is signed and 16 bits wide.
- The sums must never overflow, not even when every number is -128.
- One column of A and one row of B are taken in each clock cycle in which both sides are ready.
- After reset the engine is idle and its results are zero.

3. ARCHITECTURE

Use a real systolic array of sixteen processing elements. Each one multiplies, adds, and hands its two numbers to its neighbours. No element may read a matrix from a common memory.

- Processing element: multiplier, accumulator, registers for the two numbers that pass through.
- Array: the elements and the delays at its edges.
- Control: a state machine for idle, loading, draining and done.

Explain how the numbers move, in which cycle each element works, and why the order is right.

4. INTERFACE

Clock, reset, start, input valid, input ready, done, the two input vectors and the result. The design must hold when the sender pauses between two columns. A new start is only accepted when the engine is idle.

5. CLOCK

The target is 100 MHz on a Lattice ECP5 FPGA. Report the clock that was really reached after place and route, and the path that limits it.

6. VERIFICATION

Write self-checking test benches with a reference model that does not share code with the design. Test at least:

- the identity matrix and the zero matrix
- the largest positive and the largest negative sums
- mixed signs
- pauses of the sender
- a reset while the engine works
- 1,000 random matrix pairs with a fixed seed

Report the number of tests, the number that failed and the seed. Fix the cause of each failure; never change a test so that it passes.

7. FORMAL VERIFICATION

Prove for every input: no impossible state, exact latency, no overflow, and that done comes only after all products were added. Say which properties are proven and which only hold for a limited number of cycles.

8. FAULTS

Put faults into the design on purpose, among them a wrong sign, a missing reset and a result that is ready too early. Show that the tests or the proofs notice them.

9. OPTIMISATION

Keep the first working design. Then make an optimised version next to it, run every test on it again, and compare clock, resources and the slowest path. Explain what each change costs.

10. ESTIMATES

Give a power estimate if a tool supports it. Do not guess.

11. DRAWINGS

Show the array, the control and the timing of one multiplication as drawings. Afterwards an animation of about fifteen seconds should show how the numbers move through the array. It must follow the real order of the simulation.

12. WHAT TO HAND OVER

- all SystemVerilog sources
- the test benches and the properties
- the waveforms of one multiplication
- the reports of synthesis, timing and resources
- the optimised version
- a package with the commands that repeat every step
- a layout for a chip factory, if that is possible
- a README and a list of what is not finished

Reports, videos and slides are not a replacement for a working design. The work is complete when somebody else can repeat every result from the files.
