// Text extraction for uploads (chat attachments and the Knowledge Base): plain text formats, PDF (unpdf, text layer
// only — scanned PDFs have none), Word .docx, PowerPoint .pptx, Excel .xlsx, OpenDocument (.odt, .ods, .odp), RTF and
// EPUB. The Office and OpenDocument formats are zip files of XML, read here with fflate; the wording and code are ARO's.

import { extractText, getDocumentProxy } from 'npm:unpdf@0.12.1';
import { strFromU8, unzipSync } from 'npm:fflate@0.8.2';

export type DocKind =
  | 'text' | 'markdown' | 'pdf' | 'docx' | 'code' | 'csv' | 'json'
  | 'pptx' | 'xlsx' | 'odt' | 'ods' | 'odp' | 'rtf' | 'epub' | 'html';

/** The kinds the Knowledge Base table stores (aro_kb_documents.kind); newer formats are stored as text. */
const STORED: DocKind[] = ['text', 'markdown', 'pdf', 'docx', 'code', 'csv', 'json'];
export const storedKind = (k: DocKind): DocKind => (STORED.includes(k) ? k : 'text');

const CODE = /\.(js|mjs|cjs|jsx|ts|tsx|py|ipynb|dart|java|kt|kts|swift|go|rs|rb|php|c|h|cpp|cc|hpp|cs|m|scala|lua|r|pl|sql|sh|bash|zsh|ps1|bat|ya?ml|toml|ini|cfg|conf|env|properties|gradle|xml|svg|css|scss|less|vue|svelte|graphql|gql|proto|tf|dockerfile|makefile)$/i;

/** Old binary Office formats, which can't be read: the message says how to save them in a format that can. */
const LEGACY: Record<string, string> = {
  '.doc': 'Word', '.xls': 'Excel', '.ppt': 'PowerPoint',
};

export function kindFor(name: string): DocKind | null {
  const n = name.toLowerCase().trim();
  if (n.endsWith('.pdf')) return 'pdf';
  if (n.endsWith('.docx') || n.endsWith('.docm')) return 'docx';
  if (n.endsWith('.pptx') || n.endsWith('.pptm')) return 'pptx';
  if (n.endsWith('.xlsx') || n.endsWith('.xlsm')) return 'xlsx';
  if (n.endsWith('.odt')) return 'odt';
  if (n.endsWith('.ods')) return 'ods';
  if (n.endsWith('.odp')) return 'odp';
  if (n.endsWith('.rtf')) return 'rtf';
  if (n.endsWith('.epub')) return 'epub';
  if (/\.(html?|xhtml)$/.test(n)) return 'html';
  if (/\.(md|markdown|mdx)$/.test(n)) return 'markdown';
  if (n.endsWith('.csv') || n.endsWith('.tsv')) return 'csv';
  if (n.endsWith('.json') || n.endsWith('.jsonl') || n.endsWith('.geojson')) return 'json';
  if (CODE.test(n) || /(^|\/)(dockerfile|makefile)$/.test(n)) return 'code';
  if (/\.(txt|text|log|rst|srt|vtt|tex|bib|org|adoc|nfo)$/.test(n) || !n.includes('.')) return 'text';
  return null;
}

/** Why a file can't be read, for a type kindFor() does not know; '' when there is no special reason. */
export function unsupportedReason(name: string): string {
  const ext = name.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? '';
  if (LEGACY[ext]) return `Old ${LEGACY[ext]} files (${ext}) can't be read. Save it as ${ext}x or PDF and attach it again.`;
  if (/\.(zip|rar|7z|tar|gz|exe|dmg|apk|ipa|bin|iso)$/.test(ext)) return `"${name}" is an archive or program, not a document.`;
  return '';
}

/** The file types attachments accept, for pickers (extensions without the dot). */
export const ACCEPTED_EXTENSIONS = [
  'pdf', 'docx', 'pptx', 'xlsx', 'odt', 'ods', 'odp', 'rtf', 'epub', 'txt', 'md', 'csv', 'tsv', 'json', 'html', 'xml',
] as const;

