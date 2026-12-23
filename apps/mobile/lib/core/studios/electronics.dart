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
  ),

  /// A circuit board with its factory files (docs/BOARDS.md).
  board(
    'Circuit board',
    'What should the board do? Name the chips you want, the supply, the plugs, and what each output has to deliver.',
    'Design, route and check the board',
    [
      ('Sensor board', 'A board with an ESP32-S3 and a BME280 sensor, powered from USB-C, with reset and boot buttons and four free pins on a header.'),
      ('5 V supply', 'A supply board that turns 24 V into 5 V at 3 A, with screw terminals and a light that shows it is on.'),
      ('Relay driver', 'A board that switches a 12 V relay from a 3.3 V signal, with screw terminals and protection against the voltage spike of the coil.'),
    ],
    [
      ('Real parts', "with the pins and packages of ARO's parts library"),
      ('Schematic and board', "checked by KiCad's own rules, and compared with each other"),
      ('Current and heat', 'worked out for every track and every warm part'),
      ('Factory files', 'Gerber, drill, parts list and positions, only when all checks pass'),
      ('KiCad project', 'yours to open and change'),
    ],
    engine: 'electronics.board',
    action: 'Design the board',
    list: 'What you get',
    note: 'Checked in software, never built. Two layers, up to 60 V, not for mains voltage. Have an engineer look at it before you order it.',
  ),

  /// An explanation that moves (docs/DESIGN_VISUALIZATION.md).
  explain(
    'How it works',
    'What do you want to see working? A processor, a gearbox, a solar system…',
    'Draw it step by step',
    [
      ('8-bit processor', 'Show me how an 8-bit processor works.'),
      ('Step-down converter', 'Show me how a buck converter works.'),
      ('Computer memory', 'Show me how RAM works.'),
      ('Gearbox', 'Show me how a gearbox works.'),
    ],
    [
      ('About 15 seconds', 'in a few steps, one idea in each'),
      ('Yours to turn', 'drag the drawing, or tap a step to jump to it'),
      ('One step changed', 'say what should be different, and the others stay'),
      ('Any colours you like', 'say what you want: a blue board, real chips, another speed'),
      ('A video', 'wide, vertical or square, when you ask for one'),
    ],
    engine: 'explain.film',
    action: 'Show me',
    list: 'What you get',
    note: 'A concept drawing shows the idea, not a real product, and nothing in it was measured.',
  );

  final String label;
  final String hint;

  /// The plan's title.
  final String title;

  /// (name, brief)
  final List<(String, String)> examples;

  /// What is tested, and how.
  final List<(String, String)> checks;

  /// The job that makes it.
  final String engine;

  /// The button.
  final String action;

  /// The heading of [checks], and the word under them.
  final String list, note;
  const DesignKind(
    this.label,
    this.hint,
    this.title,
    this.examples,
    this.checks, {
    this.engine = 'electronics.design',
    this.action = 'Design and test',
    this.list = 'What is tested',
    this.note = 'Tested in software, never built. Have an engineer review it before you make it.',
  });
}
