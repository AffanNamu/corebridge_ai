// Electronics Studio (docs/ELECTRONICS_AND_CHIPS.md). The app has the same: apps/mobile/lib/core/studios/electronics.dart.

import type { ImageAttachment } from './attachments';
import { events } from './visual';

export type DesignKind = 'circuit' | 'logic';

export type Sure = 'sure' | 'likely' | 'guess';
export interface SeenPart { ref: string; type: string; what: string; value: string; sure: Sure; basis: 'read' | 'worked_out' | 'user'; from?: string; named?: true }
/** What a design may take from the user's pictures, as the server checked it (_shared/electronics/picture.ts). */
export interface Seen {
  kind: string; title: string; parts: SeenPart[]; nets: { name: string; pins: string[]; sure: Sure }[]; links: string[];
  figures: { name: string; value: string; sure: Sure; basis: 'read' | 'user' }[]; unclear: string[];
}
/** `seen` is null when the picture has nothing to do with electronics. */
export interface PictureReading { type: 'reading'; seen: Seen | null; design: DesignKind | null; brief: string; summary: string; cautions: string[] }

/** ARO reads the parts, connections and figures in up to four pictures. Nothing is saved but its notes on them. */
export async function readCircuit(images: ImageAttachment[], message: string, onStatus: (text: string) => void, signal: AbortSignal): Promise<PictureReading> {
  for await (const e of events<PictureReading | { type: 'status'; text: string }>({ turnId: crypto.randomUUID(), message, images, signal }, { action: 'circuit_read' })) {
    if (e.type === 'reading') return e;
    onStatus(e.text);
  }
  throw new Error('The picture could not be read just now. Try again in a moment.');
}

const names = (text: string, ref: string) => new RegExp(`(?<![A-Za-z0-9])${ref.replace(/[^A-Za-z0-9]/g, '\\$&')}(?![A-Za-z0-9])`, 'i').test(text);

/** The user corrects a part. ARO's question about its value is answered with that. */
export const corrected = (s: Seen, ref: string, value: string): Seen => ({
  ...s, parts: s.parts.map((p) => (p.ref === ref ? { ...p, value, sure: 'sure', basis: 'user', from: undefined } : p)),
  unclear: value ? s.unclear.filter((u) => !(names(u, ref) && /value|marking|read/i.test(u))) : s.unclear,
});

/** A new reading of more pictures keeps what the user corrected. */
export const keepCorrections = (before: Seen | null, now: Seen): Seen =>
  (before?.parts ?? []).filter((p) => p.basis === 'user').reduce((s, p) => (s.parts.some((x) => x.ref === p.ref) ? corrected(s, p.ref, p.value) : s), now);

/** How sure ARO is of a value, in words. */
export const basisOf = (p: SeenPart): string =>
  p.basis === 'user' ? 'Yours' : !p.value ? 'Not readable' : p.basis === 'worked_out' ? 'From its marking' : { sure: 'Read clearly', likely: 'Likely', guess: 'A guess' }[p.sure];

