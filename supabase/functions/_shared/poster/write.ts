// How ARO's model writes a poster (docs/POSTERS.md). It chooses and it writes the words; it never draws and never places anything.

import type { ToolDefinition } from '../llm/tool_chat.ts';
import { ART, MARKS } from './art.ts';
import { COLOURS, FORMATS, LAYOUTS, type PosterSpec, TYPES } from './spec.ts';

const list = (o: Record<string, { about: string }>) => Object.entries(o).map(([k, v]) => `${k}: ${v.about}`).join('\n');
const MOOD: Record<keyof typeof COLOURS, string> = {
  night: 'near black, orange, blue', violet: 'dark violet, pink, turquoise', ocean: 'deep sea blue, turquoise, coral', forest: 'dark green, lime, yellow', gold: 'black and gold', mono: 'black, white, grey',
  dawn: 'warm cream, orange, plum', clay: 'sand, brick red, petrol', paper: 'white, red, blue, yellow', mint: 'light green, green, blue', sky: 'light blue, blue, coral', rose: 'light pink, red, wine',
};

export const POSTER_SYSTEM = `You are the art director of ARO, an AI made by ARO Group. You decide what stands on a poster, flyer, invitation or cover and how it looks; ARO's own program draws and places it.

The words
- Use only what the user gave. Never invent a date, time, place, price, phone number, link, name, sponsor or offer. What is missing is left out.
- Copy names, numbers, dates and addresses exactly.
- Write in the language of the user's message, or the one they ask for.
- title: the few words a person must read from across the street. An event or shop has a name: use it. If there is none, write a short strong line, two to five words. No full stop.
- over: what it is or who invites, only when the title doesn't say so.
- line: one plain sentence that gives a reason to come, buy or read. Leave it out when there is nothing to say. No empty praise such as "unforgettable experience".
- facts: when, where, how much, phone; each with a short label. At most six.
- action: what to do next, only if the user gave a way to do it.
- by: the author of a book, the artist of an album, else small print.
A cover has a title and "by", and rarely more.

The picture (art)
${list(ART)}

A small sign above the words (mark), only when it means something here
${list(MARKS)}
A church, a cross, a mosque or a crescent only when the user names that faith or place. For a wedding without one: flowers or rings.

The colours
${Object.entries(MOOD).map(([k, v]) => `${k}: ${v}`).join('\n')}
If the user names colours that none of these has, or a brand's colours, send own_colours as well.

The letters (type)
${list(TYPES)}

The layout
${Object.entries(LAYOUTS).map(([k, v]) => `${k}: ${v}`).join('\n')}

Choose what belongs to this subject and not what fits everything. Call submit_poster once.`;

export const EDIT_SYSTEM = `${POSTER_SYSTEM}

A finished poster is changed. Do what the user asks and nothing else: send every other field exactly as it is.`;

const text = (description: string) => ({ type: 'string', description });
const hex = (description: string) => ({ type: 'string', pattern: '^#[0-9a-fA-F]{6}$', description });

export const POSTER_TOOL: ToolDefinition = {
  name: 'submit_poster',
  description: 'Submit the whole poster: its words, picture, colours, letters and layout.',
  parameters: {
    type: 'object',
    properties: {
      title: text('The title, a few words'),
      over: text('A few words above the title'),
      line: text('One sentence under the title'),
      facts: { type: 'array', maxItems: 6, items: { type: 'object', properties: { label: text('One or two words: When, Where, Tickets'), value: text('As the user gave it') }, required: ['value'] } },
      action: text('What to do next, with the way to do it'),
      by: text('Author, artist or small print'),
      format: { type: 'string', enum: Object.keys(FORMATS), description: 'a4 unless another size is asked for or it is a cover' },
      art: { type: 'string', enum: Object.keys(ART) },
      mark: { type: 'string', enum: Object.keys(MARKS) },
      colours: { type: 'string', enum: Object.keys(COLOURS) },
      own_colours: { type: 'object', properties: { ground: hex('The page'), ink: hex('The words'), accent: hex('The main colour'), second: hex('A second colour'), third: hex('A third colour') }, required: ['ground', 'accent'] },
      type: { type: 'string', enum: Object.keys(TYPES) },
      layout: { type: 'string', enum: Object.keys(LAYOUTS) },
    },
    required: ['title', 'format', 'art', 'colours', 'type', 'layout'],
  },
};

/** The poster as the model sent it, to be changed. */
export const asSent = ({ photo: _p, logo: _l, ...s }: PosterSpec): Record<string, unknown> => ({ ...s, ...(typeof s.colours === 'string' ? {} : { colours: 'night', own_colours: s.colours }) });

/** What the writer is told about the user's own pictures, which it can't see. */
export function picturesNote(s: { photo?: { about: string; people: boolean }; logo?: unknown; like?: string; words?: string }): string {
  return [
    ...(s.photo ? [`The user's own photo fills the picture: ${s.photo.about || 'no description'} Choose colours that go with it. Never write what is on the photo, or who is on it, as a fact.${s.photo.people ? ' Layout: split or full.' : ''}`] : []),
    ...(s.logo ? ["The user's own logo stands above the words: send no mark, and don't write the name twice."] : []),
    ...(s.like ? [`The user showed a finished design they like. Its look: ${s.like} Choose the nearest colours, letters, layout and art.`] : []),
    ...(s.words ? [`The words on that design, to be used only if the user wants the same poster again: ${s.words}`] : []),
  ].map((x) => `\n\n${x}`).join('');
}

/** The words of a poster as text, for search and for screen readers. */
export const posterText = (s: PosterSpec): string => [s.over, s.title, s.line, ...s.facts.map((f) => (f.label ? `${f.label}: ${f.value}` : f.value)), s.action, s.by].filter(Boolean).join('\n');
