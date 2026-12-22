// Pictures in electronics work: what may be taken from them, and that a design keeps to them (docs/ELECTRONICS_AND_CHIPS.md).
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertFalse, assertStringIncludes } from 'jsr:@std/assert@1';
import { electronicsDesign } from '../aro-jobs/electronics_engine.ts';
import { readCircuit } from '../_shared/electronics/design.ts';
import { amounts, awayFromPicture, checkReading, colourBands, comparedWithPicture, E96, holds, markingValue, readSeen, seenBlock, seenFigures } from '../_shared/electronics/picture.ts';
import type { PictureAnalysis } from '../_shared/vision/analysis.ts';
import { FILTER_BRIEF, FILTER_TURNS, runEngine, world } from './electronics_world.ts';

const RECORDED = JSON.parse(Deno.readTextFileSync(new URL('./fixtures/electronics.json', import.meta.url)));
const played = (list: any[]) => { let i = 0; return () => list[Math.min(i++, list.length - 1)]; };
const report = (x: Partial<PictureAnalysis>): PictureAnalysis => ({ kind: 'schematic', summary: '', text: [], objects: [], relations: [], details: [], unsure: [], ...x } as PictureAnalysis);
const reading = (x: Record<string, unknown>) => ({ kind: 'schematic', design: 'circuit', title: 'Low-pass filter', parts: [], nets: [], links: [], figures: [], unclear: [], brief: '', ...x });

Deno.test('amounts are read the way engineers write them', () => {
  const cases: [string, number[]][] = [
    ['4k7', [4700]], ['4.7 kΩ', [4700]], ['4R7', [4.7]], ['100nF', [1e-7]], ['0.1 µF', [1e-7]], ['1MEG', [1e6]], ['1,000 Ω', [1000]], ['2,2k', [2200]], ['12 V and 3.3V', [12, 3.3]],
    ['5 mA', [0.005]], ['5 MHz', [5e6]], ['470', [470]], ['10 m', [0.01]], ['3 parts', [3]], ['5 mm', [5]], ['R1', []], ['LM317', []], ['8 bits', [8]], ['25%', [25]],
  ];
  for (const [s, want] of cases) assertEquals(amounts(s), want, s);
});

Deno.test('a value counts only when it stands in the text', () => {
  for (const [where, value, want] of [
    ['resistor R1, 4.7 kΩ', '4k7', true], ['resistor R1, 4.7 kΩ', '47k', false], ['C1 100nF', '0.1 µF', true], ['regulator LM317T', 'LM317', true], ['regulator LM317', 'LM337', false],
    ['R10 is 10k', '1k', false], ['supply +12V', '12 V', true], ['supply +12V', '2 V', false], ['1N4148 diode', '1N4148', true], ['1N4148 diode', '1N4007', false], ['', '5 V', false], ['5 V', '', false],
  ] as [string, string, boolean][]) assertEquals(holds(where, value), want, `${value} in "${where}"`);
});

Deno.test('codes on parts are worked out by rule', () => {
  assertEquals(colourBands(['yellow', 'violet', 'red', 'gold']), { ohms: 4700, tolerance: 5, turned: false });
  assertEquals(colourBands(['brown', 'black', 'black', 'red', 'brown']), { ohms: 10000, tolerance: 1, turned: false });
  assertEquals(colourBands(['gold', 'red', 'violet', 'yellow']), { ohms: 4700, tolerance: 5, turned: true });
  assertEquals(colourBands(['Purple', 'Gray', 'black', 'gold']), null); // 78 is not made
  assertEquals(colourBands(['yellow', 'violet']), null);
  assertEquals([E96[0], E96[1], E96[95], E96[47]], [100, 102, 976, 309]);
  for (const [type, code, want] of [
    ['resistor', '103', '10 kΩ'], ['resistor', '4702', '47 kΩ'], ['resistor', '4R7', '4.7 Ω'], ['resistor', 'R010', '10 mΩ'], ['resistor', '01C', '10 kΩ'], ['resistor', '000', '0 Ω'],
    ['capacitor', '104K', '100 nF'], ['capacitor', '220', '22 pF'], ['inductor', '101', '100 µH'], ['inductor', '4R7', '4.7 µH'], ['ic', '103', null], ['resistor', 'ABC', null], ['capacitor', '4702', null],
  ] as [any, string, string | null][]) assertEquals(markingValue(type, code), want, `${type} ${code}`);
});