/** Common HTML named entities (XML formats only use the five basic ones and numbers). */
const NAMED: Record<string, string> = {
  nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  bull: '•', middot: '·', copy: '©', reg: '®', trade: '™', euro: '€', pound: '£', yen: '¥', cent: '¢', deg: '°', times: '×',
  divide: '÷', plusmn: '±', para: '¶', sect: '§', shy: '', zwj: '', zwnj: '', iexcl: '¡', iquest: '¿',
  aacute: 'á', agrave: 'à', acirc: 'â', auml: 'ä', atilde: 'ã', aring: 'å', aelig: 'æ', ccedil: 'ç', eacute: 'é', egrave: 'è',
  ecirc: 'ê', euml: 'ë', iacute: 'í', igrave: 'ì', icirc: 'î', iuml: 'ï', ntilde: 'ñ', oacute: 'ó', ograve: 'ò', ocirc: 'ô',
  ouml: 'ö', otilde: 'õ', oslash: 'ø', uacute: 'ú', ugrave: 'ù', ucirc: 'û', uuml: 'ü', yacute: 'ý', szlig: 'ß',
  Aacute: 'Á', Agrave: 'À', Auml: 'Ä', Ccedil: 'Ç', Eacute: 'É', Egrave: 'È', Ntilde: 'Ñ', Oacute: 'Ó', Ouml: 'Ö', Uuml: 'Ü',
};

function decodeXml(s: string): string {
  return s.replace(/&([a-zA-Z]+);/g, (m, n) => (n in NAMED ? NAMED[n] : ['lt', 'gt', 'quot', 'apos', 'amp'].includes(n) ? m : m))
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&amp;/g, '&');
}

const tidy = (s: string) => s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
/** Files inside a zip whose names match, in natural order (slide2 before slide10). */
function zipped(bytes: Uint8Array, match: RegExp): [string, string][] {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, { filter: (f) => match.test(f.name) });
  } catch {
    throw new Error("This file is damaged or isn't the format its name says.");
  }
  return Object.keys(files).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((n) => [n, strFromU8(files[n])]);
}

