// Writes Excel workbooks (.xlsx, Office Open XML) from a small description, with ARO's own code. Every formula is
// worked out with ./formula.ts and its value stored in the file, so the numbers show even in viewers that do not
// recalculate; the workbook also asks spreadsheet apps to recalculate when it opens.
//
// A sheet is a table: a header row (row 1, bold, frozen, with filters) and data rows from row 2. A cell is a
// number, text, true/false or empty; text that starts with "=" is a formula, written the usual way (=SUM(B2:B9)).

import { zipSync, strToU8 } from 'npm:fflate@0.8.2';
import { type CellValue, colLetters, compile, type Compiled, formatNumber, isError } from './formula.ts';
import { esc, XML_HEAD } from './xml.ts';
import { CHART_COLORS, CHART_CONTENT_TYPE, CHART_REL, CHART_TYPES, type ChartData, type ChartType, chartProblem, chartXml } from './chart.ts';

export type ColumnFormat = 'text' | 'number' | 'integer' | 'decimal' | 'money' | 'percent' | 'date';
export const COLUMN_FORMATS: ColumnFormat[] = ['text', 'number', 'integer', 'decimal', 'money', 'percent', 'date'];

export type Cell = string | number | boolean | null;

export interface ColumnSpec {
  title: string;
  format?: ColumnFormat;
  /** Width in characters; worked out from the content when absent. */
  width?: number;
}

/** A chart of this sheet's table: one column gives the labels, other columns the numbers (by column title). */
export interface SheetChartSpec {
  type: ChartType;
  title?: string;
  category: string;
  values: string[];
}

export interface SheetSpec {
  name: string;
  columns: ColumnSpec[];
  rows: Cell[][];
  /** Charts placed to the right of the table, linked to its cells. */
  charts?: SheetChartSpec[];
}

export interface WorkbookSpec {
  title?: string;
  sheets: SheetSpec[];
}

export const LIMITS = { sheets: 12, columns: 50, rows: 5_000, cellChars: 2_000, charts: 4 };

export interface FormulaProblem {
  sheet: string;
  cell: string;
  formula: string;
  problem: string;
}

export interface BuiltWorkbook {
  bytes: Uint8Array;
  /** The sheet names as written (cleaned and made unique). */
  sheets: { name: string; rows: number; columns: number; formulas: number }[];
  /** Formulas that could not be worked out, or that give an error. Empty when every formula is fine. */
  problems: FormulaProblem[];
  /** The calculated value of every formula cell, by "Sheet!A1". */
  values: Record<string, CellValue>;
  /** Charts written, and charts left out with the reason (for example, no numbers in the columns they show). */
  charts: { sheet: string; title: string; type: ChartType }[];
  chartProblems: { sheet: string; chart: string; problem: string }[];
}

/** Problems with the description itself (shape and limits), before anything is built. */
export function workbookSpecProblem(spec: WorkbookSpec): string | null {
  if (!spec || !Array.isArray(spec.sheets) || !spec.sheets.length) return 'A workbook needs at least one sheet.';
  if (spec.sheets.length > LIMITS.sheets) return `A workbook can have at most ${LIMITS.sheets} sheets.`;
  for (const [i, s] of spec.sheets.entries()) {
    const label = `Sheet ${i + 1}`;
    if (!s || typeof s.name !== 'string') return `${label} needs a name.`;
    if (!Array.isArray(s.columns) || !s.columns.length) return `${label} needs at least one column.`;
    if (s.columns.length > LIMITS.columns) return `${label} has more than ${LIMITS.columns} columns.`;
    for (const c of s.columns) {
      if (!c || typeof c.title !== 'string') return `${label} has a column without a title.`;
      if (c.format !== undefined && !COLUMN_FORMATS.includes(c.format)) return `${label} has an unknown column format "${c.format}".`;
    }
    if (!Array.isArray(s.rows)) return `${label} needs rows.`;
    if (s.rows.length > LIMITS.rows) return `${label} has more than ${LIMITS.rows} rows.`;
    if (s.charts !== undefined) {
      if (!Array.isArray(s.charts)) return `${label}'s charts must be a list.`;
      if (s.charts.length > LIMITS.charts) return `${label} can have at most ${LIMITS.charts} charts.`;
      const titles = new Set(s.columns.map((c) => c.title.trim().toLowerCase()));
      for (const ch of s.charts) {
        if (!ch || !CHART_TYPES.includes(ch.type)) return `${label} has a chart of an unknown kind; use ${CHART_TYPES.join(', ')}.`;
        if (typeof ch.category !== 'string' || !titles.has(ch.category.trim().toLowerCase())) {
          return `${label} has a chart whose label column "${ch.category}" is not one of its columns.`;
        }
        if (!Array.isArray(ch.values) || !ch.values.length) return `${label} has a chart with no value columns.`;
        for (const v of ch.values) {
          if (typeof v !== 'string' || !titles.has(v.trim().toLowerCase())) return `${label} has a chart whose value column "${v}" is not one of its columns.`;
        }
        if (ch.type === 'pie' && ch.values.length !== 1) return `${label} has a pie chart with more than one value column.`;
        if (ch.values.length > 6) return `${label} has a chart with more than 6 value columns.`;
        if (ch.title !== undefined && (typeof ch.title !== 'string' || ch.title.length > 120)) return `${label} has a chart title that is too long.`;
      }
    }
    for (const r of s.rows) {
      if (!Array.isArray(r)) return `${label} has a row that is not a list.`;
      if (r.length > s.columns.length) return `${label} has a row longer than its columns.`;
      for (const v of r) {
        if (v !== null && !['string', 'number', 'boolean'].includes(typeof v)) return `${label} has a cell that is not a value.`;
        if (typeof v === 'number' && !Number.isFinite(v)) return `${label} has a number that is not finite.`;
      }
    }
  }
  return null;
}

