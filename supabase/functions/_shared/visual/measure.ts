// Readings and limits (docs/VISUAL_INTELLIGENCE.md): numbers the user gives, compared with the device's own
// specification by code, never by a model. A photo is never measured: a number counts only when the user wrote it, or
// when it stands on an instrument's display in a photo.

/** Unit → [quantity, factor to its base unit]. */
const UNITS: Record<string, [string, number]> = {
  'V': ['voltage', 1], 'mV': ['voltage', 1e-3], 'kV': ['voltage', 1e3],
  'A': ['current', 1], 'mA': ['current', 1e-3], 'µA': ['current', 1e-6],
  'Ω': ['resistance', 1], 'kΩ': ['resistance', 1e3], 'MΩ': ['resistance', 1e6], 'mΩ': ['resistance', 1e-3],
  'W': ['power', 1], 'mW': ['power', 1e-3], 'kW': ['power', 1e3],
  'Hz': ['frequency', 1], 'kHz': ['frequency', 1e3], 'MHz': ['frequency', 1e6], 'rpm': ['speed', 1],
  'F': ['capacitance', 1], 'mF': ['capacitance', 1e-3], 'µF': ['capacitance', 1e-6], 'nF': ['capacitance', 1e-9], 'pF': ['capacitance', 1e-12],
  'Pa': ['pressure', 1], 'kPa': ['pressure', 1e3], 'MPa': ['pressure', 1e6], 'bar': ['pressure', 1e5], 'psi': ['pressure', 6894.757],
  'mm': ['length', 1e-3], 'cm': ['length', 1e-2], 'm': ['length', 1], 'in': ['length', 0.0254],
  'Nm': ['torque', 1], 'g': ['mass', 1e-3], 'mg': ['mass', 1e-6], 'kg': ['mass', 1], 'L': ['volume', 1], 'mL': ['volume', 1e-3],
  's': ['time', 1], 'ms': ['time', 1e-3], 'min': ['time', 60], '%': ['percent', 1], 'pH': ['ph', 1],
  '°C': ['temperature', 1], '°F': ['temperature', 1], 'K': ['temperature', 1],
};

/** The ways people write a unit. Longest first in the pattern, so "millivolts" isn't read as "m". */
const WRITTEN: [string, string][] = [
  ['millivolts?|mv', 'mV'], ['kilovolts?|kv', 'kV'], ['volts?|v(?:dc|ac)?|vdc|vac', 'V'],
  ['milli-?amps?|milliamperes?|ma', 'mA'], ['micro-?amps?|[µμu]a', 'µA'], ['amps?|amperes?|a', 'A'],
  ['kilo-?ohms?|k\\s?ohms?|k[Ωω]', 'kΩ'], ['meg-?ohms?|mega-?ohms?|m[Ωω]', 'MΩ'], ['ohms?|[Ωω]', 'Ω'],
  ['milliwatts?|mw', 'mW'], ['kilowatts?|kw', 'kW'], ['watts?|w', 'W'],
  ['khz', 'kHz'], ['mhz', 'MHz'], ['hertz|hz', 'Hz'], ['rpm', 'rpm'],
  ['micro-?farads?|[µμu]f', 'µF'], ['nano-?farads?|nf', 'nF'], ['pico-?farads?|pf', 'pF'],
  ['kpa', 'kPa'], ['mpa', 'MPa'], ['pascals?|pa', 'Pa'], ['bars?', 'bar'], ['psi', 'psi'],
  ['degrees? celsius|celsius|°\\s?c|deg c', '°C'], ['degrees? fahrenheit|fahrenheit|°\\s?f|deg f', '°F'], ['kelvin', 'K'],
  ['millimet(?:er|re)s?|mm', 'mm'], ['centimet(?:er|re)s?|cm', 'cm'], ['met(?:er|re)s?', 'm'], ['inch(?:es)?', 'in'],
  ['newton-?met(?:er|re)s?|n[·.]?m', 'Nm'], ['kilograms?|kg', 'kg'], ['milligrams?|mg', 'mg'], ['grams?|g', 'g'],
  ['millilit(?:er|re)s?|ml', 'mL'], ['lit(?:er|re)s?|l', 'L'],
  ['milliseconds?|ms', 'ms'], ['seconds?|secs?|s', 's'], ['minutes?|mins?', 'min'], ['percent|%', '%'], ['ph', 'pH'],
];
const EXACT = new Map(WRITTEN.map(([p, u]) => [u, new RegExp(`^(?:${p})$`, 'i')]));

/** The unit as ARO writes it, or null. "M" and "m" differ in front of Ω and Hz only as far as people type them. */
export function unitOf(raw: string): string | null {
  const t = raw.trim().replace(/\.$/, '');
  if (t in UNITS) return t;
  for (const [u, r] of EXACT) if (r.test(t)) return u;
  return null;
}

