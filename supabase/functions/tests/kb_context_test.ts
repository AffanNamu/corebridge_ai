// Knowledge Base: contextual retrieval: every passage carries "Title › Section (part n of m)".

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as knowledge } from '../aro-knowledge/handler.ts';
import { chunkDocument, chunkText, embeddingText, headingOf, knowledgeBlock, knowledgeSources, retrieve, sectionOf } from '../_shared/knowledge.ts';
import { testDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const env = () => undefined;

Deno.test('headings are found in Markdown, numbered and plain documents', () => {
  assertEquals(headingOf('## Fertiliser'), { level: 2, text: 'Fertiliser' });
  assertEquals(headingOf('2.1 Soil Preparation'), { level: 2, text: '2.1 Soil Preparation' });
  assertEquals(headingOf('HARVEST TIME'), { level: 1, text: 'HARVEST TIME' });
  assertEquals(headingOf('Planting Season'), { level: 1, text: 'Planting Season' });
  for (const notHeading of ['Plant maize in May.', 'the soil', '- Planting Season', 'Note:', 'A sentence that goes on and on without any end in sight at all']) {
    assertEquals(headingOf(notHeading), null, notHeading);
  }
  assertEquals(headingOf('HARVEST', true), null, 'a Markdown document marks its own headings');
});

Deno.test('passages remember their section path; plain splitting is unchanged', () => {
  const doc = ['# Farm guide', '## Planting', 'Plant maize after the first heavy rains in May. '.repeat(8), '## Fertiliser', 'Use 25 kg of NPK per hectare. '.repeat(8),
    '### Organic options', 'Compost works well on small plots. '.repeat(8)].join('\n\n');
  const chunks = chunkDocument(doc, 'Kaduna farm guide', 400, 600, 50);
  const npk = chunks.find((c) => c.content.includes('NPK'))!;
  assertEquals(npk.section, 'Farm guide › Fertiliser');
  assertStringIncludes(npk.context, 'Kaduna farm guide › Farm guide › Fertiliser (part ');
  const compost = chunks.find((c) => c.content.includes('Compost'))!;
  assertEquals(compost.section, 'Farm guide › Fertiliser › Organic options');
  assertEquals(embeddingText(npk).split('\n')[0], npk.context);
  assert(chunks.every((c, i) => c.context.endsWith(`(part ${i + 1} of ${chunks.length})`)));
  // No headings: just the title and part number.
  const plain = chunkDocument('one paragraph.\n\nanother paragraph.', 'Notes');
  assertEquals(plain.map((c) => c.context), ['Notes (part 1 of 1)']);
  assertEquals(chunkText('one paragraph.\n\nanother paragraph.'), ['one paragraph.\n\nanother paragraph.']);
  assertEquals(sectionOf('Kaduna farm guide › Fertiliser (part 3 of 9)', 'Kaduna farm guide'), 'Fertiliser');
  assertEquals(sectionOf('Notes (part 1 of 1)', 'Notes'), '');
});

Deno.test({ name: 'search finds a passage through its document title and section, and cites the section', ...pg, fn: async () => {
  const db = await testDb();
  const text = ['## Planting', 'Plant maize after the first heavy rains in May. '.repeat(30), '## Fertiliser', 'Use 25 kg of NPK per hectare. '.repeat(30)].join('\n\n');
  const add = (body: unknown) => knowledge(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }), { verify: () => Promise.resolve({ uid: 'u1' }), db, env })
    .then((r) => r.json());
  const added = await add({ action: 'kb_add', title: 'Kaduna farm guide', text });
  assert(added.chunks >= 2);
  // "Kaduna" and "guide" are only in the context line, "NPK" only in the passage: all three match together.
  const found = await retrieve(db, 'u1', 'Kaduna guide NPK', { env });
  assertEquals(found.passages.length >= 1, true);
  const top = found.passages[0];
  assertStringIncludes(top.content, 'NPK');
  assertEquals(top.section, 'Fertiliser');
  assertStringIncludes(knowledgeBlock(found.passages, false), '"Kaduna farm guide" › Fertiliser (part');
  assertStringIncludes(knowledgeSources(found.passages, [top.label]), `Kaduna farm guide › Fertiliser (part ${top.part})`);
  // Answers quote the passage only, never the context line.
  assert(!top.content.includes('Kaduna farm guide'));
  // Passages stored without a context line (older ones) still get "Title (part n of m)".
  await db.rpc('aro_kb_add', { p_user: 'u2', p_title: 'Old notes', p_kind: 'text', p_chars: 10, p_chunks: [{ content: 'hello world' }] });
  assertEquals((await db.sql<{ context: string }>(`select context from aro_kb_chunks where user_id = 'u2'`))[0].context, 'Old notes (part 1 of 1)');
} });
