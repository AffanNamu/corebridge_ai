// hand_over: an agent that meets work another Studio does better hands it on, with everything that Studio needs, so the
// user doesn't have to say it again (docs/SHARED_INTELLIGENCE.md). It only shows a button. The user reads the whole
// request before anything starts there, so nothing passes from one Studio to another behind their back.

import type { ToolDefinition } from './llm/tool_chat.ts';
import { hasSecret } from './secrets.ts';

/** Where the button is shown: ARO Code or the Workspace. */
export type From = 'code' | 'workspace';

interface Place { label: string; does: string }

/** `chat` is where ARO makes films, posters, documents and applications from words; the others are Studios of their own. */
export const PLACES = {
  chat: { label: 'Make it in the chat', does: 'videos and animations from a description, posters and flyers, presentations, spreadsheets and documents, explaining films, filling in applications' },
  image: { label: 'Make it in Image Studio', does: 'pictures from a description' },
  electronics: { label: 'Design it in Electronics Studio', does: 'circuits, circuit boards and digital chips, designed and tested with real tools' },
  music: { label: 'Write it in Music Studio', does: 'song lyrics with a release kit' },
  research: { label: 'Research it in Research Studio', does: 'a report from many web sources, with references' },
  '3d': { label: 'Make it in 3D Studio', does: 'a 3D model from photos of an object' },
  video: { label: 'Edit it in Video Studio', does: "editing the user's own video files: cuts, captions, lyric videos, shorts" },
  vision: { label: 'Look at it in ARO Vision', does: 'a real thing in front of the user, by photo or live camera: repair, measuring, checking' },
  practice: { label: 'Practise it live', does: 'practising a real conversation by voice: an interview, a pitch, a defence' },
  code: { label: 'Build it in ARO Code', does: 'software: apps, websites, scripts, in a repository' },
} as const satisfies Record<string, Place>;

export type PlaceId = keyof typeof PLACES;

/** A type, not an interface: events are sent as plain records. */
export type HandoverEvent = {
  type: 'studio';
  studio: PlaceId;
  label: string;
  /** Everything the Studio starts from, in the user's language. It is put in its box; nothing starts by itself. */
  task: string;
  /** Where it came from, for the line on the card. */
  from: From;
  text: string;
};

const MAX_TASK = 6_000;
const MIN_TASK = 12;

const placesFor = (from: From): PlaceId[] => (Object.keys(PLACES) as PlaceId[]).filter((id) => !(from === 'code' && id === 'code'));

export function handoverTool(from: From): ToolDefinition {
  const places = placesFor(from);
  return {
    name: 'hand_over',
    description: 'Hand work that you can\'t do here to the part of ARO that can: the user gets a button that opens it with your request in the box. ' +
      `Places: ${places.map((id) => `${id} (${PLACES[id].does})`).join('; ')}. ` +
      `Not for work that belongs ${from === 'code' ? 'in this repository, such as an image component, a video player or an icon drawn in code' : 'to the tools connected here'}, and not for questions: answer those yourself.`,
    parameters: {
      type: 'object',
      properties: {
        studio: { type: 'string', enum: places },
        request: {
          type: 'string', minLength: MIN_TASK, maxLength: MAX_TASK,
          description: 'The complete request, in the user\'s language, for someone who has not seen this conversation: the goal in the user\'s own words, the facts and ' +
            'decisions from here that matter for it (names, texts, colours, figures, links), what is finished already, and the form the result must have. ' +
            'Leave out everything else, above all passwords, keys and private data that the work doesn\'t need.',
        },
      },
      required: ['studio', 'request'],
      additionalProperties: false,
    },
  };
}

export const HANDOVER_PROMPT_LINE =
  'Other parts of ARO: when the user wants something that isn\'t your kind of work here (a video about their app, a poster, a circuit board, a report with sources), don\'t say that ' +
  'ARO can\'t do it and don\'t make a poor imitation. Call hand_over with a complete request, and tell the user in one sentence that the button takes it there and they don\'t have to explain it again. ' +
  'It has not started until they tap it, so never say it is being made. Then go on with the work here.';

/** Checks the hand-over. What the model is told, and the card for the user. */
export function handOver(from: From, args: Record<string, unknown>): { content: string; event?: HandoverEvent } {
  const studio = String(args.studio ?? '') as PlaceId;
  if (!placesFor(from).includes(studio)) return { content: `There is no place called "${studio}". Choose one of: ${placesFor(from).join(', ')}.` };
  const task = String(args.request ?? '').trim().slice(0, MAX_TASK);
  if (task.length < MIN_TASK) return { content: 'Write the complete request: the other Studio sees nothing else of this conversation.' };
  if (hasSecret(task)) return { content: 'Not shown: the request contains a key or token. Write it again without it.' };
  const { label } = PLACES[studio];
  return {
    content: `The user sees the button "${label}" with your request. Nothing has started: they decide. Say so in one sentence.`,
    event: { type: 'studio', studio, label, task, from, text: label },
  };
}

/** The page the user has open while asking the chat something from inside a Studio ("Ask ARO"), or null. */
export const placeOf = (raw: unknown): PlaceId | null => (typeof raw === 'string' && raw in PLACES && raw !== 'chat' ? raw as PlaceId : null);

const NAMES: Record<Exclude<PlaceId, 'chat'>, string> = {
  image: 'Image Studio', electronics: 'Electronics Studio', music: 'Music Studio', research: 'Research Studio', '3d': '3D Studio', video: 'Video Studio', vision: 'ARO Vision', practice: 'Live Practice', code: 'ARO Code',
};

export const placeBlock = (place: Exclude<PlaceId, 'chat'>): string =>
  `The user is asking from inside ${NAMES[place]} (${PLACES[place].does}); their work there stays open behind this conversation. "Here" and "this page" mean ${NAMES[place]}. ` +
  'You see only what they write, not the page: ask for what you need. The question can be about anything, so answer it as fully as anywhere else.';