export const quantityOf = (unit: string): string | null => UNITS[unit]?.[0] ?? null;

/** The value in its quantity's base unit, so 500 mV and 0.5 V compare. Null for a unit ARO doesn't know. */
export function toBase(value: number, unit: string): number | null {
  const u = UNITS[unit];
  if (!u) return null;
  if (unit === '°F') return (value - 32) * 5 / 9;
  if (unit === 'K') return value - 273.15;
  return value * u[1];
}

const NUMBER = '[-+−–]?\\d+(?:[.,]\\d+)?';
const UNIT = WRITTEN.map(([p]) => p).join('|');
const QUANTITY = new RegExp(`(?<![\\w.,])(${NUMBER})\\s?(${UNIT})(?![\\p{L}\\d])`, 'giu');

export function numberOf(raw: string): number {
  return Number(raw.replace(/[−–]/g, '-').replace(',', '.'));
}

export interface Quantity {
  value: number;
  unit: string;
  /** Where it stands in the text. */
  at: number;
  end: number;
}

/** Every "number unit" in a text. */
export function quantities(text: string): Quantity[] {
  const out: Quantity[] = [];
  for (const m of text.matchAll(QUANTITY)) {
    const unit = unitOf(m[2]);
    const value = numberOf(m[1]);
    // "12 s" and "5 a" are too easily something else without a capital or a word.
    if (!unit || !Number.isFinite(value) || (/^[asglm]$/.test(m[2]) && /^\s/.test(m[0].slice(m[1].length)))) continue;
    out.push({ value, unit, at: m.index, end: m.index + m[0].length });
  }
  return out;
}

export interface SaidReading {
  value: number;
  unit: string;
  place: string;
  /** "USB gives 5 V" can be a reading or a fact about the device: only a step that asked for it, or the model, tells. */
  maybe?: boolean;
}

