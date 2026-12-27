// A circuit board: what the design says and what the board tool found (docs/BOARDS.md, pcb_runner.py writes both).

/** The colours that common board factories make (pcb_runner.py, board_studio.py). */
export const BOARD_COLOURS = ['black', 'blue', 'green', 'white', 'purple', 'red'] as const;
export type BoardColour = typeof BOARD_COLOURS[number];
export interface BoardPart { ref: string; symbol: string; footprint: string; value: string; mpn?: string; near?: string; edge?: 'left' | 'right' | 'top' | 'bottom'; rotation?: number }
export interface BoardDesign {
  title: string; size?: [number, number] | null; holes?: boolean; /** Free pins of a chip (in/out, outputs) may stay open without a word. */ free_io?: boolean; parts: BoardPart[]; nets: Record<string, string[]>; unused?: { pin: string; why: string }[];
  volts?: Record<string, [number, number]>; limits?: { pin: string; min?: number; max?: number }[]; currents?: { net: string; from: string; to: Record<string, number> }[];
  ambient?: number; /** Of the solder mask, in the pictures. */ colour?: BoardColour; heat?: { ref: string; watts: number; inside?: number; max?: number }[]; fast?: string[]; loops?: { name: string; pins: string[] }[];
}
export interface BoardResult {
  passed: boolean; stage: string; problems: string[]; seconds?: number; tools?: Record<string, string>;
  footprints?: Record<string, string>;
  /** The factory files, read again by a reader of our own and held against the design. */
  read_back?: { problems: string[]; nets?: number; pads?: number; holes?: number; mm?: number[] };
  design?: { left_open?: Record<string, string[]>; parts: number; nets: number; volts_stated: number; limits_stated: number };
  erc?: { errors: string[]; warnings: string[] }; netlist?: { designed: number; same: number; different: string[] };
  drc?: { errors: string[]; open: string[]; parity: number; warnings: Record<string, number> };
  board?: { size: [number, number]; layers: number; vias: number; track_mm: number; narrowest: number };
  current?: { net: string; from?: string; amps?: number; drop_mv?: number; loss_mw?: number; error?: string; worst?: { what?: string; width?: number; amps?: number; percent: number } }[];
  heat?: { error?: string; watts: number; ambient: number; hottest: number; mean: number; parts: { ref: string; watts: number; pads: number; chip?: number; max?: number }[] };
  layout?: { near: { ref: string; pin: string; mm: number }[]; fast: { net: string; mm: number; vias: number; over_ground: number }[]; loops: { name: string; mm2: number }[]; notes: string[] };
  pictures?: string[]; factory?: string[];
}
