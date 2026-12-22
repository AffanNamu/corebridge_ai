// The right studio for what the user is talking about (docs/STUDIO_HINTS.md). Someone who just installed ARO doesn't
// know there is an ARO Code: when they ask the chat for an app, or talk about programming, the answer comes with a
// button that takes them (and the conversation) there. The other studios work the same way.

export type StudioId = 'code' | 'video' | 'music' | 'image' | '3d' | 'research' | 'vision' | 'practice';

export interface StudioHint {
  studio: StudioId;
  /** The button's words. */
  label: string;
  /** make: they want something made, so the request goes along as the task. talk: they are only talking about it. */
  want: 'make' | 'talk';
  /** The user's own words, for the studio's box or as ARO Code's first message. */
  task?: string;
  /** A visual project to continue (docs/VISUAL_INTELLIGENCE.md). */
  visual?: string;
  /** What to practise (docs/LIVE_CONVERSATIONS.md); the button takes this conversation along as the preparation. */
  scenario?: string;
  /** A practice conversation to open again, and whether its difficult questions start at once. */
  session?: string;
  again?: 'difficult';
}

const STUDIOS: Record<StudioId, { name: string; make: string; does: string }> = {
  code: { name: 'ARO Code', make: 'Build it in ARO Code', does: 'ARO writes the whole project there, file by file, tests it, saves it to the user\'s GitHub, GitLab or Bitbucket, and keeps going until it is done' },
  video: { name: 'Video Studio', make: 'Make it in Video Studio', does: 'the user edits videos, captions and lyric videos, and turns long videos into shorts there' },
  music: { name: 'Music Studio', make: 'Write it in Music Studio', does: 'ARO writes lyrics there by style, language and mood, with a release kit' },
  image: { name: 'Image Studio', make: 'Make it in Image Studio', does: 'ARO makes pictures there from a description, in the shape and style the user picks' },
  '3d': { name: '3D Studio', make: 'Make it in 3D Studio', does: 'ARO turns photos of an object into a 3D model there (objects only, never people)' },
  research: { name: 'Research Studio', make: 'Research it in Research Studio', does: 'ARO searches many sources there and writes a report with references' },
  vision: { name: 'ARO Vision', make: 'Work on it in ARO Vision', does: 'the user shows the real thing by photo or live camera, ARO points at parts on the photo, gives one safe test at a time, and remembers readings and steps, so the work can continue another day' },
  practice: { name: 'Live practice', make: 'Practise it live', does: 'the user practises the real conversation by voice on a video call with an AI character who has read this preparation, and gets feedback afterwards' },
};

/** What people ask to have made, by studio. The first one after "make/build/write…" decides. */
const THINGS: [StudioId, RegExp][] = [
  ['code', /\b(?:(?:mobile|web|android|ios|iphone|desktop|flutter|react|saas|chat|delivery|shopping|e-?commerce)[ -]?apps?|apps?|applications?|web ?sites?|sites?|web ?pages?|landing pages?|online (?:store|shop)s?|e-?commerce|software|programs?|scripts? (?:that|to|for|in)|plug-?ins?|(?:chrome|browser) extensions?|chat ?bots?|(?:telegram|whatsapp|discord) bots?|bots?|apis?|back-?ends?|front-?ends?|dashboards?|admin panels?|games?|(?:management|booking|pos|point of sale|payment|inventory|ordering|attendance|billing|voting) systems?|login (?:page|screen)s?|sign-?up (?:page|screen)s?|(?:python|javascript|typescript|java|php|dart|sql|bash|shell|html|css) \w+)\b/i],
  ['3d', /\b(?:3d (?:models?|objects?|prints?|assets?)|(?:glb|stl|obj) files?|3d)\b/i],
  ['video', /\b(?:(?:lyrics?|music|promo|short|explainer) videos?|videos?|shorts|reels?|tik ?toks?|(?:captions?|subtitles) (?:to|for|on|in) (?:my |a |the |this )?videos?)\b/i],
  ['music', /\b(?:songs?|lyrics|verses?|choruses|chorus|hooks?|rap|nasheeds?|melody|melodies)\b/i],
  ['image', /\b(?:images?|pictures?|logos?|posters?|flyers?|thumbnails?|illustrations?|wallpapers?|album covers?|cover art|banners?)\b/i],
  ['research', /\b(?:research (?:papers?|reports?|proposals?)|literature reviews?|market research|research|thesis|dissertations?)\b/i],
];
const MAKE = /\b(?:build(?:ing)?|make|making|creat(?:e|ing)|writ(?:e|ing)|develop(?:ing)?|design(?:ing)?|cod(?:e|ing)|generat(?:e|ing)|convert|turn|port|launch|start|need|want|fix|edit|cut|do(?! (?:you|i|we|they|people|not)\b))\b/gi;