const MEASURED = /\b(?:measur(?:e[sd]?|ing)|reads?|reading|got|get(?:ting)?|shows?|showing|showed|displays?|found|see(?:ing)?)\b/i;
const TEST_POINT = /\btp ?\d+\b|\btest point\b/i;
const READS = /\b(?:measur(?:e[sd]?|ing)|reads?|reading|got|get(?:ting)?|shows?|showing|showed|displays?|found|see(?:ing)?|gives?|gave|is (?:now |at |only |about )?|it'?s|was)\s*(?:me\s*)?(?:about|around|only|just|roughly|exactly|a|an|=|:)?\s*$/i;
const SHOULD = /\b(?:should (?:be|read|have|get|show)|supposed to be|must be|expects?|expected|need(?:s|ed)?|rated(?: at| for)?|requires?|runs? (?:on|at|from)|works? (?:on|at)|nominal|spec\w*|datasheet|normally|usually|power(?:ed)? (?:by|from|with))\b[^.;!?\n]{0,25}$/i;
/** "the 5V rail", "a 12 V supply": the number names the thing. */
const NAMES_IT = /^\s*(?:dc |ac |usb )?(?:rails?|lines?|supply|supplies|power|pins?|pads?|output|input|battery|batteries|adapt[eo]rs?|chargers?|regulators?|relays?|motors?|leds?|fuses?|resistors?|capacitors?|caps?|test points?|points?|side|bus|board|circuit)\b/i;
const PLACE_AFTER = /^\s*(?:dc |ac )?(?:at|on|across|between|from|over|in)\s+(?:the |my )?([^.,;!?\n]{1,60})/i;
const PLACE_BEFORE = /^\s*(?:i (?:have )?(?:measured|got|checked|tested)\s+)?(?:the |my |on |at |across )*(.{2,60}?)\s+(?:is|was|reads?|shows?|showed|measures?|measured|gives?|gave|=|:)\s*(?:now|at|only|just|about|around|me|a|=|:|\s)*$/i;

/** The readings a user reports in plain words ("TP1 reads 3.2 V", "I get 0 volts on the 5V rail"). English and simple forms. */
export function saidReadings(text: string): SaidReading[] {
  const out: SaidReading[] = [];
  for (const q of quantities(text)) {
    const before = text.slice(Math.max(0, q.at - 110), q.at);
    const after = text.slice(q.end, q.end + 90);
    if (SHOULD.test(before) || NAMES_IT.test(after)) continue;
    const placeBefore = before.split(/[;,\n]|[.!?]\s|\b(?:and|but|then|while)\b/i).at(-1)!.replace(/:\s*$/, ' :').match(PLACE_BEFORE)?.[1]?.trim() ?? '';
    if (!READS.test(before) && !placeBefore) continue;
    const place = (after.match(PLACE_AFTER)?.[1] ?? (/^(?:it|that|this|there|i|we|meter|multimeter|the (?:multi)?meter|reading|which|now)$/i.test(placeBefore) ? '' : placeBefore))
      .replace(/\s+(?:and|but|then|so|which|when|while|with|using|after|before)\b.*$/i, '').trim();
    const sure = MEASURED.test(before) || TEST_POINT.test(place);
    out.push({ value: q.value, unit: q.unit, place: place.slice(0, 80), ...(sure ? {} : { maybe: true }) });
  }
  return out;
}

/** A whole message that is only a reading, as an answer to the step ARO asked for: "3.2", "0 volts", "about 4.9V". */
export function bareReading(text: string, unit: string | undefined): SaidReading | null {
  const m = text.trim().replace(/[.!]+$/, '').match(new RegExp(`^(?:it'?s |i got |i get |got |about |around |only |reads |it reads |shows )*(${NUMBER})\\s?(${UNIT})?$`, 'i'));
  if (!m) return null;
  const u = m[2] ? unitOf(m[2]) : unit ?? null;
  const value = numberOf(m[1]);
  return u && Number.isFinite(value) ? { value, unit: u, place: '' } : null;
}

export interface Limits {
  value?: number;
  unit?: string;
  /** Percent either side of value. */
  tolerance?: number;
  min?: number;
  max?: number;
}

/** Used only when neither the user nor a document gives a tolerance, and always said. */
export const ASSUMED_TOLERANCE = 5;

/** The allowed range in the limits' own unit; `assumed` when the tolerance is ARO's. */
export function rangeOf(l: Limits): { min: number; max: number; assumed: boolean } | null {
  if (typeof l.min === 'number' && typeof l.max === 'number' && l.min <= l.max) return { min: l.min, max: l.max, assumed: false };
  if (typeof l.value !== 'number') return null;
  const t = typeof l.tolerance === 'number' && l.tolerance >= 0 && l.tolerance <= 100 ? l.tolerance : ASSUMED_TOLERANCE;
  const d = Math.abs(l.value) * t / 100;
  return { min: l.value - d, max: l.value + d, assumed: l.tolerance === undefined };
}

export type Verdict = 'in_range' | 'low' | 'high';

/** A reading against the limits, or null when they can't be compared (another quantity, no limits). */
export function verdict(value: number, unit: string, limits: Limits): { verdict: Verdict; min: number; max: number; assumed: boolean } | null {
  const range = rangeOf(limits);
  if (!range || !limits.unit || quantityOf(unit) === null || quantityOf(unit) !== quantityOf(limits.unit)) return null;
  const v = toBase(value, unit)!;
  const lo = toBase(range.min, limits.unit)!;
  const hi = toBase(range.max, limits.unit)!;
  const slack = Math.max(Math.abs(lo), Math.abs(hi)) * 1e-9;
  return { verdict: v < lo - slack ? 'low' : v > hi + slack ? 'high' : 'in_range', ...range };
}

/** Do two readings agree, within a percentage of the larger one? */
export function agree(a: { value: number; unit: string }, b: { value: number; unit: string }, percent = 2): boolean {
  if (quantityOf(a.unit) !== quantityOf(b.unit)) return false;
  const x = toBase(a.value, a.unit), y = toBase(b.value, b.unit);
  return x !== null && y !== null && Math.abs(x - y) <= Math.max(Math.abs(x), Math.abs(y)) * percent / 100;
}

export const plain = (n: number): string => String(Number(n.toPrecision(6)));
/** "4.98 V", and "1 MΩ" rather than "1000000 Ω". */
export function shown(value: number, unit: string): string {
  if (unit === 'Ω' || unit === 'Hz') {
    if (Math.abs(value) >= 1e6) return `${plain(value / 1e6)} M${unit}`;
    if (Math.abs(value) >= 1e3) return `${plain(value / 1e3)} k${unit}`;
  }
  return `${plain(value)}${unit === '%' ? '' : ' '}${unit}`;
}
/** "4.75 to 5.25 V", "1 kΩ to 1 MΩ". */
export function shownRange(min: number, max: number, unit: string): string {
  const [a, b] = [shown(min, unit), shown(max, unit)];
  const tail = b.slice(b.lastIndexOf(' '));
  return a.endsWith(tail) ? `${a.slice(0, -tail.length)} to ${b}` : `${a} to ${b}`;
}

/** Is this very number (with a unit of the same quantity, when it has one) written in the text? */
export function writtenIn(text: string, value: number, unit?: string): boolean {
  for (const q of quantities(text)) {
    if (unit && quantityOf(q.unit) === quantityOf(unit) && agree(q, { value, unit }, 0.01)) return true;
  }
  // The number alone: a meter shows "3.28" without a unit, and people write "it was 3.28".
  const all = [...text.matchAll(/(?<![\d.,])[-−]?\d+(?:[.,]\d+)?(?![\d.,]*\d)/g)].map((m) => numberOf(m[0]));
  return all.some((n) => Math.abs(n - value) < 1e-9) && !quantities(text).some((q) => q.value === value && unit && quantityOf(q.unit) !== quantityOf(unit));
}
