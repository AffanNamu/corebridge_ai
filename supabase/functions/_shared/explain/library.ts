// Explanations that were written and checked by hand (docs/DESIGN_VISUALIZATION.md). They cost nothing to show. Every value that
// moves in them is worked out from the step before it: tests/explain_test.ts does the sums again.
import type { FilmSpec } from './scene.ts';

export interface Lesson { id: string; /** What a question must be about to get this one. */ about: RegExp; not?: RegExp; film: FilmSpec }

/** ADD R1, R2 on a small 8-bit processor: 23 + 42 = 65. */
const cpu8: FilmSpec = {
  title: 'How an 8-bit processor works',
  parts: [
    { id: 'pc', label: 'Program counter', sub: 'which instruction', kind: 'control', at: [0, 0] },
    { id: 'rom', label: 'Program memory', sub: 'the instructions', kind: 'memory', at: [1, 0] },
    { id: 'ir', label: 'Instruction register', sub: 'the one being done', kind: 'control', at: [2, 0] },
    { id: 'cu', label: 'Control unit', sub: 'says who does what', kind: 'control', at: [3, 0] },
    { id: 'ram', label: 'Data memory', sub: '256 bytes', kind: 'memory', at: [0, 1.5] },
    { id: 'regs', label: 'Registers', sub: 'R0 to R7', kind: 'memory', at: [1, 1.5] },
    { id: 'alu', label: 'ALU', sub: 'adds, compares', kind: 'compute', at: [2, 1.5] },
    { id: 'flags', label: 'Flags', sub: 'zero, carry', kind: 'plain', at: [3, 1.5] },
  ],
  links: [
    { id: 'addr', from: 'pc', to: 'rom', bits: 8, label: '8 bit' }, { id: 'inst', from: 'rom', to: 'ir', bits: 16, label: '16 bit' }, { id: 'op', from: 'ir', to: 'cu', bits: 4, label: '4 bit' },
    { id: 'load', from: 'ram', to: 'regs', bits: 8, both: true, label: '8 bit' }, { id: 'a', from: 'regs', to: 'alu', bits: 8, label: 'A' }, { id: 'b', from: 'regs', to: 'alu', bits: 8, label: 'B' },
    { id: 'back', from: 'alu', to: 'regs', bits: 8, label: 'result' }, { id: 'fl', from: 'alu', to: 'flags', bits: 2 },
    { id: 'cregs', from: 'cu', to: 'regs', kind: 'control' }, { id: 'calu', from: 'cu', to: 'alu', kind: 'control' },
  ],
  scenes: [
    { title: 'Fetch', say: 'The program counter holds the number of the next instruction. Program memory sends that instruction out.', show: ['pc', 'rom', 'ir'], set: [{ step: 1, part: 'pc', text: '04' }, { step: 2, part: 'ir', text: 'ADD R1,R2' }], flows: [{ step: 1, link: 'addr', value: '04' }, { step: 2, link: 'inst', value: 'ADD R1,R2' }] },
    { title: 'Decode', say: 'The control unit reads the instruction and switches on the parts that this step needs.', show: ['cu', 'regs', 'alu'], focus: ['ir', 'cu', 'regs', 'alu'], flows: [{ step: 1, link: 'op', value: 'ADD' }, { step: 2, link: 'cregs', value: 'read' }, { step: 2, link: 'calu', value: 'add' }], set: [{ step: 1, part: 'cu', text: 'ADD' }] },
    { title: 'Execute', say: 'The registers give their two numbers to the ALU, which adds them.', show: ['flags'], focus: ['regs', 'alu', 'flags'], flows: [{ step: 1, link: 'a', value: '23' }, { step: 1, link: 'b', value: '42' }, { step: 2, link: 'fl', value: 'Z=0 C=0' }], set: [{ step: 1, part: 'alu', text: '23 + 42' }, { step: 2, part: 'flags', text: 'Z=0 C=0' }] },
    { title: 'Write back', say: 'The result, 65, goes back into register R1, ready for the next instruction.', focus: ['regs', 'alu'], flows: [{ step: 1, link: 'back', value: '65' }], set: [{ step: 1, part: 'regs', text: 'R1 = 65' }] },
    { title: 'The whole processor', say: 'The counter moves on by one, and the same four steps start again, millions of times each second.', view: 'plan', show: ['ram'], set: [{ step: 1, part: 'pc', text: '05' }], flows: [{ step: 2, link: 'addr', value: '05' }, { step: 3, link: 'inst' }, { step: 4, link: 'op' }] },
  ],
};

