/** Files, documents, long pastes and pictures attached to a chat or ARO Code message. */

import { callFn } from './api';

export interface TextAttachment { name: string; text: string; /** Only the first part of a long document. */ truncated?: boolean }
export interface ImageAttachment { name: string; mimeType: string; data: string /* base64 */ }

export const PASTED = 'Pasted text';
export const PASTE_CHARS = 300;
export const PASTE_LINES = 8;
export const MAX_IMAGES = 4;
export const MAX_FILE_CHARS = 50_000;
export const MAX_IMAGE_BYTES = 25 * 1024 * 1024;
/** Pictures are sent at most this wide or tall (the same as the app). */
export const MAX_IMAGE_SIDE = 1568;
export const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif';
export const MAX_MESSAGE_CHARS = 60_000;
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
/** Characters of document text one chat message carries (the chat server takes about 400k for a whole conversation). */
export const MAX_CHAT_DOCUMENT_CHARS = 200_000;

/** Documents the server reads to text (aro-knowledge file_read). Old Office formats get a "save it as…" answer there. */
export const DOCUMENT_EXTENSIONS = ['pdf', 'docx', 'pptx', 'xlsx', 'odt', 'ods', 'odp', 'rtf', 'epub', 'doc', 'xls', 'ppt'];
/** Text and code files read in the browser. */
export const TEXT_EXTENSIONS = ['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'yaml', 'yml', 'xml', 'html', 'htm', 'log', 'ts', 'tsx', 'js', 'jsx', 'py', 'dart', 'sql', 'go', 'rs', 'kt', 'swift', 'java', 'rb', 'php', 'sh', 'toml', 'c', 'cpp', 'h', 'cs', 'css'];
/** For a file input's accept attribute. */
export const DOCUMENT_ACCEPT = ['text/*', ...DOCUMENT_EXTENSIONS, ...TEXT_EXTENSIONS].map((e) => (e.includes('/') ? e : `.${e}`)).join(',');

const extensionOf = (name: string) => (name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '');
export const isDocumentFile = (f: File) => DOCUMENT_EXTENSIONS.includes(extensionOf(f.name));

const KNOWN = new Set(['dart', 'ts', 'tsx', 'js', 'jsx', 'py', 'json', 'yaml', 'yml', 'md', 'sql', 'html', 'css', 'go', 'rs', 'kt', 'swift', 'java', 'rb', 'php', 'sh', 'toml', 'xml', 'c', 'cpp', 'h', 'cs']);

export const lineCount = (text: string) => text.split('\n').length;

export function fenceLanguage(name: string): string {
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  return KNOWN.has(ext) ? ext : 'text';
}

export function isLongPaste(text: string): boolean {
  return text.length >= PASTE_CHARS || lineCount(text) > PASTE_LINES;
}

/** Folds the attachments into one message, plus a short line for the user's bubble. */
export function composeOutgoing(typed: string, files: TextAttachment[], images: ImageAttachment[]) {
  const t = typed.trim();
  const parts = t ? [t] : [];
  for (const f of files) parts.push(`Attached file: ${f.name}\n\`\`\`${fenceLanguage(f.name)}\n${f.text.replaceAll('```', '`​``')}${f.truncated ? `\n${CUT_NOTE}` : ''}\n\`\`\``);
  const labels = [
    ...files.map((f) => (f.name === PASTED ? `${PASTED} (${lineCount(f.text)} lines)` : f.name)),
    ...(images.length ? [images.length === 1 ? '1 picture' : `${images.length} pictures`] : []),
  ];
  let text = parts.join('\n\n');
  if (!text && images.length) text = `Look at the attached ${images.length === 1 ? 'picture' : 'pictures'}.`;
  return {
    text,
    typed: t,
    images: images.map((i) => ({ mimeType: i.mimeType, data: i.data })),
    summary: labels.length ? labels.join(' · ') : undefined,
  };
}

export const isImageFile = (f: File) => /^image\/(png|jpeg|webp|gif)$/.test(f.type) || /\.(png|jpe?g|webp|gif)$/i.test(f.name);

const CUT_NOTE = '[Only the first part of this file is included: it is very long.]';

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** Reads a PDF, Word, Excel, PowerPoint, OpenDocument, RTF or EPUB file to text on the server, cut to `maxChars`. */
export async function readDocument(file: File, maxChars: number): Promise<{ file: TextAttachment } | { error: string }> {
  if (file.size > MAX_DOCUMENT_BYTES) return { error: `"${file.name}" is too large: files can be up to 10 MB.` };
  try {
    const got = await callFn<{ text: string; truncated: boolean }>('aro-knowledge', 'file_read', { filename: file.name, data: toBase64(new Uint8Array(await file.arrayBuffer())) });
    const text = (got.text ?? '').trim();
    if (!text) return { error: `"${file.name}" has no text in it.` };
    const cut = text.length > maxChars;
    return { file: { name: file.name, text: cut ? text.slice(0, maxChars) : text, truncated: cut || got.truncated } };
  } catch (err) {
    return { error: err instanceof Error ? err.message : `"${file.name}" could not be read.` };
  }
}

const toBlob = (c: HTMLCanvasElement, type: string, quality?: number) => new Promise<Blob | null>((done) => c.toBlob(done, type, quality));

/** Draws a picture afresh: upright, small enough to send, and without the place and camera data photos carry. */
async function readPicture(file: File): Promise<{ image: ImageAttachment } | { error: string }> {
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const pen = canvas.getContext('2d')!;
    pen.imageSmoothingQuality = 'high';
    pen.fillStyle = '#fff'; // behind transparent parts
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    // Screenshots stay PNG, so small text stays sharp; photos and very large ones go as JPEG.
    const png = /png/i.test(file.type) ? await toBlob(canvas, 'image/png') : null;
    const blob = png && png.size <= 1_500_000 ? png : await toBlob(canvas, 'image/jpeg', 0.88);
    if (!blob) throw new Error('empty');
    return { image: { name: file.name || 'picture', mimeType: blob.type, data: toBase64(new Uint8Array(await blob.arrayBuffer())) } };
  } catch {
    return { error: `"${file.name}" could not be opened. It may be damaged; try another copy.` };
  }
}

