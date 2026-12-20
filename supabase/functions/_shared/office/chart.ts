// Writes a DrawingML chart part (c:chartSpace), used by the XLSX and PPTX writers. Every chart carries its numbers
// and labels in the file (a cache), so it shows in any viewer; a workbook chart also points at the sheet's cells, so it
// follows the data when the user changes a number.
//
// Kinds: column (vertical bars), bar (horizontal bars), line and pie. A pie has one series and no negative values.

import { esc } from './xml.ts';

export type ChartType = 'column' | 'bar' | 'line' | 'pie';
export const CHART_TYPES: ChartType[] = ['column', 'bar', 'line', 'pie'];
export const CHART_LIMITS = { series: 6, categories: 50, titleChars: 120 };

export interface ChartSeries {
  name: string;
  /** One value per category; null leaves a gap. */
  values: (number | null)[];
  /** Workbook cells for the name, categories and values ('Sheet'!$B$2:$B$9). */
  ref?: { name: string; categories: string; values: string };
}

export interface ChartData {
  type: ChartType;
  title?: string;
  categories: string[];
  series: ChartSeries[];
}

export interface ChartLook {
  /** Series colours (pie: slice colours), 6-digit hex. */
  colors: string[];
  text: string;
  grid: string;
}

export const CHART_COLORS = ['4F46E5', '0EA5E9', '10B981', 'F59E0B', 'EF4444', '8B5CF6', '14B8A6', 'EC4899'];

/** What is wrong with the chart data, or null. */
export function chartProblem(d: ChartData): string | null {
  if (!d || !CHART_TYPES.includes(d.type)) return `A chart's kind must be one of: ${CHART_TYPES.join(', ')}.`;
  if (d.title !== undefined && (typeof d.title !== 'string' || d.title.length > CHART_LIMITS.titleChars)) return 'A chart title must be short text.';
  if (!Array.isArray(d.categories) || !d.categories.length) return 'A chart needs at least one category (label).';
  if (d.categories.length > CHART_LIMITS.categories) return `A chart can show at most ${CHART_LIMITS.categories} categories.`;
  if (!Array.isArray(d.series) || !d.series.length) return 'A chart needs at least one series of numbers.';
  if (d.series.length > CHART_LIMITS.series) return `A chart can have at most ${CHART_LIMITS.series} series.`;
  if (d.type === 'pie' && d.series.length !== 1) return 'A pie chart has exactly one series.';
  for (const s of d.series) {
    if (!s || typeof s.name !== 'string' || !Array.isArray(s.values)) return 'Each chart series needs a name and values.';
    if (s.values.length !== d.categories.length) return `The series "${s.name}" needs one value per category (${d.categories.length}).`;
    if (s.values.some((v) => v !== null && (typeof v !== 'number' || !Number.isFinite(v)))) return `The series "${s.name}" has a value that is not a number.`;
    if (!s.values.some((v) => typeof v === 'number')) return `The series "${s.name}" has no numbers.`;
    if (d.type === 'pie' && s.values.some((v) => typeof v === 'number' && v < 0)) return 'A pie chart cannot show negative values.';
  }
  return null;
}

const fill = (c: string) => `<a:solidFill><a:srgbClr val="${c}"/></a:solidFill>`;
const txPr = (color: string, size: number, bold = false) =>
  `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size}"${bold ? ' b="1"' : ''}>${fill(color)}</a:defRPr></a:pPr><a:endParaRPr lang="en-US"/></a:p></c:txPr>`;

function strCache(items: string[]): string {
  return `<c:strCache><c:ptCount val="${items.length}"/>${items.map((t, i) => `<c:pt idx="${i}"><c:v>${esc(t)}</c:v></c:pt>`).join('')}</c:strCache>`;
}

function numCache(values: (number | null)[]): string {
  return `<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${values.length}"/>` +
    values.map((v, i) => (typeof v === 'number' ? `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>` : '')).join('') + '</c:numCache>';
}

const lit = {
  str: (items: string[]) => `<c:strLit><c:ptCount val="${items.length}"/>${items.map((t, i) => `<c:pt idx="${i}"><c:v>${esc(t)}</c:v></c:pt>`).join('')}</c:strLit>`,
  num: (values: (number | null)[]) =>
    `<c:numLit><c:formatCode>General</c:formatCode><c:ptCount val="${values.length}"/>` +
    values.map((v, i) => (typeof v === 'number' ? `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>` : '')).join('') + '</c:numLit>',
};