Deno.test('nothing passes that the picture or the user did not give', () => {
  const r = report({
    summary: 'A hand-drawn low-pass filter.', text: [{ text: 'R1 4k7' }, { text: 'Vin 5V' }] as any,
    objects: [{ text: 'resistor R1, 4k7', sure: 'sure' }, { text: 'capacitor C1, looks like 33n', sure: 'guess' }, { text: 'chip U1', sure: 'sure' }] as any,
    relations: ['R1 connects IN to OUT', 'C1 connects OUT to GND'], unsure: ['the value of C1'],
  });
  const { seen, design, brief } = checkReading(reading({
    parts: [
      { ref: 'R1', type: 'resistor', what: 'series resistor', value: '4k7', sure: 'sure' },
      { ref: 'C1', type: 'capacitor', what: 'to ground', value: '33n', sure: 'sure' },
      { ref: 'U1', type: 'ic', what: 'op-amp', value: 'LM358', sure: 'sure' },
      { ref: 'R9', type: 'resistor', what: 'load', value: '10k', sure: 'sure' },
    ],
    nets: [{ name: 'OUT', pins: ['R1.2', 'C1.1', 'Q7.B'], sure: 'sure' }, { name: 'IN', pins: ['R1.1'], sure: 'sure' }, { name: 'zz', pins: ['C1.2'], sure: 'sure' }],
    figures: [{ name: 'input voltage', value: '5V', sure: 'sure' }, { name: 'cut-off', value: '1 kHz', sure: 'sure' }, { name: 'supply current', value: '20 mA', sure: 'sure' }],
    brief: 'Rebuild this low-pass filter. It must carry 20 mA. The cut-off is 1 kHz.',
  }), [r], 'I want 1 kHz');
  assertEquals(design, 'circuit');
  const part = (ref: string) => seen.parts.find((p) => p.ref === ref)!;
  assertEquals([part('R1').value, part('R1').sure], ['4k7', 'sure']);
  assertEquals([part('C1').value, part('C1').sure], ['33n', 'guess']); // the picture said guess
  assertEquals(part('U1').value, ''); // an invented part number
  // R9 is not in the picture: it gets a name of ARO's own, and its value is not believed.
  assertEquals(part('R9'), undefined);
  assertEquals(seen.parts.find((p) => p.named)?.value, '');
  assertEquals(seen.nets.map((n) => [n.name, n.pins]), [['OUT', ['R1.2', 'C1.1']], ['IN', ['R1.1']]]);
  assertEquals(seen.figures.map((f) => [f.name, f.basis]), [['input voltage', 'read'], ['cut-off', 'user']]);
  assertEquals(brief, 'Rebuild this low-pass filter. The cut-off is 1 kHz.');
  assert(seen.unclear.some((q) => q === 'What is the value of U1?'));
  assert(seen.unclear.some((q) => q === 'Where does the other end of C1 go?'));
});

Deno.test('a code is worked out only on a real part, and what the user says wins', () => {
  const r = report({ kind: 'photo of a circuit board', objects: [{ text: 'chip resistor R3 marked 103', sure: 'sure' }, { text: 'resistor R4 with bands yellow, violet, red, gold', sure: 'sure' }] as any });
  const a = reading({
    kind: 'board', parts: [
      { ref: 'R3', type: 'resistor', what: '', value: '', marking: '103', sure: 'sure' }, { ref: 'R4', type: 'resistor', what: '', value: '', bands: ['yellow', 'violet', 'red', 'gold'], sure: 'sure' },
    ],
  });
  const { seen } = checkReading(a, [r], '');
  assertEquals(seen.parts.map((p) => [p.value, p.basis, p.sure]), [['10 kΩ', 'worked_out', 'sure'], ['4.7 kΩ', 'worked_out', 'likely']]);
  assertStringIncludes(seen.unclear.join(' '), 'connections could not be followed');
  assertEquals(checkReading({ ...a, kind: 'schematic' }, [r], '').seen.parts[0].value, '');
  const mine = checkReading({ ...a, parts: [{ ref: 'R3', type: 'resistor', what: '', value: '22k', marking: '103', sure: 'guess' }] }, [r], 'R3 is really 22k').seen.parts[0];
  assertEquals([mine.value, mine.basis, mine.sure], ['22k', 'user', 'sure']);
});

