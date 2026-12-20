// A small spreadsheet formula engine. ARO uses it to work out every formula in a workbook it writes, so that:
//   - the file opens with the right numbers even in viewers that do not recalculate (phone previews, mail);
//   - a formula that refers to a missing cell, divides by zero, loops or calls an unknown function is found and
//     fixed before the file is saved, instead of showing an error to the user.
// Spreadsheet apps recalculate on open anyway (the workbook asks for it), so a function this engine lacks never
// gives a wrong number: it is reported as unknown and the writer is asked to use a supported one.
//
// Supported: numbers, text in double quotes, TRUE/FALSE, cell references (A1, $A$1, Sheet!A1, 'My sheet'!A1),
// ranges (A1:B9), + - * / ^ & = <> < > <= >=, unary minus, % after a number, and the functions in FUNCTIONS.

export type CellValue = number | string | boolean | null | FormulaError;
export interface FormulaError {
  error: '#DIV/0!' | '#REF!' | '#NAME?' | '#VALUE!' | '#NUM!' | '#N/A' | '#CIRCULAR!';
}

export const isError = (v: unknown): v is FormulaError => typeof v === 'object' && v !== null && 'error' in v;
const err = (error: FormulaError['error']): FormulaError => ({ error });

// ------------------------------------------------------------------ addresses

/** 'A' → 1, 'Z' → 26, 'AA' → 27. */
export function colNumber(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

/** 1 → 'A', 27 → 'AA'. */
export function colLetters(n: number): string {
  let s = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export const MAX_ROWS = 1_048_576;
export const MAX_COLS = 16_384;

export function parseAddress(ref: string): { col: number; row: number } | null {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/.exec(ref);
  if (!m) return null;
  const col = colNumber(m[1]!);
  const row = Number(m[2]);
  if (col < 1 || col > MAX_COLS || row < 1 || row > MAX_ROWS) return null;
  return { col, row };
}

// ------------------------------------------------------------------ tokens

type Tok =
  | { t: 'num'; v: number }
  | { t: 'str'; v: string }
  | { t: 'bool'; v: boolean }
  | { t: 'ref'; sheet?: string; a: string; b?: string }
  | { t: 'fn'; name: string }
  | { t: 'op'; v: string }
  | { t: '('; } | { t: ')' } | { t: ',' };

class FormulaSyntax extends Error {}

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  const s = src;
  const refPart = /^\$?[A-Za-z]{1,3}\$?\d{1,7}/;
  while (i < s.length) {
    const c = s[i]!;
    if (c === ' ' || c === '\t' || c === '\n') { i++; continue; }
    if (c === '"') {
      let v = '';
      i++;
      for (;;) {
        if (i >= s.length) throw new FormulaSyntax('Text is missing its closing quote.');
        if (s[i] === '"') {
          if (s[i + 1] === '"') { v += '"'; i += 2; continue; }
          i++;
          break;
        }
        v += s[i++];
      }
      out.push({ t: 'str', v });
      continue;
    }
    if (/[0-9.]/.test(c)) {
      const m = /^(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?/.exec(s.slice(i));
      if (!m) throw new FormulaSyntax(`Unexpected "${c}".`);
      out.push({ t: 'num', v: Number(m[0]) });
      i += m[0].length;
      continue;
    }
    // A sheet-qualified reference: 'My sheet'!A1 or Sheet2!A1:B3
    let sheet: string | undefined;
    let rest = s.slice(i);
    const quoted = /^'((?:[^']|'')+)'!/.exec(rest);
    const plain = /^([A-Za-z_][A-Za-z0-9_.]*)!/.exec(rest);
    if (quoted) {
      sheet = quoted[1]!.replace(/''/g, "'");
      i += quoted[0].length;
      rest = s.slice(i);
    } else if (plain) {
      sheet = plain[1]!;
      i += plain[0].length;
      rest = s.slice(i);
    }
    const a = refPart.exec(rest);
    if (a && !/^[A-Za-z0-9_(]/.test(rest.slice(a[0].length))) {
      i += a[0].length;
      const tail = s.slice(i);
      const b = tail.startsWith(':') ? refPart.exec(tail.slice(1)) : null;
      if (b) {
        i += 1 + b[0].length;
        out.push({ t: 'ref', sheet, a: a[0], b: b[0] });
      } else {
        out.push({ t: 'ref', sheet, a: a[0] });
      }
      continue;
    }
    if (sheet !== undefined) throw new FormulaSyntax(`"${sheet}!" must be followed by a cell.`);
    const word = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(rest);
    if (word) {
      const w = word[0];
      i += w.length;
      if (s[i] === '(') {
        out.push({ t: 'fn', name: w.toUpperCase() });
        continue;
      }
      const up = w.toUpperCase();
      if (up === 'TRUE' || up === 'FALSE') { out.push({ t: 'bool', v: up === 'TRUE' }); continue; }
      throw new FormulaSyntax(`"${w}" is not a cell, a function or a value.`);
    }
    const two = s.slice(i, i + 2);
    if (two === '<>' || two === '<=' || two === '>=') { out.push({ t: 'op', v: two }); i += 2; continue; }
    if ('+-*/^&=<>%'.includes(c)) { out.push({ t: 'op', v: c }); i++; continue; }
    if (c === '(') { out.push({ t: '(' }); i++; continue; }
    if (c === ')') { out.push({ t: ')' }); i++; continue; }
    if (c === ',' || c === ';') { out.push({ t: ',' }); i++; continue; }
    throw new FormulaSyntax(`Unexpected "${c}".`);
  }
  return out;
}

