// Photo edits in chat (docs/ARO_IMAGE.md): does a message ask to change a picture, and which picture does it mean?
// The words decide here, before any model is asked. What may be done to a photo is decided later (image_safety.ts).

const NOUN = String.raw`(?:photo(?:graph)?|picture|image|pic|selfie|portrait|snapshot)s?`;
/** "this photo", "my old picture", "the last image". */
const THE_PHOTO = String.raw`\b(?:this|that|these|the|my|our|his|her)\s+(?:[\w-]+\s+){0,2}?${NOUN}\b`;
const DECADE = String.raw`(?:19|20)\d0['’]?s|[2-9]0['’]?s`;
const LOOK = String.raw`(?:style|look|vibes?|feel|effect|filter|aesthetic)`;
/** Looks and qualities only a picture has. */
const VISUAL_WORDS = String.raw`(?:${DECADE}|vintage|retro|old[- ]school|black (?:and|&) white|sepia|cinematic|cartoon|anime|watercolou?r|sketch|painting|polaroid|film grain|hd|4k|brighter|darker|sharper|clearer|less blurry|colou?rful|beautiful|handsome|pretty|professional headshot)`;
/** Things in a photo people ask to change. */
const THINGS = String.raw`(?:background|sky|lighting|lights?|shadows?|glare|reflections?|colou?rs?|scratches|wrinkles|pimples|acne|spots|blemishes|skin|face|smile|eyes|teeth|make-?up|hair|beard|hat|cap|glasses|sunglasses|shirt|t-shirt|dress|suit|jacket|coat|tie|shoes|clothes|clothing|outfit|man|woman|person|people|guy|lady|boy|girl|crowd|car|tree|wall|dog|cat)`;

const EDIT = [
  String.raw`\b(edit|change|turn|make|put|add|remove|replace|restyle|transform|retouch|enhance|redraw|repaint|swap|colou?ri[sz]e|restore|blur|erase)\b[^.?!\n]{0,60}\b(this|it|the (photo|picture|image|pic|background|sky|colou?rs?)|my (photo|picture|image|pic)|background|into a (painting|drawing|cartoon|sketch|watercolou?r|poster)|look like)\b`,
  // Verbs that also fit code or text ("improve this", "fix this") need the photo named.
  String.raw`\b(improve|fix|clean up|clean|correct|perfect|polish|crop|adjust|modify|redo|brush up|touch up|upgrade)\b[^.?!\n]{0,40}${THE_PHOTO}`,
  // Verbs only a picture takes.
  String.raw`\b(beautify|sharpen|brighten|darken|lighten|unblur|de-?blur|de-?noise|upscale|retouch|photoshop|airbrush|recolou?r)\b`,
  String.raw`\b(draw|paint|sketch)\s+(this|it|me|him|her|us|them)\b`,
  String.raw`\b(give|make|add|apply|use|put|want|need|try)\b[^.?!\n]{0,60}\b${LOOK}\b`,
  String.raw`\b(change|make|turn|put|remove|delete|erase|replace|swap|add|take out|get rid of|whiten|smooth(?: out)?)\b[^.?!\n]{0,50}\b${THINGS}\b`,
  String.raw`\b(make|turn|put|dress|show)\s+(me|him|her|us|them)\s+(look|appear|in|into|on|at|as|wear(?:ing)?)\b`,
  // Just the look: "90s style please", "old film look", "black and white".
  String.raw`^\W*(?:[\w'’&-]+\s+){1,5}${LOOK}(?:\s+please)?\W*$`,
  String.raw`^\W*(?:(?:now|please|in|a|like|the)\s+){0,3}${VISUAL_WORDS}(?:\s+please)?\W*$`,
].map((p) => new RegExp(p, 'i'));

/** Questions, and work on what a picture says (its words, a table, a sum) rather than on the picture. */
const NOT_EDIT = [
  /^\s*(?:please\s+|(?:can|could|would) you\s+(?:please\s+)?|i want you to\s+)?(describe|explain|tell|read|translate|transcribe|summari[sz]e|extract|count|list|identify|analy[sz]e|compare|calculate|solve|answer|check|see)\b/i,
  /\b(into|to|as|in)\s+(an?\s+|plain\s+|the\s+|some\s+)?(text|table|list|csv|json|markdown|paragraphs?|notes?|words|excel|pdf|recipe|poem|song|bullet)\b/i,
  /\b(summary|summari[sz]e|translation|transcript\w*|transcribe|homework|equation|error|bug|function|e-?mail)\b/i,
  /\badd\b[^.?!\n]{0,30}\bup\b/i,
];