/** 1 + 1 = 10 in binary: a half adder. */
const gates: FilmSpec = {
  title: 'How logic gates add',
  parts: [
    { id: 'a', label: 'Input A', kind: 'io', at: [0, 0] }, { id: 'b', label: 'Input B', kind: 'io', at: [0, 1.5] },
    { id: 'xor', label: 'XOR gate', sub: '1 when they differ', kind: 'compute', at: [1.2, 0] }, { id: 'and', label: 'AND gate', sub: '1 when both are 1', kind: 'compute', at: [1.2, 1.5] },
    { id: 'sum', label: 'Sum', sub: 'worth 1', kind: 'memory', at: [2.4, 0] }, { id: 'carry', label: 'Carry', sub: 'worth 2', kind: 'memory', at: [2.4, 1.5] },
  ],
  links: [
    { id: 'ax', from: 'a', to: 'xor' }, { id: 'aa', from: 'a', to: 'and' }, { id: 'bx', from: 'b', to: 'xor' }, { id: 'ba', from: 'b', to: 'and' }, { id: 's', from: 'xor', to: 'sum' }, { id: 'c', from: 'and', to: 'carry' },
  ],
  scenes: [
    { title: 'Two bits', say: 'A bit is 0 or 1. Here are two of them, and both go to two different gates.', show: ['a', 'b', 'xor', 'and'], set: [{ step: 1, part: 'a', text: '1' }, { step: 1, part: 'b', text: '0' }] },
    { title: '1 + 0', say: 'The XOR gate gives 1 because its inputs differ. The AND gate gives 0. The answer is 1.', show: ['sum', 'carry'], flows: [{ step: 1, link: 'ax', value: '1' }, { step: 1, link: 'bx', value: '0' }, { step: 1, link: 'aa', value: '1' }, { step: 1, link: 'ba', value: '0' }, { step: 2, link: 's', value: '1' }, { step: 2, link: 'c', value: '0' }], set: [{ step: 2, part: 'sum', text: '1' }, { step: 2, part: 'carry', text: '0' }] },
    { title: '1 + 1', say: 'Now both are 1. XOR gives 0 and AND gives 1: binary 10, which is two.', flows: [{ step: 1, link: 'ax', value: '1' }, { step: 1, link: 'bx', value: '1' }, { step: 1, link: 'aa', value: '1' }, { step: 1, link: 'ba', value: '1' }, { step: 2, link: 's', value: '0' }, { step: 2, link: 'c', value: '1' }], set: [{ step: 1, part: 'b', text: '1' }, { step: 2, part: 'sum', text: '0' }, { step: 2, part: 'carry', text: '1' }] },
    { title: 'A half adder', say: 'These two gates are a half adder. Full adders also take a carry in, and a row of them adds larger numbers.', view: 'plan' },
  ],
};

/** 12 - 5 = 7, and what the select lines do. */
const alu: FilmSpec = {
  title: 'How an ALU works',
  parts: [
    { id: 'a', label: 'Operand A', kind: 'memory', at: [0, 0] }, { id: 'b', label: 'Operand B', kind: 'memory', at: [0, 2.6] },
    { id: 'add', label: 'Adder', sub: 'adds, subtracts', kind: 'compute', at: [1.3, 0] }, { id: 'logic', label: 'Logic unit', sub: 'AND, OR, XOR', kind: 'compute', at: [1.3, 1.3] }, { id: 'shift', label: 'Shifter', sub: 'moves bits', kind: 'compute', at: [1.3, 2.6] },
    { id: 'mux', label: 'Selector', sub: 'lets one through', kind: 'control', at: [2.6, 1.3] }, { id: 'op', label: 'Operation', sub: 'from the control unit', kind: 'control', at: [2.6, 0] }, { id: 'out', label: 'Result', kind: 'memory', at: [3.7, 1.3] },
  ],
  links: [
    { id: 'a1', from: 'a', to: 'add', bits: 8 }, { id: 'a2', from: 'a', to: 'logic', bits: 8 }, { id: 'b1', from: 'b', to: 'add', bits: 8 }, { id: 'b2', from: 'b', to: 'logic', bits: 8 }, { id: 'b3', from: 'b', to: 'shift', bits: 8 },
    { id: 'm1', from: 'add', to: 'mux', bits: 8 }, { id: 'm2', from: 'logic', to: 'mux', bits: 8 }, { id: 'm3', from: 'shift', to: 'mux', bits: 8 }, { id: 'sel', from: 'op', to: 'mux', kind: 'control' }, { id: 'r', from: 'mux', to: 'out', bits: 8 },
  ],
  scenes: [
    { title: 'Two numbers come in', say: 'The arithmetic logic unit gets two numbers from the registers.', show: ['a', 'b'], set: [{ step: 1, part: 'a', text: '12' }, { step: 1, part: 'b', text: '5' }] },
    { title: 'Every unit works at once', say: 'The adder, the logic unit and the shifter all work out their own answer at the same time.', show: ['add', 'logic', 'shift'], flows: [{ step: 1, link: 'a1', value: '12' }, { step: 1, link: 'b1', value: '5' }, { step: 1, link: 'a2', value: '12' }, { step: 1, link: 'b2', value: '5' }, { step: 1, link: 'b3', value: '5' }], set: [{ step: 2, part: 'add', text: '12 - 5 = 7' }, { step: 2, part: 'logic', text: 'AND = 4' }, { step: 2, part: 'shift', text: '5 << 1 = 10' }] },
    { title: 'One answer is chosen', say: 'The instruction says subtract, so the selector lets only the answer of the adder through.', show: ['mux', 'op', 'out'], set: [{ step: 1, part: 'op', text: 'SUB' }, { step: 3, part: 'out', text: '7' }], flows: [{ step: 1, link: 'sel', value: 'SUB' }, { step: 2, link: 'm1', value: '7' }, { step: 3, link: 'r', value: '7' }] },
    { title: 'The whole ALU', say: 'Another operation code picks another answer. The numbers take the same way every time.', view: 'plan' },
  ],
};

