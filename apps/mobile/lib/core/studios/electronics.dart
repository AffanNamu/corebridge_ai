/// Electronics Studio (docs/ELECTRONICS_AND_CHIPS.md). The website has the same: apps/web/src/lib/electronics.ts.
enum DesignKind {
  circuit(
    'Circuit',
    'What should the circuit do? Give the voltages, currents, frequencies and limits you know.',
    'Design and test the circuit',
    [
      ('Low-pass filter', 'A 1 kHz low-pass filter for a 0 to 5 V sensor signal. Less than 1 dB loss at 100 Hz and at least 15 dB less at 10 kHz.'),
      ('Motor switch', 'A switch for a 12 V motor that draws 1 A, driven from a 5 V pin of a microcontroller. Protect it against the voltage spike of the motor.'),
      ('Step-down supply', 'A step-down supply from 24 V to 5 V for 2 A, with less than 50 mV of ripple.'),
    ],
    [
      ('Every requirement', 'measured in the ngspice circuit simulator'),
      ('Load on every part', 'voltage, current and power against its limits'),
      ('Cold and hot', 'the same measurements at both temperatures'),
      ('100 builds', 'with the real tolerances of the parts'),
    ],
  ),
  logic(
    'Digital chip',
    'What should the chip do? Give the clock rate, the widths of the numbers and how data comes in and out.',
    'Design and test the chip',
    [
      ('PWM generator', 'An 8-bit PWM generator for a 50 MHz clock. A new duty cycle starts only at the beginning of a period.'),
      ('UART transmitter', 'A UART transmitter: 115200 baud from a 50 MHz clock, 8 data bits, no parity, 1 stop bit, with a ready/valid input.'),
      ('Matrix unit for AI', 'A matrix unit for AI that multiplies two 4 × 4 matrices of signed 8-bit numbers exactly, at 100 MHz or more.'),
    ],
    [
      ('Simulated twice', 'in Icarus Verilog and in Verilator, which must agree'),
      ('Turned into gates', 'and tested again on the gates'),
      ('Rules proven', 'for every input, not only for examples'),
      ('Faults planted', 'up to 16 wrong gates that the tests must notice'),
      ('Speed', 'placed on a Lattice ECP5 FPGA with its real distances'),
    ],
  );

  final String label;
  final String hint;

  /// The plan's title.
  final String title;

  /// (name, brief)
  final List<(String, String)> examples;

  /// What is tested, and how.
  final List<(String, String)> checks;
  const DesignKind(this.label, this.hint, this.title, this.examples, this.checks);
}