// ------------------------------------------------------------------ syntax tree

type Node =
  | { k: 'lit'; v: CellValue }
  | { k: 'ref'; sheet?: string; a: string; b?: string }
  | { k: 'call'; name: string; args: Node[] }
  | { k: 'un'; op: string; x: Node }
  | { k: 'bin'; op: string; l: Node; r: Node };

const PREC: Record<string, number> = { '=': 1, '<>': 1, '<': 1, '>': 1, '<=': 1, '>=': 1, '&': 2, '+': 3, '-': 3, '*': 4, '/': 4, '^': 5 };

function parse(tokens: Tok[]): Node {
  let p = 0;
  const peek = () => tokens[p];
  const expr = (min: number): Node => {
    let left = unary();
    for (;;) {
      const t = peek();
      if (!t || t.t !== 'op' || !(t.v in PREC) || PREC[t.v]! < min) return left;
      p++;
      const prec = PREC[t.v]!;
      // ^ is right-associative; the rest are left-associative.
      const right = expr(t.v === '^' ? prec : prec + 1);
      left = { k: 'bin', op: t.v, l: left, r: right };
    }
  };
  const unary = (): Node => {
    const t = peek();
    if (t && t.t === 'op' && (t.v === '-' || t.v === '+')) {
      p++;
      return { k: 'un', op: t.v, x: unary() };
    }
    return postfix();
  };
  const postfix = (): Node => {
    let x = primary();
    while (peek()?.t === 'op' && (peek() as { v: string }).v === '%') {
      p++;
      x = { k: 'un', op: '%', x };
    }
    return x;
  };
  const primary = (): Node => {
    const t = tokens[p++];
    if (!t) throw new FormulaSyntax('The formula ends too early.');
    switch (t.t) {
      case 'num': return { k: 'lit', v: t.v };
      case 'str': return { k: 'lit', v: t.v };
      case 'bool': return { k: 'lit', v: t.v };
      case 'ref': return { k: 'ref', sheet: t.sheet, a: t.a, b: t.b };
      case '(': {
        const x = expr(1);
        if (tokens[p++]?.t !== ')') throw new FormulaSyntax('A bracket is not closed.');
        return x;
      }
      case 'fn': {
        if (tokens[p++]?.t !== '(') throw new FormulaSyntax(`${t.name} needs brackets.`);
        const args: Node[] = [];
        if (peek()?.t === ')') { p++; return { k: 'call', name: t.name, args }; }
        for (;;) {
          args.push(expr(1));
          const n = tokens[p++];
          if (n?.t === ')') break;
          if (n?.t !== ',') throw new FormulaSyntax(`Expected "," or ")" in ${t.name}.`);
        }
        return { k: 'call', name: t.name, args };
      }
      default:
        throw new FormulaSyntax('Unexpected symbol.');
    }
  };
  const tree = expr(1);
  if (p !== tokens.length) throw new FormulaSyntax('Unexpected text after the formula.');
  return tree;
}