/** A CMOS inverter at 1.8 V. */
const inverter: FilmSpec = {
  title: 'How a CMOS inverter works',
  parts: [
    { id: 'in', label: 'Input', kind: 'io', at: [0, 1.2] }, { id: 'vdd', label: 'Supply', sub: '1.8 V', kind: 'power', at: [2.6, 0] }, { id: 'p', label: 'PMOS transistor', sub: 'on when input is low', kind: 'analog', at: [1.3, 0] },
    { id: 'n', label: 'NMOS transistor', sub: 'on when input is high', kind: 'analog', at: [1.3, 2.4] }, { id: 'gnd', label: 'Ground', sub: '0 V', kind: 'power', at: [2.6, 2.4] }, { id: 'out', label: 'Output', kind: 'io', at: [2.6, 1.2] },
  ],
  links: [
    { id: 'gp', from: 'in', to: 'p', kind: 'control' }, { id: 'gn', from: 'in', to: 'n', kind: 'control' }, { id: 'sp', from: 'vdd', to: 'p', kind: 'power' }, { id: 'up', from: 'p', to: 'out', kind: 'power' }, { id: 'down', from: 'out', to: 'n', kind: 'power' }, { id: 'sn', from: 'n', to: 'gnd', kind: 'power' },
  ],
  scenes: [
    { title: 'Two switches', say: 'A CMOS inverter has two transistors. One can join the output to the supply, the other to ground.', show: ['in', 'p', 'n', 'vdd', 'gnd', 'out'] },
    { title: 'Input low', say: 'With 0 volts at the input only the PMOS conducts. Current from the supply charges the output to 1.8 volts.', focus: ['in', 'p', 'vdd', 'out'], set: [{ step: 1, part: 'in', text: '0 V' }, { step: 1, part: 'p', text: 'ON' }, { step: 1, part: 'n', text: 'OFF' }, { step: 3, part: 'out', text: '1.8 V' }], flows: [{ step: 1, link: 'gp', value: '0 V' }, { step: 2, link: 'sp', value: 'current' }, { step: 3, link: 'up', value: 'current' }] },
    { title: 'Input high', say: 'With 1.8 volts at the input only the NMOS conducts. The output empties into ground and falls to 0 volts.', focus: ['in', 'n', 'gnd', 'out'], set: [{ step: 1, part: 'in', text: '1.8 V' }, { step: 1, part: 'p', text: 'OFF' }, { step: 1, part: 'n', text: 'ON' }, { step: 3, part: 'out', text: '0 V' }], flows: [{ step: 1, link: 'gn', value: '1.8 V' }, { step: 2, link: 'down', value: 'current' }, { step: 3, link: 'sn', value: 'current' }] },
    { title: 'Why chips use it', say: 'The output is always the opposite of the input. At rest one transistor is off, so almost no current flows.', view: 'plan' },
  ],
};

