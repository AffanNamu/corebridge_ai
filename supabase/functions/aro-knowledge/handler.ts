// aro-knowledge: the user's Knowledge Base and long-term memory.
//
// POST JSON { action, ... }:
//   kb_add      { title, text } or { filename, data (base64) }  → { id, chunks, embedded }
//   file_read   { filename, data (base64) } → { name, kind, text, chars, truncated }: a chat attachment's text, not stored
//   kb_list                                                     → { documents: [...] }
//   kb_delete   { id }
//   kb_search   { query }                                       → { passages: [...] }  (what chat would use)
//   memory_list                                                 → { enabled, memories: [...] }
//   memory_set  { enabled }
//   memory_add  { content }        (manual entry)
//   memory_delete { id } | memory_clear
//   parts_find  { query, offset? }                              → { match, whole, more, parts }  (ARO's parts library, the same for everyone)
//   part_get    { id }                                          → { part }  (with its pins)
//
// Everything is scoped to the signed-in user; the database functions are
// service_role only.

import type { Db } from '../_shared/db.ts';
import { dbFromEnv } from '../_shared/db.ts';
import { type DocKind, extract, kindFor, storedKind, unsupportedReason } from '../_shared/extract.ts';
import type { VerifiedUser } from '../_shared/firebase-auth.ts';
import { CORS_HEADERS, errorResponse, jsonResponse } from '../_shared/http.ts';
import { chunkDocument, embeddingText, embedTexts, retrieve } from '../_shared/knowledge.ts';
import { kindOf } from '../_shared/memory.ts';
import { findParts, type Part, partNames, searchParts } from '../_shared/parts/find.ts';
import { presentAddress } from '../_shared/parts/sheet.ts';

export interface KnowledgeDeps {
  verify: (req: Request) => Promise<VerifiedUser | null>;
  env?: (name: string) => string | undefined;
  fetchImpl?: typeof fetch;
  db?: Db | null;
}

const MAX_TEXT_CHARS = 2_000_000;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** How much of an attached file goes into a chat message (about 30,000 words); the rest is cut with a note. */
export const MAX_ATTACH_CHARS = 200_000;
const UNSUPPORTED = 'This file type can\'t be read. Attach a PDF, Word, PowerPoint, Excel, OpenDocument, RTF, EPUB, text, CSV, JSON or code file.';

