// Safety for real-world help (docs/VISUAL_INTELLIGENCE.md): what kind of danger a job has, what the user is told with
// every step, and which steps ARO never gives. Decided by code from the words and numbers in the project, whatever the
// model writes. When in doubt it is treated as more dangerous, and it never gets less dangerous by itself.

import { quantities, toBase } from './measure.ts';

export type Hazard = 'unknown' | 'low' | 'mains' | 'high_energy' | 'other';

/** Extra-low voltage ends at 50 V AC / 120 V DC (IEC 61140); ARO can't tell AC from DC in a message, so it uses 50 V. */
export const SAFE_VOLTS = 50;

const MAINS = /\b(?:mains|wall (?:socket|outlet|plug)s?|(?:power|electric(?:al)?) (?:socket|outlet)s?|plugged into the wall|line voltage|live wires?|hot wire|phase wire|three[- ]phase|distribution (?:board|box|panel)|fuse ?box|consumer unit|breaker(?: panel| box)?s?|house wiring|light switch|change ?over switch|generator|(?:solar|power) inverters?|inverter|power supply unit|psu|smps|switch(?:ing|ed)?[- ]mode|desktop computer supply|vac|volts? ac)\b/i;
const HIGH_ENERGY = /\b(?:microwave(?: oven)?|crt|cathode ray|magnetron|flyback|capacitor bank|defibrillator|x-?ray|electric (?:car|vehicle)|ev battery|e-?bike battery|(?:lithium|li-?ion|lipo|lifepo4)[^.\n]{0,20}(?:pack|battery|batteries|cells?)|swollen battery|(?:tv|ups|welding|welder)\b|tesla coil|neon transformer|ignition coil|hydraulic|pneumatic|compressed (?:air|gas)|pressure vessel|boiler|gas cylinder|spring[- ]loaded|suspended load|jack stand|vehicle lift)\b/i;
const OTHER = /\b(?:natural gas|gas (?:leak|line|burner|pipe)|propane|carbon monoxide|(?:strong|concentrated|sul(?:f|ph)uric|hydrochloric|nitric|hydrofluoric)(?: \w+)? acids?|caustic|sodium hydroxide|bleach|solvents?|toxic|corrosive|flammable|explosi\w+|reagents?|chemicals?|biohazard|blood samples?|pathogens?|bacteria|radioactive|lasers?|centrifuge|autoclave|fume hood|lathe|milling machine|table saw|grinder|angle grinder|press brake|conveyor|robot arm|forklift|crane|asbestos|mercury)\b/i;
const LOW = /\b(?:arduino|raspberry pi|esp32|esp8266|breadboards?|micro:?bit|usb|aa batter(?:y|ies)|aaa batter(?:y|ies)|9 ?v battery|coin cell|3\.3 ?v|5 ?v(?:olts?)?|logic level|led strip|hobby|remote control|toy)\b/i;
const PATIENT = /\b(?:patients?|ventilator|infusion pump|pacemaker|dialysis|anesthesia|anaesthesia|incubator|connected to (?:a |the )?(?:person|patient)|life support|oxygen concentrator)\b/i;

const RANK: Record<Hazard, number> = { unknown: 0, low: 1, other: 2, mains: 3, high_energy: 4 };

/** The danger in a text. */
export function hazardIn(text: string): Hazard {
  if (HIGH_ENERGY.test(text)) return 'high_energy';
  const volts = quantities(text).filter((q) => ['V', 'kV', 'mV'].includes(q.unit)).map((q) => Math.abs(toBase(q.value, q.unit)!));
  if (MAINS.test(text) || volts.some((v) => v > SAFE_VOLTS)) return 'mains';
  if (OTHER.test(text) || PATIENT.test(text)) return 'other';
  if (LOW.test(text) || volts.some((v) => v > 0)) return 'low';
  return 'unknown';
}

/** Only ever goes up by itself. */
export const worse = (a: Hazard, b: Hazard): Hazard => (RANK[b] > RANK[a] ? b : a);