// ------------------------------------------------------------------ evaluation

/** What a formula can read: a cell's value (evaluating it if it is itself a formula). */
export interface Grid {
  /** The value of a cell, or #REF! when the sheet does not exist. */
  get(sheet: string, col: number, row: number): CellValue;
  hasSheet(sheet: string): boolean;
}

type Val = CellValue | CellValue[]; // a range is a flat list

const toNumber = (v: CellValue): number | FormulaError => {
  if (isError(v)) return v;
  if (v === null || v === '') return 0;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  const n = Number(v.trim());
  return v.trim() !== '' && Number.isFinite(n) ? n : err('#VALUE!');
};
const toText = (v: CellValue): string | FormulaError => {
  if (isError(v)) return v;
  if (v === null) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return formatNumber(v);
  return v;
};
const toBool = (v: CellValue): boolean | FormulaError => {
  if (isError(v)) return v;
  if (typeof v === 'boolean') return v;
  if (v === null || v === '') return false;
  if (typeof v === 'number') return v !== 0;
  const up = v.toUpperCase();
  if (up === 'TRUE') return true;
  if (up === 'FALSE') return false;
  return err('#VALUE!');
};

/** Numbers as a spreadsheet shows them in text (no float noise like 0.30000000000000004). */
export function formatNumber(n: number): string {
  if (Number.isInteger(n)) return String(n);
  return String(Number(n.toPrecision(15)));
}

const single = (v: Val): CellValue => (Array.isArray(v) ? (v.length === 1 ? v[0]! : err('#VALUE!')) : v);
const flat = (vals: Val[]): CellValue[] => vals.flatMap((v) => (Array.isArray(v) ? v : [v]));

/** Numbers among the arguments, the way SUM and AVERAGE read them: text and blanks in ranges are skipped. */
function numbersOf(args: Val[]): number[] | FormulaError {
  const out: number[] = [];
  for (const a of args) {
    if (Array.isArray(a)) {
      for (const v of a) {
        if (isError(v)) return v;
        if (typeof v === 'number') out.push(v);
      }
    } else {
      const n = toNumber(a);
      if (isError(n)) return n;
      out.push(n);
    }
  }
  return out;
}

/** COUNTIF/SUMIF criteria: ">5", "<=10", "<>x", "=x", "x" or a number. */
function matcher(criteria: CellValue): (v: CellValue) => boolean {
  if (typeof criteria === 'number') return (v) => typeof v === 'number' && v === criteria;
  const text = toText(criteria);
  if (isError(text)) return () => false;
  const m = /^(<=|>=|<>|<|>|=)?(.*)$/s.exec(text)!;
  const op = m[1] ?? '=';
  const rhs = m[2]!;
  const num = rhs.trim() !== '' && Number.isFinite(Number(rhs)) ? Number(rhs) : null;
  return (v) => {
    if (isError(v)) return false;
    if (num !== null && typeof v === 'number') {
      switch (op) {
        case '=': return v === num;
        case '<>': return v !== num;
        case '<': return v < num;
        case '>': return v > num;
        case '<=': return v <= num;
        case '>=': return v >= num;
      }
    }
    const s = (toText(v) as string).toLowerCase();
    const r = rhs.toLowerCase();
    if (op === '=') return s === r;
    if (op === '<>') return s !== r;
    return false;
  };
}