const TESTED = 'Tested in software, never built. Have an engineer review it before you make it.';
/** What the studio makes: a tested circuit or chip, or an explanation that moves (docs/DESIGN_VISUALIZATION.md). */
export type StudioKind = DesignKind | 'board' | 'explain';
export const DESIGN_KINDS: Record<StudioKind, { label: string; engine: string; title: string; action: string; list: string; note: string; hint: string; examples: [name: string, brief: string][]; checks: [what: string, how: string][] }> = {
  circuit: {
    label: 'Circuit', engine: 'electronics.design', title: 'Design and test the circuit', action: 'Design and test', list: 'What is tested', note: TESTED,
    hint: 'What should the circuit do? Give the voltages, currents, frequencies and limits you know.',
    examples: [
      ['Low-pass filter', 'A 1 kHz low-pass filter for a 0 to 5 V sensor signal. Less than 1 dB loss at 100 Hz and at least 15 dB less at 10 kHz.'],
      ['Motor switch', 'A switch for a 12 V motor that draws 1 A, driven from a 5 V pin of a microcontroller. Protect it against the voltage spike of the motor.'],
      ['Step-down supply', 'A step-down supply from 24 V to 5 V for 2 A, with less than 50 mV of ripple.'],
    ],
    checks: [
      ['Every requirement', 'measured in the ngspice circuit simulator'],
      ['Load on every part', 'voltage, current and power against its limits'],
      ['Cold and hot', 'the same measurements at both temperatures'],
      ['100 builds', 'with the real tolerances of the parts'],
    ],
  },
  logic: {
    label: 'Digital chip', engine: 'electronics.design', title: 'Design and test the chip', action: 'Design and test', list: 'What is tested', note: TESTED,
    hint: 'What should the chip do? Give the clock rate, the widths of the numbers and how data comes in and out.',
    examples: [
      ['PWM generator', 'An 8-bit PWM generator for a 50 MHz clock. A new duty cycle starts only at the beginning of a period.'],
      ['UART transmitter', 'A UART transmitter: 115200 baud from a 50 MHz clock, 8 data bits, no parity, 1 stop bit, with a ready/valid input.'],
      ['Matrix unit for AI', 'A matrix unit for AI that multiplies two 4 × 4 matrices of signed 8-bit numbers exactly, at 100 MHz or more.'],
    ],
    checks: [
      ['Simulated twice', 'in Icarus Verilog and in Verilator, which must agree'],
      ['Turned into gates', 'and tested again on the gates'],
      ['Rules proven', 'for every input, not only for examples'],
      ['Faults planted', 'up to 16 wrong gates that the tests must notice'],
      ['Speed', 'placed on a Lattice ECP5 FPGA with its real distances'],
    ],
  },
  board: {
    label: 'Circuit board', engine: 'electronics.board', title: 'Design, route and check the board', action: 'Design the board', list: 'What you get',
    note: 'Checked in software, never built. Two layers, up to 60 V, not for mains voltage. Have an engineer look at it before you order it.',
    hint: 'What should the board do? Name the chips you want, the supply, the plugs, and what each output has to deliver.',
    examples: [
      ['Sensor board', 'A board with an ESP32-S3 and a BME280 sensor, powered from USB-C, with reset and boot buttons and four free pins on a header.'],
      ['5 V supply', 'A supply board that turns 24 V into 5 V at 3 A, with screw terminals and a light that shows it is on.'],
      ['Relay driver', 'A board that switches a 12 V relay from a 3.3 V signal, with screw terminals and protection against the voltage spike of the coil.'],
    ],
    checks: [
      ['Real parts', 'with the pins and packages of ARO\'s parts library'],
      ['Schematic and board', 'checked by KiCad\'s own rules, and compared with each other'],
      ['Current and heat', 'worked out for every track and every warm part'],
      ['Factory files', 'Gerber, drill, parts list and positions, only when all checks pass'],
      ['KiCad project', 'yours to open and change'],
    ],
  },
  explain: {
    label: 'How it works', engine: 'explain.film', title: 'Draw it step by step', action: 'Show me', list: 'What you get',
    note: 'A concept drawing shows the idea, not a real product, and nothing in it was measured.',
    hint: 'What do you want to see working? A processor, a gearbox, a solar system…',
    examples: [
      ['8-bit processor', 'Show me how an 8-bit processor works.'],
      ['Step-down converter', 'Show me how a buck converter works.'],
      ['Computer memory', 'Show me how RAM works.'],
      ['Gearbox', 'Show me how a gearbox works.'],
    ],
    checks: [
      ['About 15 seconds', 'in a few steps, one idea in each'],
      ['Yours to turn', 'drag the drawing, or tap a step to jump to it'],
      ['One step changed', 'say what should be different, and the others stay'],
      ['Any colours you like', 'say what you want: a blue board, real chips, another speed'],
      ['A video', 'wide, vertical or square, when you ask for one'],
    ],
  },
};

/** The longest brief: a specification of some twenty pages (MAX_BRIEF in _shared/electronics/ask.ts). */
export const MAX_BRIEF = 40_000;
