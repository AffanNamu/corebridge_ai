// The world of the circuit board tests: the parts library with a few real rows, a model that is played by two known designs
// (with faults on purpose), and the board machine either as recorded results of KiCad (fixtures/boards.json) or KiCad itself
// (scripts/record_boards.ts, which makes that recording).
// deno-lint-ignore-file no-explicit-any

import type { BoardDesign } from '../_shared/electronics/board.ts';
import { ORDINARY, ordinary } from '../_shared/electronics/board_parts.ts';
import { type Kept, type Turn, world } from './electronics_world.ts';
import { testDb, type TestDb } from './pg.ts';

const example = (name: string): BoardDesign => JSON.parse(Deno.readTextFileSync(new URL(`../../../infra/board/examples/${name}.json`, import.meta.url)));
const SHORT = new Map([...Object.keys(ORDINARY), 'HEADER_6', 'SCREW_2'].map((k) => [ordinary(k)!.slice(0, 2).join(), k]));

/** An example of infra/board as the model would submit it. */
export function submitted(name: string, more: Record<string, unknown> = {}): Record<string, any> {
  const d = example(name);
  return {
    title: d.title, summary: `The ${name} board.`,
    parts: d.parts.map((p) => ({ ref: p.ref, part: SHORT.get([p.symbol, p.footprint].join()) ?? p.symbol.split(':')[1], value: p.value, ...(p.mpn ? { mpn: p.mpn } : {}), ...(p.near ? { near: p.near } : {}), ...(p.edge ? { edge: p.edge } : {}) })),
    nets: Object.entries(d.nets).map(([n, pins]) => ({ name: n, pins })),
    open: (d.unused ?? []).filter((u) => u.pin.startsWith('J')),
    volts: Object.entries(d.volts!).map(([net, [min, max]]) => ({ net, min, max })),
    limits: d.limits!.map((l) => ({ ...l, from: 'data sheet' })),
    currents: d.currents!.map((c) => ({ net: c.net, from: c.from, to: Object.entries(c.to).map(([pin, amps]) => ({ pin, amps })) })),
    heat: (d.heat ?? []).map((h) => ({ ...h, why: 'worked out at full load' })), fast: d.fast, loops: d.loops, ...more,
  };
}

export const SUPPLY_BRIEF = 'Design a circuit board for a supply that turns 24 V into 5 V at 3 A, with screw terminals and a light.';
const supply = submitted('supply', {
  requirements: [{ text: '24 V in, 5 V at 3 A out', how: 'U1 (LM2596S-5) switches at 150 kHz, L1 and C3 smooth it.' }, { text: 'Screw terminals', how: 'J1 and J2' }, { text: 'A light', how: 'D2 with R1 at the output' }],
  assumptions: ['The input is not protected against wrong polarity.'],
});
const withPins = (d: Record<string, any>, net: string, edit: (pins: string[]) => string[]) => ({ ...d, nets: d.nets.map((n: any) => (n.name === net ? { ...n, pins: edit(n.pins) } : n)) });
/** First no limits for the regulator, then its on/off pin forgotten, which only KiCad's symbol shows. */
export const SUPPLY_TURNS: Turn[] = [
  ['submit_parts', { parts: [{ name: 'LM2596S-5', does: '5V 3A step-down regulator TO-263' }] }],
  ['submit_board', { ...supply, limits: [] }],
  ['submit_board', withPins(supply, 'GND', (p) => p.filter((x) => x !== 'U1.5'))],
  ['submit_board', { ...supply, correction: 'The on/off pin U1.5 was not connected. It is now on GND, which switches the regulator on.' }],
];

export const SENSOR_BRIEF = 'I need a PCB with an ESP32-S3 and a BME280 sensor, powered from USB-C, with reset and boot buttons and four free pins on a header.';
export const SENSOR_TURNS: Turn[] = [
  ['submit_parts', { parts: [{ name: 'ESP32-S3-WROOM-1', does: 'wifi module' }, { name: 'AMS1117-3.3', does: '3.3V 1A linear regulator' }, { name: 'BME280', does: 'humidity sensor' }] }],
  ['submit_board', submitted('sensor', { requirements: [{ text: 'ESP32-S3 with BME280', how: 'U1 reads U3 over I2C' }], assumptions: [] })],
];

export const BOARD_FIXTURE = new URL('./fixtures/boards.json', import.meta.url);
let shared: Promise<TestDb> | undefined;
export const boardLibrary = (rows: any[]) => shared ??= (async () => {
  const db = await testDb();
  for (const [i, p] of rows.entries()) {
    await db.sql('insert into aro_part_pins (id, pins) values ($1, $2::jsonb)', [i + 1, JSON.stringify(p.pins)]);
    await db.sql('insert into aro_parts (id, name, key, stem, lib, about, words, sheet, package, pins_id, pin_count) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$1,$10)',
      [i + 1, p.name, p.key, p.stem, p.lib, p.about, p.words, p.sheet, p.package, p.pins.length]);
  }
  return db;
})();

/** `tools` is KiCad, or its recording. Data sheets are not reachable here. */
export async function boardWorld(turns: Turn[], rows: any[], tools: (files: Record<string, string>, command: string, keep: string[]) => Promise<Kept> | Kept) {
  const w = world(turns, tools);
  const { sandbox, fetchImpl, ...rest } = w.ctx;
  const closed = ((input: any, init?: any) => (/sandbox\.example|aro\.example/.test(String(input)) ? fetchImpl(input, init) : Promise.resolve(new Response('', { status: 404 })))) as typeof fetch;
  return { ...w, ctx: { ...rest, fetchImpl: closed, boards: { ...sandbox, fetchImpl: closed }, db: await boardLibrary(rows) } };
}