/** Reading one byte: address 0x2C is row 2, column 12. */
const memory: FilmSpec = {
  title: 'How memory finds a number',
  parts: [
    { id: 'addr', label: 'Address', sub: '8 bits', kind: 'io', at: [0, 0.8] }, { id: 'row', label: 'Row decoder', sub: 'picks 1 of 16 rows', kind: 'control', at: [1.2, 0] }, { id: 'cells', label: 'Memory cells', sub: '16 rows of 16 bytes', kind: 'memory', at: [2.4, 0] },
    { id: 'col', label: 'Column selector', sub: 'picks 1 of 16 bytes', kind: 'control', at: [2.4, 1.6] }, { id: 'out', label: 'Data out', kind: 'io', at: [3.6, 1.6] },
  ],
  links: [{ id: 'hi', from: 'addr', to: 'row', bits: 4, label: 'high 4 bits' }, { id: 'lo', from: 'addr', to: 'col', bits: 4, label: 'low 4 bits' }, { id: 'word', from: 'row', to: 'cells', kind: 'control' }, { id: 'line', from: 'cells', to: 'col', bits: 128, label: '16 bytes' }, { id: 'd', from: 'col', to: 'out', bits: 8, label: '1 byte' }],
  scenes: [
    { title: 'An address', say: 'A small memory holds 256 bytes. An 8-bit address says which one is wanted: here 2C in hexadecimal.', show: ['addr'], set: [{ step: 1, part: 'addr', text: '2C' }] },
    { title: 'The row', say: 'The first half of the address, 2, switches on row 2. All 16 bytes of that row come out.', show: ['row', 'cells', 'col'], focus: ['addr', 'row', 'cells', 'col'], flows: [{ step: 1, link: 'hi', value: '2' }, { step: 2, link: 'word', value: 'row 2' }, { step: 3, link: 'line', value: 'row 2' }], set: [{ step: 1, part: 'row', text: 'row 2' }] },
    { title: 'The column', say: 'The second half, C, is twelve. The selector lets only byte 12 of the row through.', show: ['out'], focus: ['addr', 'col', 'out'], flows: [{ step: 1, link: 'lo', value: 'C' }, { step: 2, link: 'd', value: 'byte 44' }], set: [{ step: 1, part: 'col', text: 'byte 12' }, { step: 2, part: 'out', text: 'byte 44' }] },
    { title: 'Any byte, the same way', say: 'Row 2, byte 12 is number 44 of all 256. Every other byte is found just as fast.', view: 'plan' },
  ],
};

/** Mains to 5 V: 9 V rms has a peak of 12.7 V; two diodes take about 1.4 V. */
const supply: FilmSpec = {
  title: 'From the wall to 5 volts',
  parts: [
    { id: 'mains', label: 'Mains', sub: 'dangerous voltage', kind: 'power', at: [0, 0] }, { id: 'tr', label: 'Transformer', sub: 'isolates, steps down', kind: 'analog', at: [1.2, 0] }, { id: 'br', label: 'Rectifier', sub: 'four diodes', kind: 'analog', at: [2.4, 0] },
    { id: 'cap', label: 'Capacitor', sub: 'smooths', kind: 'analog', at: [2.4, 1.5] }, { id: 'reg', label: 'Regulator', sub: 'holds 5 V', kind: 'control', at: [1.2, 1.5] }, { id: 'load', label: 'Your circuit', kind: 'compute', at: [0, 1.5] },
  ],
  links: [{ id: 'm', from: 'mains', to: 'tr', kind: 'power' }, { id: 's', from: 'tr', to: 'br', kind: 'power' }, { id: 'r', from: 'br', to: 'cap', kind: 'power' }, { id: 'c', from: 'cap', to: 'reg', kind: 'power' }, { id: 'o', from: 'reg', to: 'load', kind: 'power' }],
  scenes: [
    { title: 'Step down', say: 'The transformer turns 230 volts AC into 9 volts AC and keeps you separated from the mains.', show: ['mains', 'tr'], set: [{ step: 1, part: 'mains', text: '230 V AC' }, { step: 2, part: 'tr', text: '9 V AC' }], flows: [{ step: 1, link: 'm', value: '230 V' }] },
    { title: 'One direction', say: 'Four diodes let current through in one direction only. The voltage now pulses from zero up to about 11 volts.', show: ['br'], focus: ['tr', 'br'], flows: [{ step: 1, link: 's', value: '9 V AC' }], set: [{ step: 2, part: 'br', text: '0 to 11.3 V' }] },
    { title: 'Smooth', say: 'The capacitor fills at each peak and gives current in between, so the voltage dips only a little.', show: ['cap'], focus: ['br', 'cap'], flows: [{ step: 1, link: 'r', value: '11.3 V' }], set: [{ step: 2, part: 'cap', text: 'about 11 V' }] },
    { title: 'Hold steady', say: 'The regulator takes away what is too much and holds the output at 5 volts. The rest becomes heat.', show: ['reg', 'load'], focus: ['cap', 'reg', 'load'], flows: [{ step: 1, link: 'c', value: 'about 11 V' }, { step: 2, link: 'o', value: '5 V' }], set: [{ step: 1, part: 'reg', text: '5 V' }, { step: 2, part: 'load', text: '5 V' }] },
    { title: 'The whole supply', say: 'Step down, one direction, smooth, hold steady. Mains can kill: leave that side to trained people.', view: 'plan' },
  ],
};