export function docxText(bytes: Uint8Array): string {
  const xml = zipped(bytes, /^word\/document\.xml$/)[0]?.[1];
  if (!xml) throw new Error('This .docx file has no document text.');
  return tidy(decodeXml(
    xml
      // A table keeps its rows: the paragraphs inside a cell join with spaces, cells with tabs, rows with new lines.
      .replace(/<w:tc\b[\s\S]*?<\/w:tc>/g, (cell) => cell.replace(/<\/w:p>/g, ' ').replace(/<\/w:tc>$/, '\t'))
      .replace(/<\/w:tr>/g, '\n')
      .replace(/<\/w:tbl>/g, '\n')
      .replace(/<w:tab\/>/g, '\t')
      .replace(/<w:br[^>]*\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n\n')
      .replace(/<[^>]+>/g, ''),
  ).replace(/ *\t *\n/g, '\n').replace(/ +\t/g, '\t'));
}

/** PowerPoint: the text of each slide, in order, with its speaker notes. */
export function pptxText(bytes: Uint8Array): string {
  const parts = zipped(bytes, /^ppt\/((slides|notesSlides)\/(slide|notesSlide)\d+\.xml|presentation\.xml|_rels\/presentation\.xml\.rels|slides\/_rels\/slide\d+\.xml\.rels)$/);
  const get = (n: string) => parts.find(([k]) => k === n)?.[1] ?? '';
  const para = (xml: string) => tidy(decodeXml(xml.replace(/<a:br\/>/g, '\n').replace(/<\/a:p>/g, '\n').replace(/<[^>]+>/g, '')));
  let slides = parts.filter(([n]) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).map(([n]) => n);
  if (!slides.length) throw new Error('This .pptx file has no slides.');
  // The show's order is the list in presentation.xml (slide files keep their first numbers when slides are moved).
  const targets = new Map([...get('ppt/_rels/presentation.xml.rels').matchAll(/<Relationship\b[^>]*>/g)]
    .map((m) => [m[0].match(/Id="([^"]+)"/)?.[1], m[0].match(/Target="([^"]+)"/)?.[1]?.replace(/^\/?(ppt\/)?/, 'ppt/')]));
  const order = [...get('ppt/presentation.xml').matchAll(/<p:sldId\b[^>]*r:id="([^"]+)"/g)].map((m) => targets.get(m[1])).filter((n) => n && slides.includes(n)) as string[];
  if (order.length) slides = order;
  return slides.map((n, i) => {
    // A slide's notes are linked from its own relationships file.
    const rel = get(n.replace('slides/', 'slides/_rels/') + '.rels').match(/Target="\.\.\/notesSlides\/(notesSlide\d+\.xml)"/)?.[1];
    // Notes repeat the slide number as text; keep them only when they say more than that.
    const note = rel ? para(get(`ppt/notesSlides/${rel}`)).replace(/^\d+$/m, '').trim() : '';
    return [`Slide ${i + 1}`, para(get(n)), note ? `Notes: ${note}` : ''].filter(Boolean).join('\n');
  }).join('\n\n');
}

const colIndex = (ref: string) => [...ref.replace(/\d+/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** Excel: each sheet as tab-separated rows (values as last calculated, not formulas). */
export function xlsxText(bytes: Uint8Array): string {
  const parts = new Map(zipped(bytes, /^xl\/(sharedStrings\.xml|workbook\.xml|worksheets\/sheet\d+\.xml)$/));
  const shared = [...(parts.get('xl/sharedStrings.xml') ?? '').matchAll(/<si>([\s\S]*?)<\/si>/g)]
    .map((m) => decodeXml([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
  const names = [...(parts.get('xl/workbook.xml') ?? '').matchAll(/<sheet [^>]*name="([^"]*)"/g)].map((m) => decodeXml(m[1]));
  const sheets = [...parts.keys()].filter((n) => n.startsWith('xl/worksheets/'));
  if (!sheets.length) throw new Error('This .xlsx file has no sheets.');
  return sheets.map((n, i) => {
    const rows = [...parts.get(n)!.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)].map((r) => {
      const cells: string[] = [];
      for (const c of r[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ref = c[1].match(/r="([A-Z]+)\d+"/)?.[1];
        const type = c[1].match(/t="(\w+)"/)?.[1];
        const inner = c[2] ?? '';
        const v = inner.match(/<v>([\s\S]*?)<\/v>/)?.[1];
        const value = type === 's' ? shared[Number(v)] ?? '' : type === 'inlineStr'
          ? [...inner.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => decodeXml(t[1])).join('')
          : decodeXml(v ?? '');
        cells[ref ? colIndex(ref) : cells.length] = value.replace(/[\t\n]+/g, ' ');
      }
      return Array.from(cells, (x) => x ?? '').join('\t').replace(/\t+$/, '');
    }).filter((row) => row.trim());
    return [`Sheet: ${names[i] ?? `Sheet ${i + 1}`}`, ...rows].join('\n');
  }).join('\n\n');
}

/** OpenDocument text, spreadsheet or presentation: content.xml with paragraphs, cells and pages kept apart. */
export function odfText(bytes: Uint8Array): string {
  const xml = zipped(bytes, /^content\.xml$/)[0]?.[1];
  if (!xml) throw new Error('This OpenDocument file has no content.');
  let page = 0;
  return tidy(decodeXml(
    xml
      // Cells keep their rows (paragraphs inside a cell join with spaces); fields like page numbers are dropped.
      .replace(/<table:table-cell\b[\s\S]*?<\/table:table-cell>/g, (cell) => cell.replace(/<\/text:(p|h)>(?![\s\S]*<\/text:(p|h)>)/, '').replace(/<\/text:(p|h)>/g, ' '))
      .replace(/<text:page-number[\s\S]*?<\/text:page-number>/g, '')
      .replace(/<presentation:notes\b[^>]*>/g, '\nNotes: ')
      .replace(/<text:tab\/>/g, '\t')
      .replace(/<text:line-break\/>/g, '\n')
      .replace(/<text:s(?: text:c="(\d+)")?\/>/g, (_, n) => ' '.repeat(Number(n ?? 1)))
      .replace(/<\/table:table-cell>/g, '\t')
      .replace(/<\/table:table-row>/g, '\n')
      .replace(/<table:table table:name="([^"]*)"[^>]*>/g, '\n\nSheet: $1\n')
      .replace(/<draw:page(?=[\s>])[^>]*>/g, () => `\n\nSlide ${++page}\n`)
      .replace(/<\/text:(p|h)>/g, '\n')
      .replace(/<[^>]+>/g, ''),
  ).replace(/\t+\n/g, '\n').replace(/Notes: \s*(?=\n\nSlide|$)/g, '').replace(/Notes: \n+/g, 'Notes: '));
}

/** RTF: the visible text (control words, font and colour tables, pictures dropped). */
export function rtfText(bytes: Uint8Array): string {
  const src = new TextDecoder('latin1').decode(bytes);
  if (!src.startsWith('{\\rtf')) throw new Error("This isn't an RTF file.");
  let out = '';
  let depth = 0;
  const skipAt: number[] = [];
  // After \\uN come \\ucN (default 1) fallback characters for old readers; they are skipped.
  let uc = 1;
  let fallback = 0;
  const emit = (t: string) => {
    if (fallback > 0) fallback--;
    else out += t;
  };
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (ch === '{') {
      depth++;
      // Destination groups that hold no visible text.
      if (/^\{\\(\*|fonttbl|colortbl|stylesheet|info|pict|header|footer|listtable|listoverridetable|rsidtbl|generator|themedata|datastore|latentstyles)/.test(src.slice(i, i + 20))) {
        skipAt.push(depth);
      }
      continue;
    }
    if (ch === '}') {
      if (skipAt.at(-1) === depth) skipAt.pop();
      depth--;
      continue;
    }
    const skipping = skipAt.length > 0;
    if (ch === '\\') {
      const next = src[i + 1];
      if (next === '\\' || next === '{' || next === '}') {
        if (!skipping) emit(next);
        i++;
        continue;
      }
      if (next === "'") {
        if (!skipping) emit(String.fromCharCode(parseInt(src.slice(i + 2, i + 4), 16)));
        i += 3;
        continue;
      }
      const m = src.slice(i + 1).match(/^([a-z]+)(-?\d+)? ?/i);
      if (!m) continue;
      i += m[0].length;
      if (skipping) continue;
      const word = m[1];
      if (word === 'uc' && m[2]) uc = Number(m[2]);
      else if (word === 'par' || word === 'line' || word === 'row') (fallback = 0, out += '\n');
      else if (word === 'tab' || word === 'cell') (fallback = 0, out += '\t');
      else if (word === 'u' && m[2]) {
        out += String.fromCodePoint((Number(m[2]) + 65536) % 65536);
        fallback = uc;
      }
      continue;
    }
    if (!skipping && ch !== '\r' && ch !== '\n') emit(ch);
  }
  return tidy(out);
}

/** HTML: the readable text, without scripts, styles or tags. */
export function htmlText(src: string): string {
  return tidy(decodeXml(
    src
      .replace(/<(script|style|noscript|template)[\s\S]*?<\/\1>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|div|h[1-6]|li|tr|section|article|blockquote|pre)>/gi, '\n')
      .replace(/<\/(td|th)>/gi, '\t')
      .replace(/<[^>]+>/g, ''),
  ).replace(/ /g, ' '));
}

/** EPUB: the book's chapters in reading order (the spine), as text. */
export function epubText(bytes: Uint8Array): string {
  const parts = new Map(zipped(bytes, /\.(x?html?|opf)$/i));
  const opfName = [...parts.keys()].find((n) => n.endsWith('.opf'));
  let order = [...parts.keys()].filter((n) => !n.endsWith('.opf'));
  if (opfName) {
    const opf = parts.get(opfName)!;
    const base = opfName.includes('/') ? opfName.slice(0, opfName.lastIndexOf('/') + 1) : '';
    const hrefs = new Map([...opf.matchAll(/<item\b[^>]*>/g)].map((m) => [m[0].match(/id="([^"]+)"/)?.[1], m[0].match(/href="([^"]+)"/)?.[1]]));
    const spine = [...opf.matchAll(/<itemref\b[^>]*idref="([^"]+)"/g)].map((m) => hrefs.get(m[1])).filter(Boolean).map((h) => base + decodeURIComponent(h!));
    if (spine.length) order = spine.filter((n) => parts.has(n));
  }
  const text = order.map((n) => htmlText(parts.get(n)!.replace(/^[\s\S]*?<body[^>]*>/i, ''))).filter(Boolean).join('\n\n');
  if (!text) throw new Error('This EPUB has no readable text.');
  return text;
}

export async function pdfText(bytes: Uint8Array): Promise<string> {
  const pdf = await getDocumentProxy(bytes);
  const { text } = await extractText(pdf, { mergePages: false });
  return (Array.isArray(text) ? text : [text]).map((page) => String(page).trim()).filter(Boolean).join('\n\n');
}

/** Text of an uploaded file. Throws a user-facing message when it can't be read. */
export async function extract(kind: DocKind, bytes: Uint8Array): Promise<string> {
  switch (kind) {
    case 'pdf': {
      const text = await pdfText(bytes).catch(() => {
        throw new Error("This PDF couldn't be read. It may be damaged or password-protected.");
      });
      if (text.replace(/\s/g, '').length < 20) throw new Error('This PDF has no text layer (it may be a scan). Upload a text PDF or paste the text.');
      return text;
    }
    case 'docx':
      return docxText(bytes);
    case 'pptx':
      return pptxText(bytes);
    case 'xlsx':
      return xlsxText(bytes);
    case 'odt':
    case 'ods':
    case 'odp':
      return odfText(bytes);
    case 'rtf':
      return rtfText(bytes);
    case 'epub':
      return epubText(bytes);
  }
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  if (text.includes('\u0000')) throw new Error('This looks like a binary file, not text.');
  return kind === 'html' ? htmlText(text) : text;
}