/** Words that are about programming whatever is around them. */
const CODE_STRONG = /\b(?:programming|coding|(?:how to|learn(?:ing)? to|learn) code|source code|codebase|java ?script|type ?script|flutter|react native|react\.?js|next\.?js|net\.js|node\.?js|vue\.?js|angular|svelte|django|laravel|fastapi|spring boot|kotlin|swift ?ui|html|css|tailwind|sql|postgres(?:ql)?|mongo ?db|supabase|firebase|github|gitlab|bitbucket|git (?:push|pull|commit|merge|clone|branch)|pull request|npm|pubspec|webpack|docker(?:file)?|kubernetes|rest api|graphql|api (?:key|endpoint)s?|back-?end|front-?end|full[- ]?stack|stack ?trace|null pointer|syntax error|compil(?:e|er|ation) error|unit tests?|regex|vs ?code|android studio|xcode)\b|```|\b\w+(?:Exception|Error):|\bcannot read propert|\bundefined is not\b/i;
/** Words that need a second one next to them ("python" can be a snake, "swift" a singer). */
const CODE_WEAK = /\b(?:python|java|swift|dart|rust|golang|php|ruby|c\+\+|c#|code|bug|debug(?:ging)?|app|application|website|database|server|deploy(?:ed|ing|ment)?|crash(?:es|ed|ing)?|function|variable|array|loop|developer|software|algorithm|framework|library|repo(?:sitory)?|login (?:page|screen)|hosting|domain)\b/gi;

/** Talking about a studio's work without asking for a thing. */
const TALK: [StudioId, RegExp][] = [
  ['music', /\b(?:my (?:song|lyrics|album|ep)|songwriting|song ?writer|rhymes? (?:with|for)|afrobeats?|amapiano)\b/i],
  ['video', /\b(?:video edit(?:ing|or)|edit (?:my|a|this) video|my (?:youtube|tiktok) (?:channel|videos?))\b/i],
  ['3d', /\b(?:3d (?:print(?:ing|er)?|modell?ing)|blender)\b/i],
  ['research', /\b(?:my (?:thesis|dissertation|research|final[- ]year project)|literature review|citations?|bibliography)\b/i],
];

/** Real things people repair, measure or look at... */
const REAL_THING = /\b(?:circuit(?: board)?s?|pcbs?|motherboards?|bread ?boards?|arduino|esp32|raspberry pi|multi ?meters?|solder(?:ing)?|resistors?|capacitors?|transistors?|voltage regulators?|power suppl(?:y|ies)|relays?|fuses?|batter(?:y|ies)|chargers?|inverters?|generators?|solar panels?|motors?|engines?|pumps?|gear ?box(?:es)?|bearings?|compressors?|(?:my|the|this|a) (?:phone|laptop|tv|television|radio|fan|fridge|freezer|washing machine|microwave|oven|speaker|amplifier|car|motorcycle|bike|bicycle|printer|drone|machine|device|appliance|board)|microscope|oscilloscope|centrifuge|lab equipment)\b/i;
/** ...and what brings them to ARO Vision: it is broken, or they want it looked at or measured. */
const HANDS_ON = /\b(?:(?:not|isn'?t|won'?t|doesn'?t|don'?t|stopped|no longer) (?:power(?:ing)?|turn(?:ing)?|switch(?:ing)?|work(?:ing)?|start(?:ing)?|boot(?:ing)?|charg(?:e|ing)|heat(?:ing)?|cool(?:ing)?|spin(?:ning)?|run(?:ning)?|light(?:ing)?)|is (?:dead|broken|burnt|faulty|overheating|leaking|smoking)|burnt|faulty|short circuit|troubleshoot(?:ing)?|repair(?:ing)?|fix|making (?:a )?(?:\w+ )?noise|overheat(?:s|ing)?|measure[sd]?|test point|\d+(?:\.\d+)? ?(?:v|volts?|ohms?|amps?)|which (?:component|part|wire)|identify)\b/i;

/** The words after a "make" verb that may still name what is to be made. */
const REACH = 70;
/** Asking how something is, not for one to be made: "what is an app", "is the website down", "app like Uber costs". */
const ABOUT_LIFE = /\b(?:recommend|suggest|best|download|install|which) (?:me )?(?:an? |the |some )?(?:\w+ ){0,2}(?:apps?|websites?|sites?|games?)\b/i;

/** Between "make" and the thing: "an email about my app" and "a list of websites" ask for something else. */
const OTHER_THING = /\b(?:about|of|to|for|on|from|with|at|in|into|that|which|because|list|names?|examples?|ideas?)\b/i;
const FOR_WHOM = /\b(?:for|to) (?:me|us|(?:my|our) \w+)\b/gi;
/** An application letter, an app store problem, or a church program: the same words, not software. */
const NOT_SOFTWARE = /\bapplications? (?:letters?|forms?|essays?)\b|\b(?:job|visa|scholarship|loan|grant|admission|internship) applications?\b|\bapplications? (?:for|to) (?:\w+ ){0,3}(?:jobs?|visas?|scholarships?|school|university|college|loans?|grants?|admission|internships?|position|post|work|leave)\b|\bapp stores?\b|\b(?:(?:training|workout|exercise|fitness|diet|radio|tv|church|wedding|event|school|loyalty) programs?|programs? (?:for|of) (?:\w+ ){0,3}(?:weddings?|part(?:y|ies)|events?|church|ceremony|birthday|conference|burial|funeral|service|assembly))\b/i;

function thingToMake(text: string): StudioId | null {
  for (const m of text.matchAll(MAKE)) {
    const from = m.index! + m[0].length;
    const part = text.slice(from, from + REACH).split(/[.!?\n]/)[0];
    let best: { at: number; studio: StudioId } | null = null;
    for (const [studio, thing] of THINGS) {
      const t = part.match(thing);
      if (t && (!best || t.index! < best.at)) best = { at: t.index!, studio };
    }
    // The first request decides.
    if (best && !OTHER_THING.test(part.slice(0, best.at).replace(FOR_WHOM, ' '))) return best.studio;
  }
  return null;
}

/** The studio for one message, or null when it is about none of them. */
export function studioFor(text: string): { studio: StudioId; want: 'make' | 'talk' } | null {
  const t = text.trim();
  if (t.length < 4) return null;
  const head = t.length > 6000 ? t.slice(0, 6000) : t;
  const make = thingToMake(head);
  // A broken thing in the user's hands, not software about it.
  if (!make && REAL_THING.test(head) && HANDS_ON.test(head) && !CODE_STRONG.test(head)) return { studio: 'vision', want: 'make' };
  const codeWords = new Set((head.match(CODE_WEAK) ?? []).map((w) => w.toLowerCase())).size;
  if (make && !(make === 'code' && (ABOUT_LIFE.test(head) || NOT_SOFTWARE.test(head)) && !CODE_STRONG.test(head))) return { studio: make, want: 'make' };
  if (CODE_STRONG.test(head) || (codeWords >= 2 && !ABOUT_LIFE.test(head))) return { studio: 'code', want: 'talk' };
  for (const [studio, r] of TALK) if (r.test(head)) return { studio, want: 'talk' };
  return null;
}

/** Getting ready for a conversation, and which one. */
const GETTING_READY = /\b(?:prepar\w*|practi[cs]\w*|rehears\w*|mock|simulat\w*|role[- ]?play|get(?:ting)? ready|ready for|coming up|upcoming|tomorrow|next (?:week|month)|on (?:mon|tues|wednes|thurs|fri|satur|sun)day|nervous|invited|likely questions?|(?:questions?|what) (?:will|would|might|could|can|do) (?:they|he|she|i) (?:ask|get|be asked|say)|how (?:do|should|can|would) i (?:answer|respond|introduce|explain|negotiate|defend|present|pitch)|tell me about yourself)\b/i;
const CONVERSATIONS: [string, RegExp][] = [
  ['admission', /\b(?:admissions?|university|college|scholarship|school) interviews?\b/i],
  ['defence', /\b(?:(?:thesis|project|dissertation|proposal|research|final[- ]year|phd|masters?|msc|bsc) (?:\w+ )?(?:defen[cs]e|viva)|defend (?:my|the|our) (?:\w+ ){0,2}(?:thesis|project|dissertation|work|proposal|research)|viva(?: voce)?|mock defen[cs]e)\b/i],
  ['investor_meeting', /\b(?:investors?|venture capital\w*|angel investors?)\b/i],
  ['funding', /\b(?:funding|grant|loan) (?:panel|interview|meeting|presentation)s?\b/i],
  ['job_interview', /\binterviews?\b/i],
  ['negotiation', /\bnegotiat\w*\b/i],
  ['sales', /\b(?:sales (?:call|meeting|pitch|conversation)|sell (?:it |my \w+ )?to (?:a |my )?customers?)\b/i],
  ['presentation', /\b(?:presentations?|pitch)\b/i],
  ['speaking', /\b(?:public speaking|my speech|a speech)\b/i],
  ['language', /\b(?:speaking (?:practi[cs]e|english|french|spanish|german|arabic)|practi[cs]e (?:my |speaking )*(?:english|french|spanish|german|arabic|hausa|yoruba|igbo|swahili|chinese|portuguese|italian))\b/i],
];

/** The kind of conversation a message names, or null. */
export const conversationIn = (text: string): string | null => CONVERSATIONS.find(([, r]) => r.test(text.trim().slice(0, 4000)))?.[0] ?? null;

export const gettingReady = (text: string): boolean => GETTING_READY.test(text.trim().slice(0, 4000));

/** The conversation the user is getting ready for, or null. */
export const practiceFor = (text: string): string | null => (gettingReady(text) ? conversationIn(text) : null);

const FOLLOW_UP = /^\s*(?:yes|yeah|yep|ok(?:ay)?|sure|please|go|continue|proceed|do it|start|and|also|make it|add|but|what about)\b/i;

/** The button for the newest message. A short follow-up ("yes, do it") counts as being about the message before it. */
export function studioHint(userTexts: string[], practice = false): StudioHint | null {
  const last = userTexts[userTexts.length - 1] ?? '';
  let task = last;
  let found = studioFor(last);
  if (!found && last.trim().split(/\s+/).length <= 14 && FOLLOW_UP.test(last)) {
    task = userTexts[userTexts.length - 2] ?? '';
    found = studioFor(task);
  }
  // Something to be made goes first ("build an interview app"); "my thesis defence" is more than research.
  const scenario = practice && found?.want !== 'make' ? practiceFor(last) : null;
  if (scenario) return { studio: 'practice', want: 'talk', label: STUDIOS.practice.make, scenario };
  if (!found) return null;
  const s = STUDIOS[found.studio];
  return {
    studio: found.studio, want: found.want, label: found.want === 'make' ? s.make : `Open ${s.name}`,
    ...(found.want === 'make' ? { task: task.trim().slice(0, 8000) } : {}),
  };
}

/** What the model is told, so its answer and the button fit together. */
export function studioBlock(hint: StudioHint): string {
  const s = STUDIOS[hint.studio];
  return `Under your answer the app shows a button "${hint.label}". It takes the user and this conversation to ${s.name}: ${s.does}. ` +
    'Many users don\'t know it exists. Answer their message properly first. ' +
    (hint.studio === 'practice'
      ? `End with one or two sentences saying that they can tap the button to practise it live: ARO brings this preparation along, so they don't have to repeat anything. `
      : hint.want === 'make'
      ? `Then say in one or two sentences what ${s.name} will do for this request and that they can tap the button to start. ` +
        (hint.studio === 'code' ? 'Don\'t write the whole project here in the chat: short examples and a plan are fine. ' : '')
      : `If it helps with what they are doing, end with one short sentence saying they can tap the button to do it in ${s.name}. `) +
    'Never say you already opened it or started working there.';
}
