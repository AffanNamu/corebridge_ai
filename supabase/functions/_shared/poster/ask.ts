// Which messages ask for a poster made by code, and what a short change to a finished one means (docs/POSTERS.md). No model.

import { ART, MARKS } from './art.ts';
import { COLOURS, type Format, type Layout, type PosterSpec, TYPES } from './spec.ts';

export const MAX_POSTER_BRIEF = 4_000;

const KIND = String.raw`(?:poster|flyer|flier|leaflet|handbill|book cover|album cover|cover art|single cover|mixtape cover|ep cover|magazine cover|invitation|invite|invitation card|save[- ]the[- ]date(?: card)?|(?:wedding|birthday|engagement|anniversary|naming ceremony|nikah|church|thanksgiving|obituary|funeral) (?:card|banner)|e-?flyer|event banner|signboard)s?`;
const MAKE = /\b(?:make|create|generate|design|produce|do|prepare|need|want|give|build|print|draw)\b/i;
const ASKED = new RegExp(String.raw`\b(?:make|create|generate|design|produce|do|prepare|need|want|give|build|print|draw)\b[^.?!\n]{0,60}\b${KIND}\b`, 'i');
const NAMED = new RegExp(String.raw`^\s*(?:an? |the |my |our |\d+ |two |three |four )?(?:[\w-]+ ){0,3}${KIND}\b\s*(?:for|about|called|titled|with|saying|:)`, 'i');
/** It is about words to be read: what, when, where, how much, by whom. */
const TO_READ = /\b(?:for|about|announc\w*|advertis\w*|promot\w*|invit\w*|say(?:s|ing)?|call(?:ed|ing)|titled?|named?|with the (?:words|text|title)|by|on (?:mon|tues|wednes|thurs|fri|satur|sun)day)\b|["“”«]|\d/i;
/** Something has to be seen that code can't draw: a likeness, a photo, a creature. That is a picture (ARO Image). */
const TO_SEE = /\b(?:photo(?:s|graph\w*|realistic)?\b(?! (?:studio|shop|store|business|booth|exhibition|gallery|editing|framing|printing|class|session))|realistic|painting|painted|watercolou?r|oil paint\w*|cartoon|anime|manga|character|mascot|portrait of|selfie|3d render|picture of|image of|illustration of|drawing of|(?:poster|cover|flyer) (?:of|showing|featuring|with) (?:an? |the )?(?:man|woman|girl|boy|child|baby|person|people|lion|cat|dog|horse|animal|bird|dragon|car|robot|monster|superhero|hero|player|singer|dancer|king|queen|soldier|house|food|plate))\b/i;
/** Things ARO draws itself (art.ts), so asking to see them is no reason for the picture model. */
const DRAWN = /\b(?:church|mosque|masjid|cross|crescent|rings?|flowers?|floral|roses?|hearts?|stars?|leaves|skyline|ankara|wedding|birthday|graduation|anniversary|nikah|thanksgiving)\b/i;
const NOT = /\b(?:video|film|animation|slides?|presentation|website|web ?page|landing page|app|code|html|css|essay|article|report|caption|prompt for|song|lyrics|script|cover letter|spreadsheet)\b/i;
const FOR_OTHER = /\b(?:web ?site|web ?page|landing page|app|video|presentation|caption|logo) (?:for|about|of)\b[^.?!\n]{0,40}\b(?:poster|flyer|flier|invitation|cover)/i;
const QUESTION = /^\s*(?:how|why|what|when|where|which|who|is|are|does|did|should|can i|could i)\b/i;

/** With a picture at hand: "put this photo on a flyer for my shop". */
const WITH_PICTURE = new RegExp(String.raw`\b(?:turn|put|use|place|add|insert)\b[^.?!\n]{0,80}\b${KIND}\b`, 'i');
/** The picture itself should become something else: that is an edit by the picture model. */
const RESTYLE = /\b(?:painting|painted|watercolou?r|oil paint\w*|cartoon|anime|manga|3d render|sketch|movie poster|film poster)\b/i;

/** "Make a flyer for my shop, 20% off on Saturday": words that must be right, so ARO draws it instead of asking the picture model.
 * `picture`: the user's own photo or logo is there to be put on it. */
export function posterRequest(text: string, picture = false): boolean {
  const t = text.trim();
  if (t.length < 12 || t.length > MAX_POSTER_BRIEF || QUESTION.test(t) || /```/.test(t)) return false;
  const head = t.slice(0, 400), m = head.match(ASKED) ?? head.match(NAMED) ?? (picture ? head.match(WITH_PICTURE) : null);
  if (!m) return false;
  const around = head.replace(/\b(?:instagram|facebook|whatsapp)\b/gi, ' ');
  if (NOT.test(around.slice(0, (m.index ?? 0) + m[0].length)) || FOR_OTHER.test(around) || (picture ? RESTYLE : TO_SEE).test(head)) return false;
  return TO_READ.test(t.slice((m.index ?? 0) + m[0].length)) || TO_READ.test(m[0]) || DRAWN.test(t);
}

/** The size a request names, or what its kind usually has. */
export function formatFrom(text: string): Format | undefined {
  const t = text.toLowerCase();
  if (/\b(?:story|stories|status|reel|tiktok|9:16|phone[- ]size|vertical screen)\b/.test(t)) return 'story';
  if (/\b(?:16:9|wide|landscape|horizontal|banner|thumbnail|screen|slide|facebook cover)\b/.test(t)) return 'wide';
  if (/\bbook cover\b|\bcover (?:for|of) (?:my|the|a|our) (?:book|novel)\b|\b6 ?[x×] ?9\b/.test(t)) return 'book';
  if (/\b(?:album|single|mixtape|ep|cover art)\b/.test(t) && /\bcover|art\b/.test(t)) return 'album';
  if (/\b(?:square|1:1|instagram post|post for instagram)\b/.test(t)) return 'square';
  if (/\b(?:a4|a5|a3|print(?:ed|able)?|portrait|page size)\b/.test(t)) return 'a4';
  return undefined;
}

/** `photo: null` takes the user's photo off, `logo: null` their logo. */
export type Change = Partial<Pick<PosterSpec, 'mark' | 'format' | 'art' | 'layout' | 'type' | 'colours'>> & { photo?: null; logo?: null };
const WORDS: Record<string, string> = { gold: 'gold', golden: 'gold', 'black and white': 'mono', monochrome: 'mono', 'black and gold': 'gold', violet: 'violet', purple: 'violet', forest: 'forest', green: 'forest', 'dark green': 'forest', 'light green': 'mint', mint: 'mint', blue: 'sky', 'light blue': 'sky', 'dark blue': 'night', night: 'night', ocean: 'ocean', teal: 'ocean', pink: 'rose', rose: 'rose', white: 'paper', cream: 'clay', clay: 'clay', orange: 'dawn', dawn: 'dawn', mono: 'mono' };
const PICTURES: Record<string, string> = { sun: 'horizon', sunset: 'horizon', hills: 'horizon', planet: 'orbit', space: 'orbit', stars: 'orbit', waves: 'ribbon', lines: 'ribbon', shapes: 'blocks', geometric: 'blocks', diamond: 'crystal', jewel: 'crystal', chip: 'circuit', leaves: 'leaves', palms: 'leaves', city: 'city', buildings: 'city', skyline: 'city', record: 'sound', vinyl: 'sound', dots: 'halftone', cloth: 'cloth', ankara: 'cloth', fabric: 'cloth', church: 'church', chapel: 'church', mosque: 'mosque', masjid: 'mosque', flower: 'flowers', floral: 'flowers', roses: 'flowers', rose: 'flowers', ring: 'rings', 'wedding rings': 'rings', 'african pattern': 'cloth', map: 'contour' };
const longest = (o: Record<string, string>) => Object.keys(o).sort((a, b) => b.length - a.length).join('|');
const COLOUR = new RegExp(String.raw`\b(${longest(WORDS)})\b`, 'i'), PICTURE = new RegExp(String.raw`\b(${longest(PICTURES)}|${Object.keys(ART).join('|')})\b`, 'i');
const FILLER = /\b(?:please|pls|now|and|also|but|then|make|change|turn|put|use|set|give|it|this|that|the|an?|to|into|in|for|my|me|with|on|of|be|as|same|poster|flyer|cover|invitation|design|colou?rs?|background|look|size|shape|format|style|picture|art|version|one|first|second|third|fourth|last|can you|could you|i want|i need|instead|whatsapp|instagram|facebook|post|page|theme|layout|letters|font|type|title|behind|words)\b/gi;

/** What a change says without any doubt, and whether that is all it says. `picture`: a new photo or logo came with it. */
export function readChange(text: string, picture = false): { change: Change; clear: boolean } {
  let rest = text.trim().toLowerCase().replace(/[.,!?'"“”]/g, ' ');
  const change: Change = {}, take = (r: RegExp) => { const m = rest.match(r); if (m) rest = rest.replace(m[0], ' '); return m; };
  const f = formatFrom(rest);
  if (f) { change.format = f; rest = rest.replace(/\b(?:story|stories|status|reel|tiktok|9:16|16:9|1:1|6 ?[x×] ?9|wide|landscape|horizontal|banner|square|a4|a5|a3|print(?:ed|able)?|portrait|book cover|album cover|cover art|phone[- ]size|page size)\b/g, ' '); }
  let m = take(/\b(?:title|name|words) (?:in|as) (?:huge|giant|very big) letters?\b|\b(?:huge|giant) (?:title|letters)\b/);
  if (m) change.layout = 'giant' as Layout;
  m = take(new RegExp(String.raw`\b(${Object.keys(TYPES).filter((k) => k !== 'book').join('|')}) (?:font|letters|type)\b`));
  if (m) change.type = m[1];
  for (const [k, what] of [['photo', 'photo(?:graph)?|picture|pic|image'], ['logo', 'logo']] as const) {
    if (!picture && take(new RegExp(String.raw`\b(?:remove|delete|without|take (?:off|out|away)|no) (?:the |my |this |that )?(?:${what})\b(?: (?:off|out|away))?`))) change[k] = null;
  }
  // "Add a cross": a small sign above the words.
  m = take(new RegExp(String.raw`\b(?:(?:add|put|with|use|show) )?(?:an? |the )?(?:small |little |gold |golden )?(${Object.keys(MARKS).filter((k) => !(k in ART) && !(k in PICTURES)).join('|')})(?: sign| symbol| mark)?\b`));
  if (m) change.mark = m[1];
  m = take(PICTURE);
  if (m) change.art = PICTURES[m[1]] ?? m[1];
  m = take(COLOUR);
  if (m) change.colours = WORDS[m[1]];
  if (picture) rest = rest.replace(/\b(?:photo(?:graph)?|pic|image|logo|add|place|insert|include|try|replace|here|is|our|there|above|top)\b/g, ' ');
  const left = rest.replace(FILLER, ' ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return { change, clear: (picture || Object.keys(change).length > 0) && !left };
}

const CHANGE = /\b(?:make|change|turn|use|put|give|add|remove|delete|set|show|replace|rename|translate|shorten|write|correct|fix|move|let|try|i (?:want|need|like|prefer|don'?t like)|instead|too (?:dark|bright|small|big|long|short|much)|darker|brighter|bigger|smaller|simpler|bolder|different|another|other|without|not)\b/i;
const ITS_THINGS = /\b(?:poster|flyer|flier|cover|invitation|it|this|background|colou?rs?|picture|art|pattern|title|headline|name|text|words?|letters?|font|date|day|time|venue|place|address|price|phone|number|line|button|author|size|shape|layout|look|style|square|story|wide|bigger|darker|brighter|simpler)\b/i;

/** "Use this photo", "put my logo on it": a new picture for the poster, and not a change to the picture. */
const PUT_ON = /\b(?:use|put|add|place|insert|include|try|replace\b[^.?!\n]{0,30}\bwith)\s+(?:(?:this|that|these|my|our|the|a|new|own|other)\s+){0,3}(?:photo|picture|pic|image|logo|one|it)\b|^\W*(?:this|my|our|here is (?:my|our|the)|with (?:this|my|our))\s+(?:photo|picture|logo)\W*$/i;

/** After a poster in the chat: does this message ask to change it? The caller knows that a poster was the last thing made. */
export function posterChange(text: string, picture = false): boolean {
  const t = text.trim();
  if (t.length < 3 || t.length > 1_000 || QUESTION.test(t) || posterRequest(t, picture) || /```|\bhttps?:/.test(t) || NOT.test(t)) return false;
  if (picture) return !RESTYLE.test(t) && (PUT_ON.test(t) || (CHANGE.test(t) && new RegExp(String.raw`\b${KIND}\b`, 'i').test(t)));
  return readChange(t).clear || (CHANGE.test(t) && ITS_THINGS.test(t) && !(MAKE.test(t) && /\b(?:logo|photo|image of|picture of|new (?:poster|flyer|cover))\b/i.test(t)));
}