const SEEN = {
  kind: 'schematic', title: 'RC filter', links: [], unclear: ['The value of C1'], figures: [{ name: 'signal', value: '5 V', sure: 'sure', basis: 'read' }, { name: 'load', value: '2 mA', sure: 'guess', basis: 'read' }],
  parts: [{ ref: 'R1', type: 'resistor', what: 'series resistor', value: '1k', sure: 'sure', basis: 'read' }, { ref: 'C1', type: 'capacitor', what: 'to ground', value: '100n', sure: 'likely', basis: 'read' }],
  nets: [{ name: 'OUT', pins: ['R1.2', 'C1.1'], sure: 'sure' }],
};
const circuit = (turn: any) => { const d = readCircuit(turn[1], FILTER_BRIEF); assert('design' in d, JSON.stringify(d)); return (d as any).design; };

Deno.test('the finished circuit is compared with the picture part by part', () => {
  const seen = readSeen(SEEN) as any;
  const d = circuit(FILTER_TURNS[1]);
  assertEquals(comparedWithPicture(seen, d).map((k) => [k.ref, k.now, k.state]), [['R1', '1 kΩ', 'same'], ['C1', '160 nF', 'changed']]);
  const away = awayFromPicture(seen, d);
  assertEquals(away.length, 1);
  assertStringIncludes(away[0], 'C1 is 100n');
  assertEquals(awayFromPicture(seen, { ...d, assumptions: ['C1 is 160 nF instead of 100 nF, for 1 kHz.'] }), []);
  assertEquals(awayFromPicture(undefined, d), []);
  // Joined in the picture, apart in the netlist.
  const apart = { ...d, netlist: 'V1 in 0 5\nR1 in a 1k\nC1 b 0 100n' };
  assertStringIncludes(awayFromPicture(seen, apart).join('\n'), 'share no node');
});

Deno.test('a reading from an app is cut to size, and a damaged one refused', () => {
  assertEquals(readSeen(undefined), undefined);
  assertEquals(typeof readSeen('x'), 'string');
  assertEquals(typeof readSeen({ title: 'a' }), 'string');
  const big = readSeen({ ...SEEN, parts: Array(500).fill(SEEN.parts[0]), title: 'x'.repeat(5000) }) as any;
  assertEquals([big.parts.length, big.title.length], [80, 100]);
  const mine = readSeen({ ...SEEN, parts: [{ ...SEEN.parts[1], value: '150n', basis: 'user', sure: 'guess' }] }) as any;
  assertEquals(mine.parts[0].sure, 'sure');
  assertEquals(seenFigures(readSeen(SEEN) as any), 'signal: 5 V');
  assertStringIncludes(seenBlock(readSeen(SEEN) as any), 'C1: to ground, 100n (likely, not certain)');
  assertEquals(typeof electronicsDesign.validate!({ brief: FILTER_BRIEF, seen: 'x' } as any), 'string');
});

Deno.test('a design from a picture owns up to every change, and the report shows both', async () => {
  const own = structuredClone(FILTER_TURNS[1]) as any;
  own[1].assumptions.push('C1 is 160 nF, not the 100 nF of the picture, so that the cut-off is 1 kHz.');
  const w = world([FILTER_TURNS[1], own], played([RECORDED.filter[1]]));
  const { end, stages } = await runEngine(electronicsDesign, w.ctx, { kind: 'circuit', brief: FILTER_BRIEF, seen: SEEN });
  assertEquals([end.kind, end.output?.checks.passed], ['done', true], end.message);
  assert(stages.includes('Comparing with your picture'));
  assertStringIncludes(w.asked[0].user, 'R1: series resistor, 1k');
  assertStringIncludes(w.asked[1].user, 'C1 is 100n in the user\'s picture');
  assertEquals(w.jobs.length, 1);
  const text: string = end.asset.version.text;
  for (const x of ['## From your picture', '| C1 | 100n | Likely | 160 nF | **Changed** |', '| R1 | 1k | Read clearly | 1 kΩ | Same |', 'The value of C1']) assertStringIncludes(text, x);
  const plain = await runEngine(electronicsDesign, world(FILTER_TURNS, played(RECORDED.filter)).ctx, { kind: 'circuit', brief: FILTER_BRIEF });
  assertFalse(plain.end.asset.version.text.includes('From your picture'));
});