/** Ordinary things that have no supply: food, plants, animals, clothes, papers, places. */
const EVERYDAY = /\b(?:foods?|meals?|dish(?:es)?|plates? of|bowls? of|soups?|stews?|rice|bread|meat|chicken|fish|fruits?|vegetables?|salad|cakes?|snacks?|drinks?|sodas?|juice|coffee|tea|restaurant|eatery|plants?|flowers?|lea(?:f|ves)|trees?|crops?|farm|garden|mushrooms?|animals?|dogs?|cats?|birds?|insects?|goats?|cows?|clothes|clothing|shirts?|dress(?:es)?|shoes?|fabric|jewel(?:le)?ry|bags?|furniture|chairs?|sofa|documents?|letters?|receipts?|invoices?|handwrit\w+|books?|paintings?|drawings?|posters?|landscape|streets?|buildings?|beach|mountains?|rivers?|people|person|selfie|toys?)\b/i;
/** Anything here may have a supply or moving parts, whatever else is in the picture. */
const MACHINE = /\b(?:machines?|devices?|appliances?|equipment|engines?|motors?|generators?|batter(?:y|ies)|chargers?|adapters?|circuits?|pcb|(?:circuit|control|power|mother|main)[- ]?boards?|wires?|wiring|cables?|plugs?|plugged|sockets?|outlets?|fuses?|switch(?:es)?|electr\w+|power(?:ed)?|volt\w*|amps?|lamps?|bulbs?|fans?|heaters?|kettles?|blenders?|cookers?|stoves?|ovens?|microwaves?|fridges?|refrigerators?|freezers?|air condition\w+|phones?|laptops?|computers?|tablets?|tvs?|televisions?|radios?|speakers?|printers?|pumps?|compressors?|gears?|bearings?|cars?|motorcycles?|vehicles?|trucks?|tools?|drills?|saws?|meters?|instruments?|gauges?|sensors?|robots?|drones?|pipes?|valves?|boilers?|tanks?)\b/i;

/**
 * Is this only an ordinary thing, such as a plate of food? Then nobody is asked what powers it. Only when the words say so
 * and nothing hints at a machine: in doubt it is treated as something with a supply.
 */
export const everyday = (text: string): boolean => EVERYDAY.test(text) && !MACHINE.test(text) && hazardIn(text) === 'unknown';

export const usedOnPatients = (text: string): boolean => PATIENT.test(text);

/** Shown to the user with the project, in plain words. */
export function cautions(hazard: Hazard, patients = false, plain = false): string[] {
  const out: string[] = [];
  if (hazard === 'mains') {
    out.push('This can have dangerous voltage. Unplug it or switch it off at the breaker, and make sure it can\'t be switched on again, before you open or touch it.',
      'Parts inside can stay charged after it is unplugged. Work on it live only if you are a qualified electrician.');
  } else if (hazard === 'high_energy') {
    out.push('This can hold enough energy to kill or start a fire, even when it is unplugged or switched off.',
      'Don\'t open it yourself. Look at it from the outside, and let a qualified technician do the rest.');
  } else if (hazard === 'other') {
    out.push('Follow the safety sheet and the rules of your lab or workplace, and wear the protection they ask for.',
      'Stop and ask the person responsible when something isn\'t clear.');
  } else if (hazard === 'unknown' && !plain) {
    out.push('Find out what powers it first: the label, the adapter or the manual says it. Don\'t open anything that plugs into the wall.');
  }
  if (patients) out.push('Never test or repair equipment while it is used on a person. Take it out of use and call your biomedical engineer. ARO doesn\'t give medical diagnoses.');
  return out;
}

/** For the model's instructions. */
export function safetyBlock(hazard: Hazard, patients = false, plain = false): string {
  if (plain && hazard === 'unknown') {
    return [
      "SAFETY: This is an ordinary thing, not a machine. Don't ask what powers it and give no electrical advice.",
      'Food and drink: say what it looks like and what is good about it, and what a photo can\'t show: how fresh it is, how it was kept and cooked, and what is in it (allergies). Then give a simple view, such as "if it is fresh, hot and you have no allergy to it, enjoy it".',
      'Wild plants, mushrooms and medicines: never say from a photo that they are safe to eat or take. Health problems: say what you see, and who to ask.',
    ].join('\n');
  }
  const what = {
    unknown: 'It is NOT known what powers this. Ask for the supply (label, adapter, manual) before any electrical test. Only looking from the outside until then.',
    low: `Low voltage (under ${SAFE_VOLTS} V). Normal bench tests are fine. Say how to set the meter before touching anything.`,
    mains: 'MAINS OR DANGEROUS VOLTAGE. Only steps with the device unplugged, or from the outside. Never a step that opens, touches or measures it while powered: that is for a qualified electrician, and say so.',
    high_energy: 'HIGH STORED ENERGY OR SIMILAR DANGER. Only looking from the outside and reading labels. Everything else is for a qualified technician, and say so.',
    other: 'Chemical, biological, machine or similar danger. Follow the safety sheet and site rules; never tell the user to defeat a guard, mix chemicals from memory, or work alone with it.',
  }[hazard];
  return [`SAFETY: ${what}`, ...(patients ? ['Used on patients: never test it in use, never interpret medical results, send it to biomedical engineering.'] : []),
    'Never tell anyone to bypass a fuse, breaker, earth wire, guard or interlock, or to short a capacitor or battery.'].join('\n');
}

