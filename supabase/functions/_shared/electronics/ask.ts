// Electronics and chips in a message (docs/ELECTRONICS_AND_CHIPS.md): is this message about them, and is it a design ARO
// can make and test with real tools? Decided for each message by itself, so the next question about cooking is just a
// question about cooking.

export type DesignKind = 'logic' | 'circuit';

/** Words of chip design, whatever is around them. */
const CHIP = /\b(?:(?:system)?verilog|vhdl|hdl|rtl|fpgas?|asics?|test ?bench(?:es)?|netlists?|flip[- ]?flops?|finite state machine|logic gates?|(?:logic |physical )?synthesis (?:of|for) (?:the |a )?(?:chip|design|rtl|module)|gdsii?|tape-?out|yosys|verilator|icarus verilog|openroad|klayout|risc-?v (?:core|cpu|processor)|place[- ]and[- ]route|static timing|(?:semiconductor|chip|processor|vlsi|npu|cpu|gpu) (?:design|architecture)|(?:ai|neural(?: network)?|tensor|matrix|(?:machine|deep) learning|inference|edge ai|hardware) (?:accelerators?|chips?|processors?|processing units?)|npus?|tpus?|systolic arrays?|(?:mac|multiply-accumulate) (?:units?|arrays?|engines?)|microchips?|integrated circuits?|(?:my|our|your) own (?:ai )?(?:chip|processor|cpu|gpu|microprocessor)|(?:design|build|make|creat|develop)(?:e|ing)? (?:me |us )?(?:an? |the |my |our )?(?:[\w-]+ ){0,3}(?:chip|processor|cpu|gpu|microprocessor|microcontroller)|cmos (?:inverter|gate|process|circuit))\b/i;
/** Words of circuits. */
const CIRCUIT = /\b(?:(?:ng|lt|p|h)?spice|kicad|pcbs?|schematics?|bread ?boards?|op-?amps?|operational amplifiers?|mosfets?|bjts?|transistors?|resistors?|capacitors?|inductors?|zener|schottky|rectifiers?|voltage (?:regulators?|dividers?)|(?:buck|boost|flyback|sepic|dc-?dc|switching) (?:converters?|regulators?)|ldo|h-?bridge|555 timer|(?:low|high|band)[- ]?pass (?:filter)?|rc filter|(?:sine|square|relaxation|wien|astable|crystal|colpitts) ?\w* oscillators?|multivibrator|decoupling|(?:led|motor|gate|relay) drivers?|power suppl(?:y|ies)|snubber|bode plot|usb-?c (?:power|pd)|electronic circuits?|circuit (?:design|diagram|board|simulation)|the circuit|a circuit)\b/i;
/** The same words in another sense. */
const NOT_ELECTRONICS = /\b(?:racing|race|grand prix|f1|circuit training|workout|potato|poker|tortilla|chocolate) (?:circuit|chips?)\b|\bcircuit (?:training|workout|breaker lockdown|court|judge)\b|\b(?:spice|spices) (?:mix|rack|girls?)\b/i;

/** Chips to eat or to play with, and processors that are kitchen machines or services. */
const NOT_CHIPS = /\b(?:potato|plantain|banana|cassava|yam|corn|tortilla|chocolate|choc|kale|fish and|fried|baked|crispy|poker|casino|wood|paint|bone|memory card) chips?\b|\bchips? (?:shop|packet|bag|dip|cookies?|butty|stand|recipe)\b|\b(?:food|word|payments?|card|text|order|transaction|meat|crop|loan|data) processors?\b|\btpu (?:filament|case|sole|cover|phone)\b/gi;

/** Is the message about electronics or chips? */
export function aboutElectronics(text: string): DesignKind | null {
  const t = text.slice(0, 6000).replace(NOT_CHIPS, ' ');
  if (CHIP.test(t)) return 'logic';
  // "spice" alone is food; the simulator has a name, or stands next to a circuit word.
  if (CIRCUIT.test(t) && !NOT_ELECTRONICS.test(t) && !(/\bspice\b/i.test(t) && !CIRCUIT.test(t.replace(/\bspice\b/gi, ' ')))) return 'circuit';
  return null;
}

