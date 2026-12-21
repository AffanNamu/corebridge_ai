// Picture reader: when the chosen model can't see pictures, another model on the same key (a free one for a free
// model) reads each picture into words first, and the chosen model answers from that description.

import { streamChat } from './chat_stream.ts';
import { type ChatMessage, type Endpoint, type ImagePart, ProviderError, textOf } from './types.ts';

/** Pictures read per message; more than this are named but not read. */
export const MAX_PICTURES_READ = 4;

export const PICTURE_PROMPT = 'You read a picture for another assistant that cannot see it. That assistant will answer the ' +
  "user's message using only what you write, so be complete and exact. Write, in plain text and without a preamble:\n" +
  '1. What the picture is (a photo, a screenshot of an app or website, a document, a chart, a drawing...).\n' +
  '2. Every piece of text in it, copied exactly and in reading order (keep the original language; mark unreadable parts [unclear]).\n' +
  '3. The important things in it: objects, layout, colours, numbers, chart values, error messages, buttons.\n' +
  "4. People: what they are doing and wearing. Never guess who a person is, their age, ethnicity or anything else personal.\n" +
  'Do not answer the user yourself, and say only what is really in the picture.';

export interface PicturesRead {
  messages: ChatMessage[];
  /** The model that read the pictures. */
  reader: Endpoint;
  /** How many pictures were read. */
  read: number;
}

/** True when any message carries a picture. */
export function hasPictures(messages: ChatMessage[]): boolean {
  return messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image'));
}

/**
 * Reads the pictures in the last user message with the first reader that answers, and returns the conversation with
 * every picture replaced by words (pictures in earlier messages become a short note). Throws the first reader's error
 * when none of them can read the first picture.
 */
export async function readPictures(
  messages: ChatMessage[],
  readers: Endpoint[],
  chosenModel: string,
  options: { fetchImpl?: typeof fetch; maxPictures?: number } = {},
): Promise<PicturesRead> {
  const max = options.maxPictures ?? MAX_PICTURES_READ;
  const lastUser = messages.map((m) => m.role).lastIndexOf('user');
  const last = messages[lastUser];
  const pictures = last && Array.isArray(last.content) ? last.content.filter((p): p is ImagePart => p.type === 'image') : [];
  const question = last ? textOf(last.content).slice(0, 2000) : '';

  let queue = readers.slice();
  let firstError: unknown;
  const descriptions: string[] = [];
  for (const picture of pictures.slice(0, max)) {
    let text: string | undefined;
    while (queue.length && text === undefined) {
      const reader = queue[0]!;
      try {
        text = await describe(reader, picture, question, options.fetchImpl);
      } catch (err) {
        firstError ??= err;
        console.warn(`picture reader ${reader.model} failed: ${(err as Error).message}`);
        queue = queue.slice(1);
      }
    }
    if (text === undefined) break;
    descriptions.push(text);
  }
  if (pictures.length && !descriptions.length) {
    throw firstError ?? new ProviderError(`"${chosenModel}" can't read pictures, and no model could read this one for it.`, 502, false);
  }
  const reader = queue[0] ?? readers[0]!;

  const out = messages.map((m, i): ChatMessage => {
    if (!Array.isArray(m.content) || !m.content.some((p) => p.type === 'image')) return m;
    let n = 0;
    const parts = m.content.map((p) => {
      if (p.type === 'text') return p.text;
      n++;
      if (i !== lastUser) return '[A picture the user sent earlier]';
      const said = descriptions[n - 1];
      return said === undefined
        ? `[Picture ${n}: not read; only the first ${max} pictures of a message are read]`
        : `[Picture ${n}, read for you by ${reader.model} because ${chosenModel} can't see pictures]\n${said}`;
    });
    return { role: m.role, content: parts.join('\n\n') };
  });
  return { messages: out, reader, read: descriptions.length };
}

async function describe(reader: Endpoint, picture: ImagePart, question: string, fetchImpl?: typeof fetch): Promise<string> {
  let text = '';
  const messages: ChatMessage[] = [
    { role: 'system', content: PICTURE_PROMPT },
    { role: 'user', content: [{ type: 'text', text: question ? `The user's message with this picture: ${question}` : 'The user sent this picture.' }, picture] },
  ];
  for await (const event of streamChat(reader, messages, { fetchImpl, maxTokens: 1500 })) {
    if (event.type === 'content') text += event.text;
  }
  text = text.trim();
  if (!text) throw new ProviderError(`${reader.model} returned nothing for the picture.`, 502, true);
  return text;
}