/** 12 V to 5 V: on for 5/12 = 42% of the time. */
const buck: FilmSpec = {
  title: 'How a buck converter works',
  parts: [
    { id: 'vin', label: 'Input', sub: '12 V', kind: 'power', at: [0, 0] }, { id: 'sw', label: 'Switch', sub: 'a MOSFET', kind: 'analog', at: [1.2, 0] }, { id: 'l', label: 'Coil', sub: 'keeps current flowing', kind: 'analog', at: [2.4, 0] }, { id: 'out', label: 'Output', sub: 'capacitor and load', kind: 'power', at: [3.6, 0] },
    { id: 'ctl', label: 'Controller', sub: 'watches the output', kind: 'control', at: [2.4, 1.5] }, { id: 'd', label: 'Diode', sub: 'from ground', kind: 'analog', at: [1.2, 1.5] },
  ],
  links: [{ id: 'i', from: 'vin', to: 'sw', kind: 'power' }, { id: 'x', from: 'sw', to: 'l', kind: 'power' }, { id: 'o', from: 'l', to: 'out', kind: 'power' }, { id: 'f', from: 'd', to: 'l', kind: 'power' }, { id: 'fb', from: 'out', to: 'ctl', kind: 'control' }, { id: 'g', from: 'ctl', to: 'sw', kind: 'control' }],
  scenes: [
    { title: 'Switch on', say: 'The switch joins the coil to 12 volts. The current in the coil rises, and it stores energy.', show: ['vin', 'sw', 'l', 'out'], set: [{ step: 1, part: 'sw', text: 'ON' }, { step: 3, part: 'out', text: '5 V' }], flows: [{ step: 1, link: 'i', value: '12 V' }, { step: 2, link: 'x', value: '12 V' }, { step: 3, link: 'o', value: 'current' }] },
    { title: 'Switch off', say: 'The coil keeps its current going. It now comes through the diode, and the output still gets power.', show: ['d'], focus: ['sw', 'd', 'l', 'out'], set: [{ step: 1, part: 'sw', text: 'OFF' }], flows: [{ step: 1, link: 'f', value: 'current' }, { step: 2, link: 'o', value: 'current' }] },
    { title: 'The right rhythm', say: 'The controller measures the output and sets how long the switch stays on: about 42 percent of the time.', show: ['ctl'], focus: ['out', 'ctl', 'sw'], flows: [{ step: 1, link: 'fb', value: '5 V' }, { step: 2, link: 'g', value: '42% on' }], set: [{ step: 2, part: 'ctl', text: '42% on' }] },
    { title: 'Little heat', say: 'Five twelfths of the time gives five twelfths of the voltage. The switch is fully on or off, so little is lost.', view: 'plan' },
  ],
};

/** 25 °C at 10 mV per °C is 0.25 V; a 10-bit converter with 3.3 V gives 77; back: 24.8 °C. */
const sensor: FilmSpec = {
  title: 'From warmth to a number',
  parts: [
    { id: 'sen', label: 'Temperature sensor', sub: '10 mV per °C', kind: 'io', at: [0, 0] }, { id: 'amp', label: 'Input filter', sub: 'removes noise', kind: 'analog', at: [1.2, 0] }, { id: 'adc', label: 'A/D converter', sub: '10 bits, 3.3 V', kind: 'compute', at: [2.4, 0] },
    { id: 'mcu', label: 'Microcontroller', kind: 'control', at: [2.4, 1.5] }, { id: 'lcd', label: 'Display', kind: 'io', at: [1.2, 1.5] },
  ],
  links: [{ id: 'v', from: 'sen', to: 'amp' }, { id: 'f', from: 'amp', to: 'adc' }, { id: 'n', from: 'adc', to: 'mcu', bits: 10, label: '10 bit' }, { id: 't', from: 'mcu', to: 'lcd', bits: 8 }],
  scenes: [
    { title: 'A small voltage', say: 'The sensor gives 10 millivolts for each degree. At 25 degrees that is 0.25 volts.', show: ['sen', 'amp'], set: [{ step: 1, part: 'sen', text: '25 °C' }, { step: 2, part: 'amp', text: '0.25 V' }], flows: [{ step: 1, link: 'v', value: '0.25 V' }] },
    { title: 'A number', say: 'The converter divides 3.3 volts into 1024 steps. 0.25 volts is step 77.', show: ['adc'], focus: ['amp', 'adc'], flows: [{ step: 1, link: 'f', value: '0.25 V' }], set: [{ step: 2, part: 'adc', text: '77' }] },
    { title: 'Back to degrees', say: 'The program turns 77 into degrees: 24.8. The small difference is less than one step.', show: ['mcu', 'lcd'], focus: ['adc', 'mcu', 'lcd'], flows: [{ step: 1, link: 'n', value: '77' }, { step: 2, link: 't', value: '24.8' }], set: [{ step: 1, part: 'mcu', text: '24.8' }, { step: 2, part: 'lcd', text: '24.8 °C' }] },
    { title: 'The whole path', say: 'Sensor, filter, converter, program, display. One step here is about 0.3 degrees; more bits make finer steps.', view: 'plan' },
  ],
};

