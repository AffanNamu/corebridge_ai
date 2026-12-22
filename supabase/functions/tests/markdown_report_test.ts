// Markdown from the Library as PDF and Word (_shared/markdown_report.ts, used by export-artifact).

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { strFromU8, unzipSync } from 'npm:fflate@0.8.2';
import { PDFDocument } from 'npm:pdf-lib@1.17.1';
import { inline, markdownBlocks, markdownFile } from '../_shared/markdown_report.ts';

const TEXT = `# Filter

**Result: every requirement is met.**

Reads the \`v(out)\` signal of a [filter](https://example.org/f).

## Requirements

| No. | What | Shown by |
|---|:--:|---|
| R1 | 1 kHz ± 5%, 10 kΩ | \`a|b\` and c \\| d |
| R2 | **Failed** |

### Netlist

- one
- two
  goes on
1. first

\`\`\`spice
R1 in out 1k

C1 out 0 160n
\`\`\`
`;

Deno.test('headings, tables, lists and code are recognised', () => {
  const { title, blocks } = markdownBlocks(TEXT);
  assertEquals(title, 'Filter');
  assertEquals(blocks.map((b) => b.kind), ['text', 'text', 'heading', 'table', 'subheading', 'list', 'text', 'code']);
  const table = blocks[3] as any;
  assertEquals([table.head, table.rows], [['No.', 'What', 'Shown by'], [['R1', '1 kHz ± 5%, 10 kΩ', '`a|b` and c | d'], ['R2', '**Failed**', '']]]);
  assert(Math.abs(table.widths.reduce((a: number, b: number) => a + b, 0) - 100) < 1e-6);
  assertEquals([(blocks[5] as any).items, (blocks[6] as any).text, (blocks[7] as any).lines], [['one', 'two goes on'], '1. first', ['R1 in out 1k', '', 'C1 out 0 160n']]);
  assertEquals((blocks[1] as any).text, 'Reads the `v(out)` signal of a filter (https://example.org/f).');
  assertEquals(inline('a **b c** and `d*e*` 2**3'), [{ text: 'a ' }, { text: 'b c', bold: true }, { text: ' and ' }, { text: 'd*e*', code: true }, { text: ' 2**3' }]);
  // Lyrics keep their lines.
  assertEquals(markdownBlocks('Sun don rise\nI dey go\n\nChorus').blocks.length, 3);
});

Deno.test('Word: real headings, tables and code, without the marks', async () => {
  const r = await markdownFile('Filter', TEXT, 'docx');
  assert('bytes' in r);
  const xml = strFromU8(unzipSync(r.bytes)['word/document.xml']);
  assertEquals([(xml.match(/<w:tbl>/g) ?? []).length, (xml.match(/Heading1/g) ?? []).length], [1, 1]);
  assertStringIncludes(xml, 'Consolas');
  for (const mark of ['**', '|---', '```', '## ']) assert(!xml.includes(mark), mark);
});

Deno.test('PDF: letters of Hausa, Yoruba and engineering work; others are said, not lost', async () => {
  const r = await markdownFile('Rahoto na ɗakin gwaji', 'Ƙarfin wuta: 5 V, 10 kΩ, ±5%, ẹ̀rọ, π ≈ 3.14\n\n```\nµA ≤ 3 → ok\n```', 'pdf');
  assert('bytes' in r, JSON.stringify(r));
  assertEquals((await PDFDocument.load(r.bytes)).getPageCount(), 1);
  const no = await markdownFile('电路', '这是一个电路。', 'pdf');
  assert('problem' in no && no.problem.includes('Word file'));
  assert('bytes' in await markdownFile('电路', '这是一个电路。', 'docx'));
});

Deno.test('a very long report and empty text are no problem', async () => {
  const long = await markdownFile('Long', Array.from({ length: 200 }, (_, i) => `| a${i} | ${'word '.repeat(30)} |`).reduce((s, l) => `${s}${l}\n`, '| No. | Text |\n|---|---|\n'), 'pdf');
  assert('bytes' in long && (await PDFDocument.load(long.bytes)).getPageCount() > 5);
  assert('bytes' in await markdownFile('Empty', '', 'pdf'));
});
