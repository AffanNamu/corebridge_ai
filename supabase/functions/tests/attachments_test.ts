// Chat attachments: the text of PDF, Office, OpenDocument, RTF, EPUB and HTML files (_shared/extract.ts), read by
// aro-knowledge's file_read action. The files in fixtures/files were made with python-docx, python-pptx, openpyxl,
// reportlab, LibreOffice and pandoc, and hold Hausa and accented letters.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { extract, kindFor, storedKind, unsupportedReason } from '../_shared/extract.ts';
import { handleRequest as knowledge, MAX_ATTACH_CHARS } from '../aro-knowledge/handler.ts';

const dir = new URL('./fixtures/files/', import.meta.url);
const file = (name: string) => Deno.readFileSync(new URL(name, dir));
const read = (name: string) => extract(kindFor(name)!, file(name));
const LINE = 'Ƙofar Mata market in Kano — café prices from 12 €, naïve résumé.';
const san = { sanitizeResources: false, sanitizeOps: false };

Deno.test({ name: 'attachments: PDF text from every page, and a scan says it has no text', ...san, fn: async () => {
  const text = await read('sample.pdf');
  for (const s of ['Invoice 2041 for Kora', 'Total due: $49.00', LINE, 'Page two: thank you for your order.']) assertStringIncludes(text, s);
  const err = await read('scan.pdf').then(() => '', (e) => (e as Error).message);
  assertStringIncludes(err, 'no text layer');
} });

Deno.test('attachments: Word and OpenDocument text keep table rows', async () => {
  for (const name of ['sample.docx', 'sample.odt', 'sample.rtf']) {
    const text = await read(name);
    assertStringIncludes(text, 'Lens Kit costs $49 and ships in 2 days.', name);
    assertStringIncludes(text, LINE, name);
    assertStringIncludes(text, 'Plan\tPrice\nPro\t$99', name);
  }
});

Deno.test('attachments: slides in show order with their notes (PowerPoint and OpenDocument)', async () => {
  for (const name of ['sample.pptx', 'sample.odp']) {
    const text = await read(name);
    assert(text.startsWith('Slide 1\nQuarterly review\nRevenue grew 18%\nNew market: Kano'), name);
    assertStringIncludes(text, 'Notes: Mention the Ƙofar Mata store.', name);
    assertStringIncludes(text, 'Slide 2\nNext steps', name);
    assertStringIncludes(text, 'Slide 11\nExtra slide 11', name);
    assert(!text.includes('<number>'), name);
  }
  // A slide moved to the front comes first, although its file is still slide11.xml.
  assert((await read('moved.pptx')).startsWith('Slide 1\nExtra slide 11\n\nSlide 2\nQuarterly review'));
});

Deno.test('attachments: spreadsheets as rows per sheet, with calculated values', async () => {
  for (const name of ['office.xlsx', 'sample.ods']) {
    const text = await read(name);
    assertStringIncludes(text, 'Sheet: Sales\nProduct\tUnits\tPrice', name);
    assertStringIncludes(text, 'Lens Kit\t120\t49', name);
    assertStringIncludes(text, '5880', name);
    assertStringIncludes(text, `Sheet: Notes\n${LINE}`, name);
  }
  // A formula with no saved result is left blank, never shown as the formula.
  assert(!(await read('sample.xlsx')).includes('B2*C2'));
});

Deno.test('attachments: EPUB chapters in order and HTML without scripts', async () => {
  const book = await read('sample.epub');
  assert(book.indexOf('Chapter one') < book.indexOf('Chapter two'));
  assertStringIncludes(book, 'The market at Ƙofar Mata opens early.');
  assertEquals(await read('page.html'), 'Opening hours\nMon–Fri 9 am\nKano & Abuja');
});

Deno.test('attachments: types, old Office files and stored kinds', () => {
  assertEquals(['a.PDF', 'b.docx', 'c.pptx', 'd.xlsx', 'e.ods', 'f.rtf', 'g.epub', 'h.html', 'i.py', 'j.srt'].map(kindFor),
    ['pdf', 'docx', 'pptx', 'xlsx', 'ods', 'rtf', 'epub', 'html', 'code', 'text']);
  assertEquals(kindFor('sample.doc'), null);
  assertStringIncludes(unsupportedReason('sample.doc'), 'Save it as .docx or PDF');
  assertStringIncludes(unsupportedReason('deck.ppt'), '.pptx');
  assertEquals(kindFor('song.mp3'), null);
  assertEquals([storedKind('pptx'), storedKind('pdf')], ['text', 'pdf']);
});

const b64 = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};
const call = (body: unknown, uid: string | null = 'u1') =>
  knowledge(new Request('http://localhost/aro-knowledge', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }), {
    verify: () => Promise.resolve(uid ? { uid } : null), db: null,
  } as any);

Deno.test({ name: 'attachments: file_read returns the text without a database, and says why it cannot', ...san, fn: async () => {
  const ok = await call({ action: 'file_read', filename: 'sample.docx', data: b64(file('sample.docx')) });
  assertEquals(ok.status, 200);
  const got = await ok.json();
  assertEquals([got.name, got.kind, got.truncated], ['sample.docx', 'docx', false]);
  assertStringIncludes(got.text, LINE);

  const old = await call({ action: 'file_read', filename: 'sample.doc', data: b64(file('sample.doc')) });
  assertEquals(old.status, 415);
  assertStringIncludes((await old.json()).error, 'Save it as .docx');
  const scan = await call({ action: 'file_read', filename: 'scan.pdf', data: b64(file('scan.pdf')) });
  assertEquals(scan.status, 422);
  assertEquals((await call({ action: 'file_read', filename: 'x.txt', data: btoa('a'.repeat(11 * 1024 * 1024)) })).status, 413);
  assertEquals((await call({ action: 'file_read', filename: 'x.txt' })).status, 400);
  assertEquals((await call({ action: 'file_read', filename: 'x.txt', data: btoa('hi') }, null)).status, 401);

  // A very long file is cut to what fits in a message, and says so.
  const long = await (await call({ action: 'file_read', filename: 'long.txt', data: btoa('word '.repeat(60_000)) })).json();
  assertEquals([long.truncated, long.text.length, long.chars], [true, MAX_ATTACH_CHARS, 299_999]);
} });