const roundTo = (n: number, digits: number, mode: 'round' | 'up' | 'down') => {
  const f = Math.pow(10, digits);
  const x = Math.abs(n) * f;
  const r = mode === 'round' ? Math.round(Number(x.toPrecision(15))) : mode === 'up' ? Math.ceil(Number(x.toPrecision(15))) : Math.floor(Number(x.toPrecision(15)));
  return (Math.sign(n) * r) / f;
};

type Fn = (args: Val[], raw: Node[]) => CellValue;

const numFn = (f: (xs: number[]) => CellValue): Fn => (args) => {
  const xs = numbersOf(args);
  return isError(xs) ? xs : f(xs);
};
const arity = (min: number, max: number, f: Fn): Fn => (args, raw) =>
  args.length < min || args.length > max ? err('#VALUE!') : f(args, raw);

export const FUNCTIONS: Record<string, Fn> = {
  SUM: numFn((xs) => xs.reduce((a, b) => a + b, 0)),
  AVERAGE: numFn((xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : err('#DIV/0!'))),
  MIN: numFn((xs) => (xs.length ? Math.min(...xs) : 0)),
  MAX: numFn((xs) => (xs.length ? Math.max(...xs) : 0)),
  MEDIAN: numFn((xs) => {
    if (!xs.length) return err('#NUM!');
    const s = [...xs].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
  }),
  PRODUCT: numFn((xs) => (xs.length ? xs.reduce((a, b) => a * b, 1) : 0)),
  COUNT: (args) => flat(args).filter((v) => typeof v === 'number').length,
  COUNTA: (args) => flat(args).filter((v) => v !== null && v !== '').length,
  COUNTBLANK: (args) => flat(args).filter((v) => v === null || v === '').length,
  ROUND: arity(1, 2, (args) => {
    const n = toNumber(single(args[0]!));
    const d = args[1] === undefined ? 0 : toNumber(single(args[1]));
    if (isError(n)) return n;
    if (isError(d)) return d;
    return roundTo(n, Math.trunc(d), 'round');
  }),
  ROUNDUP: arity(1, 2, (args) => {
    const n = toNumber(single(args[0]!));
    const d = args[1] === undefined ? 0 : toNumber(single(args[1]));
    if (isError(n)) return n;
    if (isError(d)) return d;
    return roundTo(n, Math.trunc(d), 'up');
  }),
  ROUNDDOWN: arity(1, 2, (args) => {
    const n = toNumber(single(args[0]!));
    const d = args[1] === undefined ? 0 : toNumber(single(args[1]));
    if (isError(n)) return n;
    if (isError(d)) return d;
    return roundTo(n, Math.trunc(d), 'down');
  }),
  ABS: arity(1, 1, (args) => {
    const n = toNumber(single(args[0]!));
    return isError(n) ? n : Math.abs(n);
  }),
  SQRT: arity(1, 1, (args) => {
    const n = toNumber(single(args[0]!));
    return isError(n) ? n : n < 0 ? err('#NUM!') : Math.sqrt(n);
  }),
  POWER: arity(2, 2, (args) => {
    const a = toNumber(single(args[0]!));
    const b = toNumber(single(args[1]!));
    if (isError(a)) return a;
    if (isError(b)) return b;
    const r = Math.pow(a, b);
    return Number.isFinite(r) ? r : err('#NUM!');
  }),
  MOD: arity(2, 2, (args) => {
    const a = toNumber(single(args[0]!));
    const b = toNumber(single(args[1]!));
    if (isError(a)) return a;
    if (isError(b)) return b;
    if (b === 0) return err('#DIV/0!');
    return a - b * Math.floor(a / b);
  }),
  INT: arity(1, 1, (args) => {
    const n = toNumber(single(args[0]!));
    return isError(n) ? n : Math.floor(n);
  }),
  IF: arity(2, 3, (args) => {
    const c = toBool(single(args[0]!));
    if (isError(c)) return c;
    return c ? single(args[1]!) : args[2] === undefined ? false : single(args[2]);
  }),
  IFERROR: arity(2, 2, (args) => {
    const v = single(args[0]!);
    return isError(v) ? single(args[1]!) : v;
  }),
  AND: (args) => {
    if (!args.length) return err('#VALUE!');
    for (const v of flat(args)) {
      const b = toBool(v);
      if (isError(b)) return b;
      if (!b) return false;
    }
    return true;
  },
  OR: (args) => {
    if (!args.length) return err('#VALUE!');
    let any = false;
    for (const v of flat(args)) {
      const b = toBool(v);
      if (isError(b)) return b;
      any ||= b;
    }
    return any;
  },
  NOT: arity(1, 1, (args) => {
    const b = toBool(single(args[0]!));
    return isError(b) ? b : !b;
  }),
  CONCATENATE: (args) => {
    let s = '';
    for (const v of flat(args)) {
      const t = toText(v);
      if (isError(t)) return t;
      s += t;
    }
    return s;
  },
  LEN: arity(1, 1, (args) => {
    const t = toText(single(args[0]!));
    return isError(t) ? t : t.length;
  }),
  UPPER: arity(1, 1, (args) => {
    const t = toText(single(args[0]!));
    return isError(t) ? t : t.toUpperCase();
  }),
  LOWER: arity(1, 1, (args) => {
    const t = toText(single(args[0]!));
    return isError(t) ? t : t.toLowerCase();
  }),
  TRIM: arity(1, 1, (args) => {
    const t = toText(single(args[0]!));
    return isError(t) ? t : t.trim().replace(/ +/g, ' ');
  }),
  COUNTIF: arity(2, 2, (args) => {
    if (!Array.isArray(args[0])) return err('#VALUE!');
    const match = matcher(single(args[1]!));
    return args[0].filter(match).length;
  }),
  SUMIF: arity(2, 3, (args) => {
    const range = args[0];
    const sumRange = args[2] ?? args[0];
    if (!Array.isArray(range) || !Array.isArray(sumRange) || range.length !== sumRange.length) return err('#VALUE!');
    const match = matcher(single(args[1]!));
    let total = 0;
    range.forEach((v, i) => {
      const s = sumRange[i];
      if (match(v) && typeof s === 'number') total += s;
    });
    return total;
  }),
  AVERAGEIF: arity(2, 3, (args) => {
    const range = args[0];
    const avgRange = args[2] ?? args[0];
    if (!Array.isArray(range) || !Array.isArray(avgRange) || range.length !== avgRange.length) return err('#VALUE!');
    const match = matcher(single(args[1]!));
    const xs: number[] = [];
    range.forEach((v, i) => {
      const s = avgRange[i];
      if (match(v) && typeof s === 'number') xs.push(s);
    });
    return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : err('#DIV/0!');
  }),
};
FUNCTIONS.CONCAT = FUNCTIONS.CONCATENATE!;