function seriesXml(d: ChartData, s: ChartSeries, i: number, look: ChartLook): string {
  const color = look.colors[i % look.colors.length]!;
  const tx = s.ref ? `<c:tx><c:strRef><c:f>${esc(s.ref.name)}</c:f>${strCache([s.name])}</c:strRef></c:tx>` : `<c:tx><c:v>${esc(s.name)}</c:v></c:tx>`;
  const cat = s.ref ? `<c:cat><c:strRef><c:f>${esc(s.ref.categories)}</c:f>${strCache(d.categories)}</c:strRef></c:cat>` : `<c:cat>${lit.str(d.categories)}</c:cat>`;
  const val = s.ref ? `<c:val><c:numRef><c:f>${esc(s.ref.values)}</c:f>${numCache(s.values)}</c:numRef></c:val>` : `<c:val>${lit.num(s.values)}</c:val>`;
  const head = `<c:idx val="${i}"/><c:order val="${i}"/>${tx}`;
  if (d.type === 'line') {
    return `<c:ser>${head}<c:spPr><a:ln w="28575" cap="rnd">${fill(color)}<a:round/></a:ln></c:spPr>` +
      `<c:marker><c:symbol val="circle"/><c:size val="5"/><c:spPr>${fill(color)}<a:ln><a:noFill/></a:ln></c:spPr></c:marker>${cat}${val}<c:smooth val="0"/></c:ser>`;
  }
  if (d.type === 'pie') {
    const points = d.categories.map((_, p) =>
      `<c:dPt><c:idx val="${p}"/><c:bubble3D val="0"/><c:spPr>${fill(look.colors[p % look.colors.length]!)}<a:ln w="12700">${fill('FFFFFF')}</a:ln></c:spPr></c:dPt>`
    ).join('');
    const labels = '<c:dLbls><c:numFmt formatCode="0%" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>' +
      txPr('FFFFFF', 1000, true) + '<c:showLegendKey val="0"/><c:showVal val="0"/><c:showCatName val="0"/><c:showSerName val="0"/>' +
      '<c:showPercent val="1"/><c:showBubbleSize val="0"/><c:showLeaderLines val="0"/></c:dLbls>';
    return `<c:ser>${head}${points}${labels}${cat}${val}</c:ser>`;
  }
  return `<c:ser>${head}<c:spPr>${fill(color)}<a:ln><a:noFill/></a:ln></c:spPr><c:invertIfNegative val="0"/>${cat}${val}</c:ser>`;
}

function axes(d: ChartData, look: ChartLook): string {
  const horizontal = d.type === 'bar';
  const line = `<c:spPr><a:ln w="9525">${fill(look.grid)}</a:ln></c:spPr>`;
  const cat = `<c:catAx><c:axId val="500"/><c:scaling><c:orientation val="${horizontal ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/>` +
    `<c:axPos val="${horizontal ? 'l' : 'b'}"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/>` +
    `<c:tickLblPos val="low"/>${line}${txPr(look.text, 1000)}<c:crossAx val="600"/><c:crosses val="autoZero"/><c:auto val="1"/>` +
    '<c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>';
  const val = `<c:valAx><c:axId val="600"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/>` +
    `<c:axPos val="${horizontal ? 't' : 'l'}"/><c:majorGridlines>${line}</c:majorGridlines><c:numFmt formatCode="General" sourceLinked="1"/>` +
    `<c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr>` +
    `${txPr(look.text, 1000)}<c:crossAx val="500"/><c:crosses val="${horizontal ? 'max' : 'autoZero'}"/><c:crossBetween val="between"/></c:valAx>`;
  return cat + val;
}

/** The chart part. `externalRid`: the relationship id of an embedded workbook holding the data (decks). */
export function chartXml(d: ChartData, look: ChartLook, externalRid?: string): string {
  const problem = chartProblem(d);
  if (problem) throw new Error(problem);
  const series = d.series.map((s, i) => seriesXml(d, s, i, look)).join('');
  let plot: string;
  if (d.type === 'pie') {
    plot = `<c:pieChart><c:varyColors val="1"/>${series}<c:firstSliceAng val="0"/></c:pieChart>`;
  } else if (d.type === 'line') {
    plot = `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}<c:marker val="1"/><c:axId val="500"/><c:axId val="600"/></c:lineChart>${axes(d, look)}`;
  } else {
    plot = `<c:barChart><c:barDir val="${d.type === 'bar' ? 'bar' : 'col'}"/><c:grouping val="clustered"/><c:varyColors val="0"/>${series}` +
      `<c:gapWidth val="70"/><c:overlap val="-10"/><c:axId val="500"/><c:axId val="600"/></c:barChart>${axes(d, look)}`;
  }
  const title = d.title?.trim()
    ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1400" b="1">${fill(look.text)}</a:defRPr></a:pPr>` +
      `<a:r><a:rPr lang="en-US" sz="1400" b="1">${fill(look.text)}</a:rPr><a:t>${esc(d.title.trim())}</a:t></a:r></a:p></c:rich></c:tx>` +
      '<c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>'
    : '<c:autoTitleDeleted val="1"/>';
  const legend = d.type === 'pie' || d.series.length > 1
    ? `<c:legend><c:legendPos val="b"/><c:overlay val="0"/>${txPr(look.text, 1000)}</c:legend>`
    : '';
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ' +
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
    'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
    '<c:roundedCorners val="0"/>' +
    `<c:chart>${title}<c:plotArea><c:layout/>${plot}</c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>` +
    '<c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>' +
    txPr(look.text, 1000) +
    (externalRid ? `<c:externalData r:id="${externalRid}"><c:autoUpdate val="0"/></c:externalData>` : '') +
    '</c:chartSpace>';
}

export const CHART_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
export const CHART_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart';