/** Sheet names Excel accepts: no []:*?/\, at most 31 characters, not empty, unique ignoring case. */
export function cleanSheetNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((raw, i) => {
    let base = raw.replace(/[\[\]:*?\/\\]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^'+|'+$/g, '');
    if (!base || base.toLowerCase() === 'history') base = `Sheet${i + 1}`;
    base = base.slice(0, 31);
    let name = base;
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, 31 - String(n).length - 1)} ${n}`;
    used.add(name.toLowerCase());
    return name;
  });
}

/** Days since 1899-12-30, the way spreadsheets store dates; null when the text is not YYYY-MM-DD. */
export function dateSerial(text: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = Date.UTC(y, mo - 1, d);
  const back = new Date(t);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return Math.round((t - Date.UTC(1899, 11, 30)) / 86_400_000);
}

// Cell styles (index into cellXfs in styles.xml).
const STYLE: Record<ColumnFormat | 'header', number> = {
  number: 0, header: 1, integer: 2, decimal: 3, money: 4, percent: 5, date: 6, text: 7,
};

const STYLES_XML = XML_HEAD +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/><numFmt numFmtId="165" formatCode="0.0%"/></numFmts>' +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font>' +
  '<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts>' +
  '<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
  '<fill><patternFill patternType="solid"><fgColor rgb="FFE8ECF2"/><bgColor indexed="64"/></patternFill></fill></fills>' +
  '<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border>' +
  '<border><left/><right/><top/><bottom style="thin"><color rgb="FF9AA4B2"/></bottom><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="8">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1"/>' +
  '<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="2" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>';

interface Slot {
  /** A plain value, or the compiled formula with its text. */
  value?: CellValue;
  formula?: { text: string; compiled: Compiled | { syntax: string } };
}

const quoteSheet = (name: string) => (/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) ? name : `'${name.replace(/'/g, "''")}'`);

/**
 * The number a cell's text stands for, or null. A column with no format, or a number, money or percent column, takes
 * "1,200", "$1,200.50", "-€30", "(45)" or "12%" (0.12) as numbers, so totals and charts work whichever way the model
 * wrote them. A "text" column keeps its text (the caller doesn't ask), and so does anything else ("Jan", "2 staff").
 */
export function numberIn(text: string): number | null {
  let t = text.trim().replace(/[\s,\u00a0]/g, '');
  if (!t) return null;
  let sign = 1;
  if (/^\(.*\)$/.test(t)) { sign = -1; t = t.slice(1, -1); }
  if (t.startsWith('-')) { sign = -sign; t = t.slice(1); }
  t = t.replace(/^[$€£¥₦₹₩₱₺₽¢]|^(USD|EUR|GBP|NGN|INR|JPY|CNY)/i, '').replace(/(USD|EUR|GBP|NGN|INR|JPY|CNY)$/i, '');
  if (t.startsWith('-')) { sign = -sign; t = t.slice(1); }
  let percent = false;
  if (t.endsWith('%')) { percent = true; t = t.slice(0, -1); }
  if (!/^\d+(\.\d+)?$|^\.\d+$/.test(t)) return null;
  const n = sign * Number(t);
  if (!Number.isFinite(n)) return null;
  return percent ? n / 100 : n;
}