export const SUPPORTED_FUNCTIONS = Object.keys(FUNCTIONS).sort();

/** Cells in a range, row by row; #REF! for a sheet that does not exist. */
function readRange(grid: Grid, sheet: string, a: string, b: string | undefined): Val {
  if (!grid.hasSheet(sheet)) return err('#REF!');
  const p = parseAddress(a);
  const q = b ? parseAddress(b) : p;
  if (!p || !q) return err('#REF!');
  if (!b) return grid.get(sheet, p.col, p.row);
  const out: CellValue[] = [];
  const [c1, c2] = [Math.min(p.col, q.col), Math.max(p.col, q.col)];
  const [r1, r2] = [Math.min(p.row, q.row), Math.max(p.row, q.row)];
  if ((c2 - c1 + 1) * (r2 - r1 + 1) > 100_000) return err('#VALUE!');
  for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) out.push(grid.get(sheet, c, r));
  return out;
}

function evaluate(node: Node, grid: Grid, sheet: string): Val {
  switch (node.k) {
    case 'lit': return node.v;
    case 'ref': return readRange(grid, node.sheet ?? sheet, node.a, node.b);
    case 'call': {
      const fn = FUNCTIONS[node.name];
      if (!fn) return err('#NAME?');
      // IF and IFERROR only evaluate the branch they need (so a guarded division by zero is not an error).
      if (node.name === 'IF' && (node.args.length === 2 || node.args.length === 3)) {
        const c = toBool(single(evaluate(node.args[0]!, grid, sheet)));
        if (isError(c)) return c;
        return c ? single(evaluate(node.args[1]!, grid, sheet)) : node.args[2] ? single(evaluate(node.args[2], grid, sheet)) : false;
      }
      if (node.name === 'IFERROR' && node.args.length === 2) {
        const v = single(evaluate(node.args[0]!, grid, sheet));
        return isError(v) ? single(evaluate(node.args[1]!, grid, sheet)) : v;
      }
      return fn(node.args.map((a) => evaluate(a, grid, sheet)), node.args);
    }
    case 'un': {
      const n = toNumber(single(evaluate(node.x, grid, sheet)));
      if (isError(n)) return n;
      return node.op === '-' ? -n : node.op === '%' ? n / 100 : n;
    }
    case 'bin': {
      const l = single(evaluate(node.l, grid, sheet));
      const r = single(evaluate(node.r, grid, sheet));
      if (isError(l)) return l;
      if (isError(r)) return r;
      if (node.op === '&') return (toText(l) as string) + (toText(r) as string);
      if (PREC[node.op] === 1) return compare(node.op, l, r);
      const a = toNumber(l);
      const b = toNumber(r);
      if (isError(a)) return a;
      if (isError(b)) return b;
      let out: number;
      switch (node.op) {
        case '+': out = a + b; break;
        case '-': out = a - b; break;
        case '*': out = a * b; break;
        case '/': if (b === 0) return err('#DIV/0!'); out = a / b; break;
        case '^': out = Math.pow(a, b); break;
        default: return err('#VALUE!');
      }
      return Number.isFinite(out) ? out : err('#NUM!');
    }
  }
}