/** The text of an uploaded file, or a user-facing error with its HTTP status. */
async function readUpload(body: any): Promise<{ name: string; kind: DocKind; text: string } | { error: string; status: number }> {
  const name = typeof body.filename === 'string' ? body.filename.trim().slice(0, 200) : '';
  if (typeof body.data !== 'string' || !name) return { error: 'Send a file as filename + data (base64).', status: 400 };
  const kind = kindFor(name);
  if (!kind) return { error: unsupportedReason(name) || UNSUPPORTED, status: 415 };
  // base64 is 4 characters for every 3 bytes: refuse an oversized file before decoding it.
  if (body.data.length > Math.ceil(MAX_FILE_BYTES / 3) * 4 + 4) return { error: 'Files can be up to 10 MB.', status: 413 };
  let bytes: Uint8Array;
  try {
    bytes = fromBase64(body.data);
  } catch {
    return { error: 'The file did not arrive whole. Try attaching it again.', status: 400 };
  }
  if (bytes.length > MAX_FILE_BYTES) return { error: 'Files can be up to 10 MB.', status: 413 };
  try {
    const text = (await extract(kind, bytes)).replace(/\r\n?/g, '\n').trim();
    if (!text) return { error: `"${name}" has no text in it.`, status: 422 };
    return { name, kind, text };
  } catch (err) {
    return { error: (err as Error).message, status: 422 };
  }
}
const PARTS_PAGE = 10;
/** A part for a list. Only web addresses leave here as links. */
const listed = (p: Part) => ({ id: p.id, name: p.name, about: p.about, package: p.package, pin_count: p.pin_count, sheet: /^https?:\/\//i.test(p.sheet) ? presentAddress(p.sheet) : '' });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function fromBase64(data: string): Uint8Array {
  const bin = atob(data.replace(/^data:[^,]*,/, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function handleRequest(req: Request, deps: KnowledgeDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS });
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);
  const user = await deps.verify(req);
  if (!user) return errorResponse('Unauthorized', 401);
  let body: any;
  try {
    body = await req.json();
  } catch {
    return errorResponse('Invalid JSON body', 400);
  }
  // Reading a chat attachment needs no database: the text goes back to the app and into the message.
  if (body?.action === 'file_read') {
    const got = await readUpload(body);
    if ('error' in got) return errorResponse(got.error, got.status);
    const truncated = got.text.length > MAX_ATTACH_CHARS;
    return jsonResponse({ name: got.name, kind: got.kind, text: truncated ? got.text.slice(0, MAX_ATTACH_CHARS) : got.text, chars: got.text.length, truncated });
  }
  const env = deps.env ?? ((name: string) => Deno.env.get(name));
  const db = deps.db === undefined ? dbFromEnv(env) : deps.db;
  if (!db) return errorResponse("The Knowledge Base isn't set up on the server yet.", 503);
  const uid = user.uid;

  try {
    switch (body?.action) {
      case 'kb_add': {
        let text: string;
        let kind: DocKind;
        let title = typeof body.title === 'string' ? body.title.trim() : '';
        if (typeof body.data === 'string') {
          const got = await readUpload(body);
          if ('error' in got) return errorResponse(got.error, got.status === 415 ? 400 : got.status);
          text = got.text;
          kind = storedKind(got.kind);
          title ||= got.name.replace(/\.[^.]+$/, '');
        } else if (typeof body.text === 'string') {
          text = body.text;
          kind = 'text';
        } else {
          return errorResponse('Send text, or a file as filename + data (base64).', 400);
        }
        if (text.length > MAX_TEXT_CHARS) return errorResponse('This document is too long (max 2 million characters).', 413);
        title = (title || text.trim().split('\n')[0].replace(/^#+\s*/, '')).slice(0, 200) || 'Untitled';
        const chunks = chunkDocument(text, title);
        if (!chunks.length) return errorResponse('The document has no text.', 422);
        // Each passage is embedded with its context line, so it is found together with its document and section.
        const vectors = await embedTexts(chunks.map(embeddingText), { env, fetchImpl: deps.fetchImpl });
        const result = await db.rpc<{ id?: string; chunks?: number; embedded?: boolean; error?: string }>('aro_kb_add', {
          p_user: uid, p_title: title, p_kind: kind, p_chars: text.length,
          p_chunks: chunks.map(({ content, context }, i) => (vectors ? { content, context, embedding: JSON.stringify(vectors[i]) } : { content, context })),
        });
        if (result?.error) return errorResponse(result.error, 409);
        return jsonResponse({ ...result, title });
      }
      case 'kb_list':
        return jsonResponse({ documents: await db.rpc('aro_kb_list', { p_user: uid }) });
      case 'kb_delete':
        if (!UUID.test(body.id ?? '')) return errorResponse('Invalid document id', 400);
        return jsonResponse({ deleted: await db.rpc('aro_kb_delete', { p_user: uid, p_doc: body.id }) });
      case 'kb_search': {
        const query = typeof body.query === 'string' ? body.query.trim().slice(0, 2_000) : '';
        if (!query) return errorResponse('Send a query', 400);
        const found = await retrieve(db, uid, query, { env, fetchImpl: deps.fetchImpl });
        return jsonResponse({ documents: found.documents, passages: found.passages });
      }
      case 'memory_list':
        return jsonResponse(await db.rpc('aro_memory_list', { p_user: uid }));
      case 'memory_set':
        if (typeof body.enabled !== 'boolean') return errorResponse('enabled must be true or false', 400);
        return jsonResponse({ enabled: await db.rpc('aro_memory_set_enabled', { p_user: uid, p_enabled: body.enabled }) });
      case 'memory_add': {
        const content = typeof body.content === 'string' ? body.content.trim() : '';
        if (content.length < 3 || content.length > 300) return errorResponse('A memory is 3 to 300 characters.', 400);
        const r = await db.rpc<{ saved: boolean; reason?: string }>('aro_memory_add', { p_user: uid, p_kind: kindOf(content), p_content: content, p_source: 'manual' });
        if (!r?.saved && r?.reason === 'disabled') return errorResponse('Turn memory on first.', 409);
        return jsonResponse(r);
      }
      case 'memory_delete':
        if (!UUID.test(body.id ?? '')) return errorResponse('Invalid memory id', 400);
        return jsonResponse({ deleted: await db.rpc('aro_memory_delete', { p_user: uid, p_id: body.id }) });
      case 'memory_clear':
        return jsonResponse({ deleted: await db.rpc('aro_memory_clear', { p_user: uid }) });
      case 'parts_find': {
        const query = typeof body.query === 'string' ? body.query.trim().slice(0, 200) : '';
        const offset = Number.isInteger(body.offset) ? Math.min(Math.max(body.offset, 0), 500) : 0;
        if (query.length < 2) return errorResponse('Type a part number, or what the part does.', 400);
        // A part number alone, however it is written; anything else is a search by what the part does.
        const names = partNames(query, 2);
        if (!offset && names.length === 1 && query.replace(names[0], '').trim().length < 2) {
          const [f] = await findParts(db, names, 12);
          if (f && f.match !== 'none') return jsonResponse({ match: f.match, whole: true, more: false, parts: f.parts.map((p) => listed(p)) });
        }
        const { whole, parts } = await searchParts(db, query, { limit: PARTS_PAGE + 1, offset });
        return jsonResponse({ match: 'search', whole, more: parts.length > PARTS_PAGE, parts: parts.slice(0, PARTS_PAGE).map((p) => listed(p)) });
      }
      case 'part_get': {
        if (!Number.isInteger(body.id) || body.id < 1 || body.id > 2_000_000_000) return errorResponse('Invalid part id', 400);
        const part = await db.rpc<Part | null>('aro_part_get', { p_id: body.id });
        return part ? jsonResponse({ part: { ...listed(part), pins: part.pins ?? [] } }) : errorResponse('This part is no longer in the library.', 404);
      }
      default:
        return errorResponse('Unknown action', 400);
    }
  } catch (err) {
    console.error('aro-knowledge:', err);
    return errorResponse('Something went wrong. Try again shortly.', 502);
  }
}