/** Does the text ask to change a picture that is at hand? */
export function asksPhotoEdit(text: string): boolean {
  return !NOT_EDIT.some((re) => re.test(text)) && EDIT.some((re) => re.test(text));
}

const NAMES_PHOTO = new RegExp(THE_PHOTO, 'i');
/** "this photo" and "my photo" mean one the user has; "the picture" may be one still to be made. */
const OWN_PHOTO = new RegExp(String.raw`\b(?:this|that|these|my|our)\s+(?:[\w-]+\s+){0,2}?${NOUN}\b(?!\s+(?:of|for|with)\b)`, 'i');
const VISUAL = new RegExp(String.raw`\b(?:${VISUAL_WORDS}|${LOOK}|${THINGS}|look like|enhance|beautify|sharpen|brighten|darken|lighten|unblur|upscale|retouch|restore|colou?ri[sz]e|blur)\b`, 'i');

/** Names a photo as one the user already has ("enhance this photo"). */
export const namesOwnPhoto = (text: string) => OWN_PHOTO.test(text);
/** Speaks of an existing picture, so "make …" is an edit and not a new picture. */
export const refersToPicture = (text: string) => NAMES_PHOTO.test(text) || /\b(it|this|that)\b/i.test(text);

type Turn = { role: string; content: string | { type: string; text?: string; data?: string }[] };
export type EarlierPicture =
  /** Pictures ARO made or edited (a plan in this chat). */
  | { kind: 'plan'; planId: string; near: boolean }
  /** A photo the user sent before. */
  | { kind: 'photo'; data: string; near: boolean };

const IMAGE_PLAN = /```aro-plan\s*\n([\s\S]*?)```/;

function imagePlanId(content: Turn['content']): string | null {
  const text = typeof content === 'string' ? content : content.map((p) => p.text ?? '').join('\n');
  try {
    const block = JSON.parse(IMAGE_PLAN.exec(text)?.[1] ?? 'null');
    return block?.kind === 'image' && /^[0-9a-f-]{36}$/i.test(String(block.plan_id)) ? block.plan_id : null;
  } catch {
    return null;
  }
}

/** The pictures before the last message, newest first. `near`: from the exchange just before it. */
export function earlierPictures(messages: Turn[]): EarlierPicture[] {
  const out: EarlierPicture[] = [];
  let asked = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === 'user' && ++asked === 1) continue; // the message itself
    if (asked === 0) continue;
    const near = asked <= 1 || (asked === 2 && m.role === 'user');
    if (m.role === 'assistant') {
      const planId = imagePlanId(m.content);
      if (planId) out.push({ kind: 'plan', planId, near });
    } else if (m.role === 'user' && Array.isArray(m.content)) {
      const photo = [...m.content].reverse().find((p) => p.type === 'image' && p.data);
      if (photo) out.push({ kind: 'photo', data: photo.data!, near });
    }
  }
  return out;
}

/**
 * Does a message without a photo ask to change this earlier picture? Right after ARO made one, any edit does. Right
 * after a photo, the edit must be about looks ("make it shorter" may mean the answer). Later, the photo must be named.
 */
export function editsEarlier(text: string, picture: EarlierPicture): boolean {
  if (!asksPhotoEdit(text)) return false;
  if (NAMES_PHOTO.test(text)) return true;
  return picture.near && (picture.kind === 'plan' || VISUAL.test(text));
}

const ORDINAL: [RegExp, number][] = [
  [/\b(first|1st|number one|number 1)\b/i, 0], [/\b(second|2nd|number two|number 2)\b/i, 1],
  [/\b(third|3rd|number three|number 3)\b/i, 2], [/\b(fourth|4th|number four|number 4)\b/i, 3],
];

/** Which of several pictures is meant ("the second one"); the first when it isn't said. */
export function whichPicture(text: string, count: number): number {
  const n = /\blast (one|photo|picture|image|poster|flyer|cover)\b/i.test(text) ? count - 1 : ORDINAL.find(([re]) => re.test(text))?.[1] ?? 0;
  return n < count ? n : 0;
}