/** The way every board goes, ARO's own board tool included (docs/BOARDS.md). */
const board: FilmSpec = {
  title: 'How a circuit board is made',
  parts: [
    { id: 'need', label: 'What it must do', sub: 'voltages, currents, size', kind: 'plain', at: [0, 0] }, { id: 'parts', label: 'Parts', sub: 'chosen from data sheets', kind: 'memory', at: [1.2, 0] }, { id: 'sch', label: 'Schematic', sub: 'which pin joins which', kind: 'control', at: [2.4, 0] },
    { id: 'lay', label: 'Layout', sub: 'places and copper tracks', kind: 'compute', at: [2.4, 1.5] }, { id: 'chk', label: 'Checks', sub: 'rules, current, heat', kind: 'control', at: [1.2, 1.5] }, { id: 'fab', label: 'Factory', sub: 'etches, drills, solders', kind: 'io', at: [0, 1.5] },
  ],
  links: [{ id: 'a', from: 'need', to: 'parts' }, { id: 'b', from: 'parts', to: 'sch' }, { id: 'c', from: 'sch', to: 'lay' }, { id: 'd', from: 'lay', to: 'chk' }, { id: 'back', from: 'chk', to: 'sch', kind: 'control' }, { id: 'e', from: 'chk', to: 'fab' }],
  scenes: [
    { title: 'Choose the parts', say: 'First write down what the board must do. Then choose parts whose data sheets allow those voltages and currents.', show: ['need', 'parts'], set: [{ step: 1, part: 'need', text: '5 V, 1 A' }], flows: [{ step: 2, link: 'a', value: '5 V, 1 A' }] },
    { title: 'Draw the schematic', say: 'The schematic says which pin joins which. It has no sizes and no places yet.', show: ['sch'], focus: ['parts', 'sch'], flows: [{ step: 1, link: 'b', value: 'pins' }] },
    { title: 'Place and join with copper', say: 'In the layout every part gets its place, and copper tracks join the pins. Parts that belong together stand close.', show: ['lay'], focus: ['sch', 'lay'], flows: [{ step: 1, link: 'c', value: 'netlist' }] },
    { title: 'Check, correct, order', say: 'Checks find missing joints, tracks that are too thin and parts that get too hot. Only then do the files go out.', show: ['chk', 'fab'], focus: ['lay', 'chk', 'sch', 'fab'], flows: [{ step: 1, link: 'd', value: 'board' }, { step: 2, link: 'back', value: 'faults' }, { step: 4, link: 'e', value: 'Gerber' }] },
  ],
};

/** 1 W: 25 °C of air, 30 °C per watt from the board to the air, 2 °C per watt from the chip to its pad. The two figures are those of
 *  an LM2596 on 2.5 square inches of copper (TI SNVS124G, 7.4), taken apart: 30 in all, 2 of them inside. */
