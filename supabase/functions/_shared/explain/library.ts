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

export const LESSONS: Lesson[] = [{ id: 'cpu8', about: /\b(?:cpu|processor|microprocessor|von neumann|instruction cycle|fetch.{0,12}execute)\b/i, film: cpu8 }];