export function buildWorkbook(spec: WorkbookSpec, now = new Date()): BuiltWorkbook {
  const specProblem = workbookSpecProblem(spec);
  if (specProblem) throw new Error(specProblem);
  const names = cleanSheetNames(spec.sheets.map((s) => s.name));
  const byName = new Map(names.map((n, i) => [n.toLowerCase(), i]));
  // Formulas may name a sheet the way the description did; map the original names onto the cleaned ones.
  spec.sheets.forEach((s, i) => byName.set(s.name.trim().toLowerCase(), i));

  // The grid: header row then data rows, each cell a plain value or a formula.
  const grids: Map<string, Slot>[] = spec.sheets.map((s) => {
    const g = new Map<string, Slot>();
    s.columns.forEach((c, ci) => g.set(`${ci + 1}:1`, { value: c.title.slice(0, LIMITS.cellChars) }));
    s.rows.forEach((row, ri) => {
      row.forEach((v, ci) => {
        if (v === null || v === '') return;
        const key = `${ci + 1}:${ri + 2}`;
        if (typeof v === 'string' && v.startsWith('=') && v.length > 1) {
          g.set(key, { formula: { text: v.slice(1, 8_000), compiled: compile(v.slice(1, 8_000)) } });
          return;
        }
        let value: CellValue = typeof v === 'string' ? v.slice(0, LIMITS.cellChars) : v;
        const fmt = s.columns[ci]?.format;
        if (typeof value === 'string' && fmt === 'date') value = dateSerial(value) ?? value;
        else if (typeof value === 'string' && fmt !== 'text') {
          const n = numberIn(value);
          if (n !== null) value = n;
        }
        g.set(key, { value });
      });
    });
    return g;
  });

  // Work out every formula, once, with loop detection.
  const done = new Map<string, CellValue>();
  const visiting = new Set<string>();
  const grid = {
    hasSheet: (name: string) => byName.has(name.trim().toLowerCase()),
    get(name: string, col: number, row: number): CellValue {
      const si = byName.get(name.trim().toLowerCase());
      if (si === undefined) return { error: '#REF!' };
      return valueAt(si, col, row);
    },
  };
  function valueAt(si: number, col: number, row: number): CellValue {
    const key = `${si}:${col}:${row}`;
    const slot = grids[si]!.get(`${col}:${row}`);
    if (!slot) return null;
    if (!slot.formula) return slot.value ?? null;
    if (done.has(key)) return done.get(key)!;
    if (visiting.has(key)) return { error: '#CIRCULAR!' };
    visiting.add(key);
    const c = slot.formula.compiled;
    const v: CellValue = 'syntax' in c ? { error: '#NAME?' } : c.run(grid, names[si]!);
    visiting.delete(key);
    done.set(key, v);
    return v;
  }

  const problems: FormulaProblem[] = [];
  const values: Record<string, CellValue> = {};
  const sheetsOut: BuiltWorkbook['sheets'] = [];
  const files: Record<string, Uint8Array> = {};
  const chartsOut: BuiltWorkbook['charts'] = [];
  const chartProblems: BuiltWorkbook['chartProblems'] = [];
  const drawings: number[] = [];
  let chartCount = 0;

  spec.sheets.forEach((s, si) => {
    const name = names[si]!;
    const lastRow = s.rows.length + 1;
    const lastCol = s.columns.length;
    let formulas = 0;
    const rowsXml: string[] = [];
    const widths = s.columns.map((c) => c.title.length);
    for (let r = 1; r <= lastRow; r++) {
      const cells: string[] = [];
      for (let c = 1; c <= lastCol; c++) {
        const slot = grids[si]!.get(`${c}:${r}`);
        if (!slot) continue;
        const ref = `${colLetters(c)}${r}`;
        const fmt = s.columns[c - 1]?.format ?? 'number';
        const style = r === 1 ? STYLE.header : STYLE[fmt];
        const sAttr = style ? ` s="${style}"` : '';
        if (slot.formula) {
          formulas++;
          const v = valueAt(si, c, r);
          values[`${name}!${ref}`] = v;
          const compiled = slot.formula.compiled;
          if ('syntax' in compiled) problems.push({ sheet: name, cell: ref, formula: `=${slot.formula.text}`, problem: compiled.syntax });
          else if (compiled.unknown.length) {
            problems.push({ sheet: name, cell: ref, formula: `=${slot.formula.text}`, problem: `Unknown function ${compiled.unknown.join(', ')}.` });
          } else if (isError(v)) {
            problems.push({ sheet: name, cell: ref, formula: `=${slot.formula.text}`, problem: errorMeaning(v.error) });
          }
          const f = `<f>${esc(slot.formula.text)}</f>`;
          if (isError(v)) cells.push(`<c r="${ref}"${sAttr} t="e">${f}<v>${v.error === '#CIRCULAR!' ? '#REF!' : v.error}</v></c>`);
          else if (typeof v === 'number') cells.push(`<c r="${ref}"${sAttr}>${f}<v>${v}</v></c>`);
          else if (typeof v === 'boolean') cells.push(`<c r="${ref}"${sAttr} t="b">${f}<v>${v ? 1 : 0}</v></c>`);
          else cells.push(`<c r="${ref}"${sAttr} t="str">${f}<v>${esc(String(v ?? ''))}</v></c>`);
          widths[c - 1] = Math.max(widths[c - 1]!, shownLength(v, fmt));
          continue;
        }
        const v = slot.value;
        widths[c - 1] = Math.max(widths[c - 1]!, shownLength(v ?? null, r === 1 ? 'text' : fmt));
        if (typeof v === 'number') cells.push(`<c r="${ref}"${sAttr}><v>${v}</v></c>`);
        else if (typeof v === 'boolean') cells.push(`<c r="${ref}"${sAttr} t="b"><v>${v ? 1 : 0}</v></c>`);
        else if (typeof v === 'string') cells.push(`<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`);
      }
      if (cells.length) rowsXml.push(`<row r="${r}">${cells.join('')}</row>`);
    }
    const cols = s.columns.map((c, i) => {
      const w = Math.min(60, Math.max(8, c.width ?? widths[i]! + 2));
      return `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`;
    }).join('');
    const range = `A1:${colLetters(lastCol)}${lastRow}`;

    // Charts: data from this sheet's cells (formula values included), linked by reference, placed right of the table.
    const anchors: string[] = [];
    const chartRels: string[] = [];
    for (const ch of s.charts ?? []) {
      const colOf = (t: string) => s.columns.findIndex((c) => c.title.trim().toLowerCase() === t.trim().toLowerCase()) + 1;
      const catCol = colOf(ch.category);
      const sheetRef = quoteSheet(name);
      const span = (c: number) => `${sheetRef}!$${colLetters(c)}$2:$${colLetters(c)}$${Math.max(2, lastRow)}`;
      const shown = (v: CellValue) => (v === null ? '' : isError(v) ? v.error : typeof v === 'number' ? formatNumber(v) : String(v));
      const data: ChartData = {
        type: ch.type,
        title: ch.title?.trim() || undefined,
        categories: s.rows.map((_, ri) => shown(valueAt(si, catCol, ri + 2))),
        series: ch.values.map((t) => {
          const c = colOf(t);
          return {
            name: s.columns[c - 1]!.title,
            values: s.rows.map((_, ri) => {
              const v = valueAt(si, c, ri + 2);
              return typeof v === 'number' && Number.isFinite(v) ? v : null;
            }),
            ref: { name: `${sheetRef}!$${colLetters(c)}$1`, categories: span(catCol), values: span(c) },
          };
        }),
      };
      const label = ch.title?.trim() || `${ch.values.join(', ')} by ${ch.category}`;
      const problem = chartProblem(data);
      if (problem) {
        chartProblems.push({ sheet: name, chart: label, problem });
        continue;
      }
      chartCount++;
      files[`xl/charts/chart${chartCount}.xml`] = strToU8(chartXml(data, { colors: CHART_COLORS, text: '374151', grid: 'D9DEE7' }));
      chartsOut.push({ sheet: name, title: label, type: ch.type });
      // Each chart is 8 columns wide and 16 rows high, stacked down the right of the table.
      const left = lastCol + 1;
      const top = anchors.length * 17;
      const rid = `rId${anchors.length + 1}`;
      anchors.push(
        `<xdr:twoCellAnchor editAs="oneCell"><xdr:from><xdr:col>${left}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${top}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:from>` +
          `<xdr:to><xdr:col>${left + 8}</xdr:col><xdr:colOff>0</xdr:colOff><xdr:row>${top + 16}</xdr:row><xdr:rowOff>0</xdr:rowOff></xdr:to>` +
          `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${anchors.length + 2}" name="Chart ${anchors.length + 1}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>` +
          '<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">' +
          `<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="${rid}"/></a:graphicData></a:graphic></xdr:graphicFrame><xdr:clientData/></xdr:twoCellAnchor>`,
      );
      chartRels.push(`<Relationship Id="${rid}" Type="${CHART_REL}" Target="../charts/chart${chartCount}.xml"/>`);
    }
    let drawingXml = '';
    if (anchors.length) {
      drawings.push(si + 1);
      files[`xl/drawings/drawing${si + 1}.xml`] = strToU8(
        XML_HEAD + '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" ' +
          'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
          anchors.join('') + '</xdr:wsDr>',
      );
      files[`xl/drawings/_rels/drawing${si + 1}.xml.rels`] = strToU8(
        XML_HEAD + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${chartRels.join('')}</Relationships>`,
      );
      files[`xl/worksheets/_rels/sheet${si + 1}.xml.rels`] = strToU8(
        XML_HEAD + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
          `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${si + 1}.xml"/></Relationships>`,
      );
      drawingXml = '<drawing r:id="rId1"/>';
    }

    files[`xl/worksheets/sheet${si + 1}.xml`] = strToU8(
      XML_HEAD +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
        `<dimension ref="${range}"/>` +
        `<sheetViews><sheetView workbookViewId="0"${si === 0 ? ' tabSelected="1"' : ''}>` +
        '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/>' +
        '</sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/>' +
        `<cols>${cols}</cols><sheetData>${rowsXml.join('')}</sheetData>` +
        `<autoFilter ref="${range}"/>` +
        '<pageMargins left="0.7" right="0.7" top="0.75" bottom="0.75" header="0.3" footer="0.3"/>' + drawingXml + '</worksheet>',
    );
    sheetsOut.push({ name, rows: s.rows.length, columns: lastCol, formulas });
  });

  const title = (spec.title ?? names[0] ?? 'Workbook').slice(0, 200);
  const created = now.toISOString().replace(/\.\d{3}Z$/, 'Z');
  files['[Content_Types].xml'] = strToU8(
    XML_HEAD +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      names.map((_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
      ).join('') +
      drawings.map((d) => `<Override PartName="/xl/drawings/drawing${d}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>`).join('') +
      Array.from({ length: chartCount }, (_, i) => `<Override PartName="/xl/charts/chart${i + 1}.xml" ContentType="${CHART_CONTENT_TYPE}"/>`).join('') +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
      '</Types>',
  );
  files['_rels/.rels'] = strToU8(
    XML_HEAD +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
      '</Relationships>',
  );
  files['docProps/core.xml'] = strToU8(
    XML_HEAD +
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" ' +
      'xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      `<dc:title>${esc(title)}</dc:title><dc:creator>ARO</dc:creator>` +
      `<dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${created}</dcterms:modified>` +
      '</cp:coreProperties>',
  );
  files['docProps/app.xml'] = strToU8(
    XML_HEAD +
      '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>ARO</Application></Properties>',
  );
  files['xl/_rels/workbook.xml.rels'] = strToU8(
    XML_HEAD +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      names.map((_, i) =>
        `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
      ).join('') +
      `<Relationship Id="rId${names.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      '</Relationships>',
  );
  const filters = spec.sheets.map((s, i) =>
    `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">${esc(quoteSheet(names[i]!))}!$A$1:$${colLetters(s.columns.length)}$${s.rows.length + 1}</definedName>`
  ).join('');
  files['xl/workbook.xml'] = strToU8(
    XML_HEAD +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<bookViews><workbookView activeTab="0"/></bookViews><sheets>' +
      names.map((n, i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
      `</sheets><definedNames>${filters}</definedNames><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`,
  );
  files['xl/styles.xml'] = strToU8(STYLES_XML);

  return { bytes: zipSync(files, { level: 6, mtime: now }), sheets: sheetsOut, problems, values, charts: chartsOut, chartProblems };
}

function shownLength(v: CellValue, fmt: ColumnFormat): number {
  if (v === null) return 0;
  if (isError(v)) return v.error.length;
  if (typeof v === 'number') {
    if (fmt === 'date') return 10;
    if (fmt === 'money' || fmt === 'decimal') return v.toFixed(2).length + Math.floor(Math.log10(Math.max(1, Math.abs(v))) / 3);
    if (fmt === 'percent') return (v * 100).toFixed(1).length + 1;
    return formatNumber(v).length;
  }
  return Math.min(60, String(v).split('\n').reduce((m, l) => Math.max(m, l.length), 0));
}

function errorMeaning(e: string): string {
  switch (e) {
    case '#DIV/0!': return 'It divides by zero.';
    case '#REF!': return 'It refers to a sheet or cell that does not exist.';
    case '#NAME?': return 'It uses a name or function that is not known.';
    case '#VALUE!': return 'It does arithmetic on text, or a function got the wrong kind of value.';
    case '#NUM!': return 'The result is not a valid number.';
    case '#CIRCULAR!': return 'It depends on itself (a circular reference).';
    default: return `It gives ${e}.`;
  }
}