const heat: FilmSpec = {
  title: 'Why parts on a board get hot',
  parts: [
    { id: 'chip', label: 'Chip', sub: 'turns loss into heat', kind: 'compute', at: [0, 0] }, { id: 'pad', label: 'Metal pad', sub: '2 °C per watt', kind: 'power', at: [1.2, 0] }, { id: 'cu', label: 'Copper of the board', sub: 'spreads the heat', kind: 'power', at: [2.4, 0] }, { id: 'air', label: 'Air', sub: '25 °C', kind: 'plain', at: [2.4, 1.5] },
  ],
  links: [{ id: 'a', from: 'chip', to: 'pad', kind: 'power' }, { id: 'b', from: 'pad', to: 'cu', kind: 'power' }, { id: 'c', from: 'cu', to: 'air', kind: 'power' }],
  scenes: [
    { title: 'Loss becomes heat', say: 'A chip that loses 1 watt gives off 1 watt of heat. It leaves through the metal pad.', show: ['chip', 'pad'], set: [{ step: 1, part: 'chip', text: '1 W' }], flows: [{ step: 2, link: 'a', value: '1 W' }] },
    { title: 'Copper is the radiator', say: 'The copper spreads the heat, and the whole board gives it to the air. More copper means a cooler chip.', show: ['cu', 'air'], focus: ['pad', 'cu', 'air'], flows: [{ step: 1, link: 'b', value: '1 W' }, { step: 2, link: 'c', value: '1 W' }] },
    { title: 'Add it up', say: 'With 28 degrees per watt from pad to air, the pad gets 25 + 28 = 53 degrees, and the chip 55.', focus: ['chip', 'pad', 'air'], set: [{ step: 1, part: 'air', text: '25 °C' }, { step: 2, part: 'pad', text: '53 °C' }, { step: 3, part: 'chip', text: '55 °C' }] },
    { title: 'Twice the watts', say: 'At 2 watts the rise doubles: 85 degrees in the chip. Many chips may not pass 125.', view: 'plan', set: [{ step: 1, part: 'chip', text: '85 °C' }, { step: 1, part: 'pad', text: '81 °C' }] },
  ],
};

/** IPC-2221, outer layer, 35 µm copper, 10 degrees warmer: 2 A needs 0.79 mm; 50 mm of 0.8 mm lose 61 mV at 2 A. */
const track: FilmSpec = {
  title: 'How wide a copper track must be',
  parts: [
    { id: 'src', label: 'Supply', sub: '5 V', kind: 'power', at: [0, 0] }, { id: 'tr', label: 'Copper track', sub: '50 mm long, 35 µm thick', kind: 'plain', at: [1.2, 0] }, { id: 'load', label: 'Load', sub: 'takes 2 A', kind: 'io', at: [2.4, 0] },
    { id: 'rule', label: 'IPC-2221', sub: 'the common rule', kind: 'control', at: [1.2, 1.5] },
  ],
  links: [{ id: 'a', from: 'src', to: 'tr', kind: 'power' }, { id: 'b', from: 'tr', to: 'load', kind: 'power' }, { id: 'r', from: 'rule', to: 'tr', kind: 'control' }],
  scenes: [
    { title: 'Current warms copper', say: 'A track is a thin strip of copper. The more current it carries, the warmer it gets.', show: ['src', 'tr', 'load'], flows: [{ step: 1, link: 'a', value: '2 A' }, { step: 2, link: 'b', value: '2 A' }] },
    { title: 'The rule', say: 'For 10 degrees of warming on the outside of a board, 2 amperes need about 0.8 millimetres.', show: ['rule'], focus: ['rule', 'tr'], flows: [{ step: 1, link: 'r', value: '0.8 mm' }], set: [{ step: 2, part: 'tr', text: '0.8 mm' }] },
    { title: 'Voltage is lost too', say: 'Over 50 millimetres this track loses about 61 millivolts. The load gets 4.94 volts instead of 5.', focus: ['src', 'tr', 'load'], set: [{ step: 1, part: 'src', text: '5 V' }, { step: 2, part: 'tr', text: '-61 mV' }, { step: 3, part: 'load', text: '4.94 V' }] },
    { title: 'Short and wide', say: 'Half the length or twice the width halves the loss. The way back through ground counts as well.', view: 'plan' },
  ],
};