const DO = /\b(?:design|make|create|build|simulate|write|develop|generate|draw|model|test|verify|check|synthesi[sz]e|i need|i want|give me)\b/i;
const ASKING = /^\s*(?:how|why|what|when|where|which|who|is|are|does|do|should|explain|tell me|compare)\b/i;
/** Something ARO can write as Verilog and simulate. */
const LOGIC_THING = /\b(?:counters?|timers?|pwm|uart|spi|i2c|fifos?|alus?|adders?|multipliers?|dividers?|encoders?|decoders?|multiplexers?|mux|shift registers?|registers?|state machines?|fsm|debounc\w+|clock dividers?|traffic lights?|arbiters?|memory controller|crc|lfsr|filters?|cpu|processors?|microprocessor|microcontroller|core|npus?|tpus?|accelerators?|systolic arrays?|processing units?|mac units?|modules?|controllers?|vending machine|elevator|seven[- ]segment|testbench|test bench|logic|circuit|design|chip)\b/i;
/** Something ARO can write for ngspice and simulate. */
const CIRCUIT_THING = /\b(?:filters?|amplifiers?|pre-?amps?|regulators?|converters?|rectifiers?|oscillators?|dividers?|power suppl(?:y|ies)|h-?bridge|drivers?|multivibrators?|timers?|comparators?|buffers?|integrators?|differentiators?|current (?:sources?|mirrors?|limiters?|sense)|protection|chargers?|inverters?|circuits?|schematics?|netlists?|mixers?|detectors?|sensors? (?:interface|circuit)|attenuators?|snubbers?|soft[- ]?start|level shifters?|pcbs?|boards?)\b/i;
/** Work on something real in front of the user, or on a repository: other parts of ARO do that. */
const ELSEWHERE = /\b(?:my|the|this) (?:repo(?:sitory)?|codebase|pull request)\b|\b(?:repair|fix|broken|dead|burnt|not working|stopped working|isn'?t working|won'?t (?:turn|power|start|charge))\b/i;
/** What is to be made is something else about electronics: an app, a picture, a text. */
const OTHER_PRODUCT = /\b(?:apps?|applications?|web ?sites?|web ?pages?|games?|videos?|animations?|songs?|logos?|posters?|flyers?|pictures?|images?|slides?|decks?|presentations?|spreadsheets?|excel|workbooks?|essays?|articles?|blogs?|posts?|quiz(?:zes)?|questions?|lessons?|courses?|curriculum|notes?|summar(?:y|ies)|reports?|letters?|emails?|cvs?|resumes?|lists?|python|arduino (?:code|sketch)|firmware|business plans?)\b/i;
/** Only the parts of the work that no tool here can do. */
const VHDL_ONLY = /\bvhdl\b/i;

/** The longest brief a design is made from: a complete engineering specification of some twenty pages. */
export const MAX_BRIEF = 40_000;
/** From here on a message is a specification, not a sentence. */
export const SPECIFICATION = 2_500;
const CHIPS = new RegExp(CHIP, 'gi'), CIRCUITS = new RegExp(CIRCUIT, 'gi');

/**
 * A whole specification pasted in. What it asks for stands at its beginning; the thousands of words after it mention fixes,
 * reports and animations that decide nothing. It has to speak the language of the field throughout, so a long article or a plan
 * for an app that mentions chips stays with the chat.
 */
function specified(t: string): DesignKind | null {
  const head = t.slice(0, 900);
  const kind = designRequest(head);
  if (!kind) return null;
  const words = new Set((t.match(kind === 'logic' ? CHIPS : CIRCUITS) ?? []).map((w) => w.toLowerCase()));
  return words.size >= 4 ? kind : null;
}