function compare(op: string, l: CellValue, r: CellValue): boolean {
  const rank = (v: CellValue) => (typeof v === 'number' || v === null ? 0 : typeof v === 'string' ? 1 : 2);
  let c: number;
  const lv = l === null ? (typeof r === 'string' ? '' : 0) : l;
  const rv = r === null ? (typeof l === 'string' ? '' : 0) : r;
  if (rank(lv) !== rank(rv)) c = rank(lv) - rank(rv);
  else if (typeof lv === 'string') c = lv.toLowerCase().localeCompare((rv as string).toLowerCase());
  else c = Number(lv) - Number(rv);
  switch (op) {
    case '=': return c === 0;
    case '<>': return c !== 0;
    case '<': return c < 0;
    case '>': return c > 0;
    case '<=': return c <= 0;
    default: return c >= 0;
  }
}

/** A formula compiled once; `run` evaluates it against a grid. */
export interface Compiled {
  run(grid: Grid, sheet: string): CellValue;
  /** Function names it calls that the engine does not know. */
  unknown: string[];
}

export function compile(formula: string): Compiled | { syntax: string } {
  const src = formula.replace(/^=/, '');
  try {
    const tree = parse(tokenize(src));
    const unknown = new Set<string>();
    const walk = (n: Node) => {
      if (n.k === 'call') {
        if (!FUNCTIONS[n.name]) unknown.add(n.name);
        n.args.forEach(walk);
      } else if (n.k === 'un') walk(n.x);
      else if (n.k === 'bin') { walk(n.l); walk(n.r); }
    };
    walk(tree);
    return { run: (grid, sheet) => single(evaluate(tree, grid, sheet)), unknown: [...unknown] };
  } catch (e) {
    if (e instanceof FormulaSyntax) return { syntax: e.message };
    throw e;
  }
}