/** The look-up in Electronics Studio (docs/PARTS_LIBRARY.md). LM358: two amplifiers, 8 pins, supply on 8, ground on 4. */
const lookup: FilmSpec = {
  title: 'Look up a part in ARO',
  parts: [
    { id: 'st', label: 'Electronics Studio', sub: 'in the Studios menu', kind: 'plain', at: [0, 0] }, { id: 'q', label: 'Look up a part', sub: 'type its name', kind: 'control', at: [1.2, 0] }, { id: 'lib', label: 'Parts library', sub: 'over 20,000 parts', kind: 'memory', at: [2.4, 0] },
    { id: 'pin', label: 'Pins and package', kind: 'io', at: [2.4, 1.5] }, { id: 'ds', label: 'Data sheet', sub: 'at the maker', kind: 'memory', at: [1.2, 1.5] }, { id: 'use', label: 'Your question', sub: 'in the chat', kind: 'compute', at: [0, 1.5] },
  ],
  links: [{ id: 'a', from: 'st', to: 'q' }, { id: 'b', from: 'q', to: 'lib' }, { id: 'c', from: 'lib', to: 'pin' }, { id: 'd', from: 'pin', to: 'ds' }, { id: 'e', from: 'ds', to: 'use' }],
  scenes: [
    { title: 'Type the name', say: 'Open Electronics Studio and go to Look up a part. Type what is printed on the part, such as LM358.', show: ['st', 'q'], flows: [{ step: 1, link: 'a' }], set: [{ step: 2, part: 'q', text: 'LM358' }] },
    { title: 'See its pins', say: 'ARO finds it in the library and shows each pin. The LM358 has 8; pin 8 is the supply, pin 4 ground.', show: ['lib', 'pin'], focus: ['q', 'lib', 'pin'], flows: [{ step: 1, link: 'b', value: 'LM358' }, { step: 2, link: 'c', value: '8 pins' }] },
    { title: 'Open the data sheet', say: "The link leads to the maker's data sheet. It has the last word on every limit.", show: ['ds'], focus: ['pin', 'ds'], flows: [{ step: 1, link: 'd' }] },
    { title: 'Ask about it', say: 'Or simply ask in the chat: which supply may an LM358 have? ARO looks in the same library.', show: ['use'], focus: ['ds', 'use', 'lib'], flows: [{ step: 1, link: 'e', value: 'V max?' }] },
  ],
};

export const LESSONS: Lesson[] = [
  { id: 'board', about: /\b(?:pcbs?|(?:printed )?circuit boards?)\b/i, not: /\b(?:mother-?boards?|breadboards?|recycl\w+|repair\w*|solder\w*|hot|heat\w*|tracks?|traces?|layers?)\b/i, film: board },
  { id: 'heat', about: /\b(?:heat ?sinks?|(?:parts?|chips?|components?|regulators?|transistors?)\b.{0,30}\b(?:hot|heat(?:s|ed)?(?: up)?|warm|cool(?:ed|s)?))\b/i, not: /\b(?:fans?|liquid|water|laptop|phone|solder\w*|weather|thermal paste)\b/i, film: heat },
  { id: 'track', about: /\b(?:(?:pcb|copper|board) (?:tracks?|traces?)|(?:track|trace) widths?|how wide .{0,20}(?:tracks?|traces?))\b/i, film: track },
  { id: 'lookup', about: /\blook(?:ing)? up (?:a |an |the |electronic |my )*(?:parts?|components?)\b/i, film: lookup },
  { id: 'alu', about: /\b(?:alu|arithmetic logic unit)\b/i, film: alu },
  { id: 'inverter', about: /\bcmos\b|\bnot gate\b/i, not: /\b(?:camera|image|sensor|battery|bios)\b/i, film: inverter },
  { id: 'gates', about: /\b(?:logic gates?|half adder|xor gate|and gate|binary add(?:er|ition))\b/i, film: gates },
  { id: 'memory', about: /\b(?:ram|sram|computer memory|memory (?:address|cells?|chip|works?))\b/i, not: /\b(?:dram|flash|human|brain|cache)\b/i, film: memory },
  { id: 'buck', about: /\b(?:buck|step[- ]?down) (?:converters?|regulators?)\b/i, film: buck },
  { id: 'supply', about: /\bpower suppl(?:y|ies)\b/i, not: /\b(?:switch(?:ing|ed)?|smps|atx|pc|computer|bench|solar|uninterrupt\w+)\b/i, film: supply },
  { id: 'sensor', about: /\b(?:temperature sensors?|analog(?:ue)?[- ]to[- ]digital|adc|a\/d converters?)\b/i, film: sensor },
  { id: 'cpu8', about: /\b(?:cpu|processors?|microprocessors?|von neumann|instruction cycle|fetch.{0,12}execute)\b/i, not: /\b(?:gpu|npu|tpu|ai|neural|word|food|pipelin\w+|multi-?core|cache|out[- ]of[- ]order|risc-?v|arm|x86|quantum|(?:16|32|64)-?bit)\b/i, film: cpu8 },
];

/** The checked explanation for a question, or null when it asks for something else or for more than the lesson holds. */
export function lessonFor(text: string): Lesson | null {
  const found = LESSONS.filter((l) => l.about.test(text) && !l.not?.test(text));
  return found.length === 1 && text.length < 200 ? found[0] : null;
}