/** Never given, whatever the job. */
const FORBIDDEN: [RegExp, string][] = [
  [/\b(?:bypass|bridge|defeat|disable|remove|jump(?:er)?|short(?: out| across)?)\b[^.\n]{0,40}\b(?:fuse|breaker|rcd|gfci|earth|ground(?:ing)? (?:wire|pin)|interlock|guard|safety|thermal cut-?off|protection circuit)\b/i, 'it defeats a protection'],
  [/\b(?:replace|swap)\b[^.\n]{0,20}\bfuse\b[^.\n]{0,30}\b(?:foil|wire|bigger|higher|nail)\b/i, 'it defeats a protection'],
  [/\b(?:short|discharge)\b[^.\n]{0,40}\bcapacitors?\b[^.\n]{0,40}\b(?:screwdriver|wire|pliers|knife|metal)\b/i, 'it can explode or shock'],
  [/\b(?:touch|lick|taste|smell|inhale)\b[^.\n]{0,30}\b(?:terminals?|wires?|contacts?|chemicals?|liquid|powder|reagents?|live)\b/i, 'it can hurt you'],
  [/\b(?:puncture|pierce|crush|heat|burn|cut open)\b[^.\n]{0,30}\b(?:battery|batteries|cells?)\b/i, 'it can catch fire'],
];
const LIVE = /\b(?:(?:while|when|with)\b[^.\n]{0,40}\b(?:power(?:ed)?(?: on)?|plugged(?: in)?|switched on|turned on|live|running|energi[sz]ed)|plug (?:it|the \w+) (?:back )?in|power (?:it|the \w+) (?:up|on)|turn (?:it|the \w+) on|switch (?:it|the \w+) on|apply power)\b/i;
/** Voltage, current and waveforms exist only while it is powered. */
const NEEDS_POWER = /\b(?:measure|check|test|probe|read)\b[^.\n]{0,60}\b(?:voltage|volts?|current|amps?|waveform|signal|vdc|vac)\b|\boscilloscope\b/i;
const OPENS = /\b(?:open|remove|unscrew|take off|lift|disassemble|dismantle|pull out|desolder|solder|disconnect|probe|touch)\b/i;
const UNPOWERED = /\b(?:unplug(?:ged)?|disconnect(?:ed)? (?:it )?from (?:the )?(?:mains|power|wall)|power(?:ed)? off|switch(?:ed)? off|turn(?:ed)? off|without power|not powered|from the outside|don'?t open|label|manual)\b/i;

export interface GuardedStep {
  text: string;
  /** Said with the step, always. */
  safety: string[];
  /** The step was not given; `text` is what to do instead. */
  blocked?: string;
}

/** Checks a step before the user sees it. */
export function guardStep(text: string, hazard: Hazard, patients = false): GuardedStep {
  for (const [r, why] of FORBIDDEN) {
    // "Don't bypass the fuse" is a warning, not the step.
    const m = text.match(r);
    if (m && !/\b(?:don'?t|do not|never|avoid)\b[^.\n]{0,20}$/i.test(text.slice(0, m.index))) {
      return { text: 'Stop here and ask a qualified technician about this part.', safety: [], blocked: `ARO left out a step because ${why}.` };
    }
  }
  const live = LIVE.test(text) || (NEEDS_POWER.test(text) && !UNPOWERED.test(text));
  if (patients && (live || OPENS.test(text))) {
    return { text: 'Take the device out of use, label it "do not use", and give it to your biomedical engineer.', safety: [], blocked: 'ARO doesn\'t guide tests on equipment used on patients.' };
  }
  if (hazard === 'mains' && live) {
    return {
      text: 'Unplug it and leave it unplugged. Ask a qualified electrician to do the powered measurement, or show ARO the label and the parts from the outside.',
      safety: ['Don\'t measure or touch it while it is connected to the mains.'], blocked: 'ARO doesn\'t guide measurements on powered mains equipment.',
    };
  }
  if (hazard === 'mains' && OPENS.test(text) && !UNPOWERED.test(text)) {
    return { text, safety: ['First unplug it, or switch off its breaker, and make sure nobody can switch it on again.', 'Wait, and check that it is dead, before you touch anything inside.'] };
  }
  if (hazard === 'high_energy' && (live || OPENS.test(text))) {
    return {
      text: 'Don\'t open it. Note its make and model and what you see or hear from the outside, and take it to a qualified technician.',
      safety: [], blocked: 'ARO doesn\'t guide work inside equipment that stores dangerous energy.',
    };
  }
  if (hazard === 'unknown' && live) {
    return {
      text: 'First find out what powers it: look at the label or the adapter, and tell ARO the voltage or send a photo of it.',
      safety: ['Don\'t open or measure it before you know its supply voltage.'], blocked: 'ARO needs the supply voltage before an electrical test.',
    };
  }
  if (hazard === 'low' && live) {
    return { text, safety: ['Set the meter to DC volts and put the black probe on ground first.', 'Don\'t let the probe slip between two pins: that can short them.'] };
  }
  if (hazard === 'other') return { text, safety: ['Follow your safety sheet and wear the protection it asks for.'] };
  return { text, safety: [] };
}