/** Reads a picked or pasted file: a picture, a document, a text file, or why it can't be attached. */
export async function readAttachment(file: File, maxChars = MAX_FILE_CHARS): Promise<{ image: ImageAttachment } | { file: TextAttachment } | { error: string }> {
  if (isImageFile(file)) {
    if (file.size > MAX_IMAGE_BYTES) return { error: `"${file.name}" is too large (25 MB at most).` };
    return await readPicture(file);
  }
  if (/^image\//.test(file.type) || /\.(heic|heif|tiff?|bmp|avif)$/i.test(file.name)) return { error: `"${file.name}" is a kind of picture ARO can't open. Save it as JPEG or PNG and attach that.` };
  if (isDocumentFile(file)) return readDocument(file, maxChars);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    return { error: `"${file.name}" can't be read as text. Attach a document (PDF, Word, Excel, PowerPoint…), code, text or a picture.` };
  }
  text = text.trim();
  if (!text) return { error: `"${file.name}" is empty.` };
  if (text.length > maxChars) return { file: { name: file.name, text: text.slice(0, maxChars), truncated: true } };
  return { file: { name: file.name, text } };
}

/** A document as a chat message carries it: a "document" block whose first line is the file name (the app shows it as a card). */
export function documentBlock(f: TextAttachment): string {
  return `\`\`\`document\n${f.name}\n${f.text.replaceAll('```', '``\u200b`')}${f.truncated ? `\n${CUT_NOTE}` : ''}\n\`\`\``;
}

/** Splits a chat message into what was typed and the documents it carries (for the user's bubble). */
export function splitDocuments(content: string): { text: string; documents: { name: string; text: string }[] } {
  const documents: { name: string; text: string }[] = [];
  const text = content.replace(/```document\n([^\n]*)\n([\s\S]*?)\n```/g, (_, name: string, body: string) => {
    documents.push({ name: name.trim() || 'Document', text: body });
    return '';
  }).trim();
  return { text, documents };
}