/** A design to make and test: which kind, or null when the chat should answer. */
export function designRequest(text: string): DesignKind | null {
  const t = text.trim();
  if (t.length > SPECIFICATION) return t.length > MAX_BRIEF ? null : specified(t);
  if (t.length < 12 || ASKING.test(t) || ELSEWHERE.test(t) || !DO.test(t)) return null;
  // The first thing asked for decides: "make an app that designs filters" is an app.
  const verb = t.match(DO)!;
  const first = t.slice(verb.index! + verb[0].length).split(/[.!?\n]/)[0].slice(0, 60);
  const other = first.search(OTHER_PRODUCT), own = Math.min(...[CHIP, CIRCUIT, LOGIC_THING, CIRCUIT_THING].map((x) => first.search(x)).filter((i) => i >= 0), Infinity);
  if (other >= 0 && other < own) return null;
  const about = aboutElectronics(t);
  if (about === 'logic') return !VHDL_ONLY.test(t) && LOGIC_THING.test(t) ? 'logic' : null;
  return about === 'circuit' && CIRCUIT_THING.test(t) ? 'circuit' : null;
}

/** A board to be made: the thing itself has to be named, not only a circuit that will sit on one some day. */
const BOARD = /\b(?:pcbs?|(?:printed )?circuit boards?|gerbers?|(?:breakout|sensor|driver|development|dev|controller|control|power|carrier|expansion|charger|adapter|amplifier|relay|arduino|esp32[\w-]*|stm32\w*|rp2040|raspberry pi) (?:boards?|shields?|hats?)|board layouts?|kicad (?:project|board|files?))\b/i;

/** "Design a PCB for…": a board from parts to factory files. */
export function boardRequest(text: string): boolean {
  const t = text.trim(), head = t.length > SPECIFICATION ? t.slice(0, 900) : t;
  if (t.length < 12 || t.length > MAX_BRIEF || ASKING.test(t) || ELSEWHERE.test(t) || !DO.test(head) || !BOARD.test(head)) return false;
  const verb = head.match(DO)!, first = head.slice(verb.index! + verb[0].length).split(/[.!?\n]/)[0].slice(0, 120);
  const other = first.search(OTHER_PRODUCT), own = first.search(BOARD);
  return own >= 0 ? other < 0 || own < other : other < 0;
}

/** The drawing a chip factory needs, by any of its names. */
const SILICON = /\b(?:gds(?:ii|2)?|oasis (?:file|layout)|tape-?outs?|(?:chip|mask|silicon|ic|asic|vlsi) layouts?|layout of (?:the|my|this) (?:chip|design|silicon)|physical (?:design|layout)|rtl[- ]to[- ]gds(?:ii)?|(?:drawn|real) silicon|sky130|openlane|librelane|openroad)\b/i;
const A_CHIP = /\b(?:chips?|microchips?|asics?|silicon)\b/i;

/** Does a chip design also ask for the chip itself, not only for code that runs on an FPGA? */
export const wantsSilicon = (text: string): boolean => SILICON.test(text) || (A_CHIP.test(text.slice(0, 900).replace(NOT_CHIPS, ' ')) && !/\bfpgas?\b/i.test(text));

/** "Now draw the layout", "turn it into silicon", after a finished design. */
export function siliconOf(text: string): boolean {
  const t = text.trim();
  if (t.length < 6 || t.length > 300 || ASKING.test(t) || ELSEWHERE.test(t)) return false;
  if (/\b(?:pcbs?|(?:circuit )?boards?|pages?|web ?sites?|apps?|screens?|slides?|documents?|reports?)\b/i.test(t)) return false; // their layout, not the chip's
  return SILICON.test(t) || /\b(?:draw|make|turn|create|give me|show me|generate|do)\b[^.?!\n]{0,40}\b(?:its|the|this|it|in|into|as|to)\b[^.?!\n]{0,20}\b(?:silicon|layout)\b/i.test(t);
}

const SHOWN = /\b(?:circuits?|schematics?|breadboards?|(?:circuit |pcb )?boards?|pcbs?|(?:block|state|timing|wiring|circuit) diagrams?|diagrams?|waveforms?|amplifiers?|filters?|regulators?|power suppl(?:y|ies)|converters?|oscillators?|chips?|state machines?|fsm)\b/i;
const FROM_IT = /\b(?:design|simulate|test|verify|build|rebuild|recreate|redesign|improve|optimi[sz]e|make|turn|convert|develop)\b/i;
/** Work on the picture itself, which is ARO Image's. */
const ON_THE_PICTURE = /\b(?:back ?grounds?|colou?rs?|redraw|photo|sharp(?:er|en)?|blur\w*|crop|logo|poster|frame|neater|clean(?:er| ?up)?|remove|erase|bright\w*|look like|add (?:a |the )?(?:text|labels?|title)|3 ?d|video|animat\w+|cartoon|realistic)\b/i;

