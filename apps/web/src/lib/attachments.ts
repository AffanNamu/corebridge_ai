/** Files, long pastes and pictures attached to an ARO Code message (like the chat). */

export interface TextAttachment { name: string; text: string }
export interface ImageAttachment { name: string; mimeType: string; data: string /* base64 */ }

export const PASTED = 'Pasted text';
export const PASTE_CHARS = 300;
export const PASTE_LINES = 8;
export const MAX_IMAGES = 4;
export const MAX_FILE_CHARS = 50_000;
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
export const MAX_MESSAGE_CHARS = 60_000;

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
  for (const f of files) parts.push(`Attached file: ${f.name}\n\`\`\`${fenceLanguage(f.name)}\n${f.text.replaceAll('```', '`​``')}\n\`\`\``);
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

/** Reads a picked or pasted file: a picture, a text file, or why it can't be attached. */
export async function readAttachment(file: File): Promise<{ image: ImageAttachment } | { file: TextAttachment } | { error: string }> {
  if (isImageFile(file)) {
    if (file.size > MAX_IMAGE_BYTES) return { error: `"${file.name}" is too large (3 MB at most).` };
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    const mimeType = file.type || (/\.png$/i.test(file.name) ? 'image/png' : /\.webp$/i.test(file.name) ? 'image/webp' : /\.gif$/i.test(file.name) ? 'image/gif' : 'image/jpeg');
    return { image: { name: file.name || 'picture', mimeType, data: btoa(binary) } };
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    return { error: `"${file.name}" isn't a text file. Attach code, text or a picture.` };
  }
  if (text.length > MAX_FILE_CHARS) return { error: `"${file.name}" is too long (about 50k characters at most). Attach the part that matters.` };
  return { file: { name: file.name, text: text.trim() } };
}