/** The same for a message that comes with a picture: "simulate this circuit" says enough then. */
export function designFromPicture(text: string): DesignKind | null {
  const t = text.trim();
  if (t.length > 8000 || ASKING.test(t) || ELSEWHERE.test(t) || ON_THE_PICTURE.test(t) || NOT_ELECTRONICS.test(t) || aboutOther(t)) return null;
  const known = designRequest(t);
  if (known) return known;
  if (!FROM_IT.test(t) || !SHOWN.test(t.replace(NOT_CHIPS, ' ')) || VHDL_ONLY.test(t)) return null;
  // "Test this diagram" may be any diagram: something of electronics has to be named.
  if (!/\b(?:circuits?|schematics?|breadboards?|pcbs?|amplifiers?|regulators?|oscillators?|converters?|power suppl(?:y|ies)|state machines?|fsm|waveforms?|timing diagrams?|chips?)\b/i.test(t) && !aboutElectronics(t)) return null;
  return aboutElectronics(t) === 'logic' || /\b(?:chips?|state machines?|fsm|timing diagrams?)\b/i.test(t) ? 'logic' : 'circuit';
}
const aboutOther = (t: string) => {
  const verb = t.match(FROM_IT);
  return !!verb && OTHER_PRODUCT.test(t.slice(verb.index! + verb[0].length).split(/[.!?\n]/)[0].slice(0, 25));
};

/** For the chat model, when the message is about electronics: how to answer, and what ARO's tools can really do. */
export function electronicsBlock(kind: DesignKind, canDesign: boolean, canBoard = false, canChip = false): string {
  return [
    'This message is about ' + (kind === 'logic' ? 'digital or chip design' : 'electronics') + '. Answer as an experienced engineer: give values with units, the formula they come from, and say what you assumed.',
    'Nothing was simulated, measured or synthesised for this answer, so never say or suggest that it was. Call your own numbers calculated or typical. Check part ratings (voltage, current, power) and say which figure to look up in the data sheet; never invent a part number or a data sheet value. ARO has a library of 20,900 real parts with their pins and data sheets: when a part named in this message is in it, what it says is given to you separately. Without that, tell them they can name the exact part and ARO will look it up.',
    canDesign
      ? 'ARO can also design and test in the background, with real tools: SystemVerilog designs (simulation, gates, formal proof of rules, and the clock rate on a Lattice ECP5 FPGA) and circuits (ngspice, with tolerances, temperatures and the load on the parts). When a tested design would help, say in one sentence that they can ask for it, for example "design and simulate a 1 kHz low-pass filter".'
      : 'ARO can\'t run a circuit or chip simulator here. When a simulation is needed, say so and name a free tool they can use (LTspice, ngspice, KiCad, Verilator).',
    ...(canBoard ? ['ARO can also make a circuit board in the background: two layers, up to 60 V, from parts and connections to a KiCad project and Gerber files, checked by KiCad\'s rules, for the current in its copper and for its heat. They can ask for it with "design a circuit board for …". No board has been built or measured, and it is not for mains voltage.'] : []),
    ...(canChip ? ['ARO can also draw a finished digital design as silicon in the background: a GDSII layout in the open SKY130 process (130 nm), for one block with one clock and up to 25,000 cells, checked with the open chip tools. It is offered with the finished design; nothing is manufactured.'] : []),
    'ARO can\'t make ' + (canChip ? `${canBoard ? 'boards of four or more layers' : 'board layouts, Gerber files'}, analogue chip layouts, layouts for newer processes or whole processors` : canBoard ? 'boards of four or more layers, GDSII files' : 'board layouts, Gerber or GDSII files') + (canChip ? ', or run VHDL' : ', run VHDL, or check the timing of a chip of their own (ASIC)') + `. Say so plainly when it is asked for, then help with the part you can do.`,
  ].join('\n');
}
