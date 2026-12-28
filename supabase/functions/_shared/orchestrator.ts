// Orchestrator v1 (docs/ARO_PLATFORM_PLAN.md step 3.4): decides when a chat
// request should become background work, and proposes the plan.
//
// v1 is deliberately rule-based and predictable: it only proposes plans for
// requests it recognises with confidence, and every step it cannot do yet is
// listed on the plan as "not available yet" instead of being attempted.
// Everything else is answered in chat as before.

export interface ProposedJob {
  engine: string;
  title: string;
  input: Record<string, unknown>;
  depends_on?: number[];
}

export interface PlanProposal {
  title: string;
  summary: string;
  /** Steps ARO can't do yet (shown on the plan, never run). */
  notes: string[];
  jobs: ProposedJob[];
  /** What ARO says in chat above the plan card. */
  intro: string;
  /** Start at once, without asking (free, quick work the user clearly asked for, like a video). */
  autoStart?: boolean;
  /** The first job needs the photo attached to the message (ai-router stores it and sets image_storage_path). */
  needsPhoto?: boolean;
}

/** A chat answer without a plan (e.g. "send me a photo first"). */
export interface OrchestratorReply {
  reply: string;
}

import { wantsDeep } from './deep_research.ts';
import { boardRequest, type DesignKind, designRequest, SPECIFICATION, wantsSilicon } from './electronics/ask.ts';
import { filmRequest } from './explain/ask.ts';
import { lessonFor } from './explain/library.ts';
import { subjectOf } from './explain/look.ts';
import { formatFrom, MAX_POSTER_BRIEF, posterChange, posterRequest } from './poster/ask.ts';
import { FORMATS } from './poster/spec.ts';
import { LANGUAGE_NAMES, pickVoice, SUPPORTED_LANGUAGES_TEXT, VOICES, voiceHints, wantsVoiceover } from './voice.ts';
import { APPLICATION_SKILLS, ASKS_FOR_PROFILE, detectSkill } from './profile/skills.ts';
import { releaseKit } from './kits.ts';
import { wantsWeb } from './web.ts';
import { lengthFromText } from '../aro-jobs/model3d_engine.ts';
import { aspectFromBrief, secondsFromBrief } from '../aro-jobs/video_engine.ts';
import { AD_DEFAULTS, adFacts, adSubject, isAdRequest } from './video/ad.ts';
import { animationSettings, estimateMinutes } from './animation.ts';
import { editShapeFromText, IMAGE_BEST_CREDITS, IMAGE_CREDITS, MAX_PROMPT as IMAGE_PROMPT_MAX, MAX_REFERENCES, SHAPES, shapeFromText } from '../aro-jobs/image_engine.ts';
import { quickRefusal } from './image_safety.ts';
import { asksPhotoEdit, type EarlierPicture, editsEarlier, namesOwnPhoto, refersToPicture, whichPicture } from './photo_edits.ts';
import { CAR_BRANDS, estimateShowcaseMinutes, MUSIC_VIDEO, OWN_MODEL, OWN_SONG, SHOWCASE_LIBRARY, showcaseSettings, VEHICLE_FILM } from './showcase.ts';

/** The chat block the app shows as a plan card. */
export const PLAN_BLOCK = /```aro-plan\s*\n[\s\S]*?```/g;
/** The ```aro-plan block the apps turn into a live card. kind 'image' lets chat show the picture placeholder at once. */
export const planBlock = (planId: string, kind?: 'image') =>
  `\n\n\`\`\`aro-plan\n${JSON.stringify(kind ? { plan_id: planId, kind } : { plan_id: planId })}\n\`\`\``;

/** Earlier plan cards in the history, as plain words for the model. */
export const stripPlanBlocks = (text: string) => text.replace(PLAN_BLOCK, '(ARO proposed a background plan here.)');

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const topic = (text: string) => clip(text.replace(/\s+/g, ' ').trim(), 90);

// Questions about how to do something are answered, not turned into jobs.
const HOW_TO = /^\s*(how|why|what|when|where|which|who|is|are|does|do you|should|explain|tell me about)\b/i;

const RESEARCH = new RegExp(
  [
    String.raw`\bdeep[- ]research\b`,
    String.raw`\bresearch (report|paper|brief)\b`,
    String.raw`\b(write|make|create|prepare|produce|draft|give me)\b[^.?!\n]{0,40}\b(report|white ?paper|literature review|market analysis|research summary)\b`,
    String.raw`\b(in[- ]depth|thorough|comprehensive|exhaustive|extensive) (research|study|investigation)\b`,
    String.raw`\bresearch\b[^.?!\n]{0,60}\b(deeply|thoroughly|in[- ]depth|in (great |more )?detail)\b`,
    String.raw`\bresearch\b[^.?!\n]{0,60}\b(and|then)\b[^.?!\n]{0,20}\b(write|report|summari[sz]e)\b`,
  ].join('|'),
  'i',
);
const IDEA = /\b(should i (build|make|start|launch|create)|is (this|it|my idea) a good (idea|business)|validate my (\w+ )?idea|is there a market for|worth building|good business idea|check my idea)\b/i;
const SONG = /\b(make|create|compose|produce|generate|record)\b[^.?!\n]{0,40}\b(song|track|beat|nasheed|anthem|jingle)\b/i;
/** Engines whose report carries its own film. */
const DESIGNS = ['electronics.design', 'electronics.board', 'electronics.chip'];
const VIDEO = /\b(make|create|produce|generate|shoot|edit|render|animate)\b[^.?!]{0,40}\b(video|film|movie|animation|commercial|music video|short|explainer|promo|reel)\b/i;
/** A 3D animated video ("a 3D animation of a rocket launch", "Blender animation of …", "3D flythrough of a house"). */
const ANIMATION_3D = new RegExp(
  [
    String.raw`\b(make|create|produce|generate|render|animate|build|design|give me|i want|i need)\b[^.?!\n]{0,60}\b(3d|3-d|three[- ]d|blender|eevee|cgi)\b[^.?!\n]{0,40}\b(animation|animated|video|film|clip|scene|fly[- ]?through|turntable|shot)\b`,
    String.raw`\b(3d|3-d|three[- ]d|blender|eevee|cgi)\s+(animation|animated video|video|film|clip|fly[- ]?through|turntable)\b`,
  ].join('|'),
  'i',
);
/** A video with a realistic or cartoon look ("a realistic video of a car on a coast road", "cartoon animation of a
 *  rocket"): Blender makes it when no people are asked for (ARO Video 1.0 is motion design and can't look real). */
const LOOK_VIDEO = new RegExp(
  [
    String.raw`\b(make|create|produce|generate|render|animate|build|design|give me|i want|i need)\b[^.?!\n]{0,60}\b(realistic|photo[- ]?realistic|hyper[- ]?realistic|lifelike|life[- ]like|cartoon|cartoony|cartoonish|toon|cel[- ]shaded)\b[^.?!\n]{0,40}\b(animation|animated|video|film|clip|scene|shot)\b`,
    String.raw`\b(realistic|photo[- ]?realistic|hyper[- ]?realistic|lifelike|cartoon|cel[- ]shaded)\s+(animation|animated video|video|film|clip)\b`,
  ].join('|'),
  'i',
);
/** People and characters are never modelled by ARO's 3D tools (said on the plan). */
const PEOPLE = /\b(people|person|man|woman|men|women|boy|girl|child|kids?|human|character|avatar|face|dancer|actor|mascot)\b/i;
/** Only the script was asked for: write it, don't render. */
const SCRIPT_ONLY = /\b(script|screenplay|storyboard|shot list)\b/i;
/** Real footage or actors: not part of ARO Video 1.0 (said on the plan). */
const FOOTAGE = /\b(footage|actors?|live[- ]action|realistic|photoreal\w*|cinematic|music video|movie|film)\b/i;

/** "Make a 3D model of this", "turn my truck photo into 3D", "I need a GLB of it". */
const MODEL3D = new RegExp(
  [
    String.raw`\b(3d|3-d|three[- ]d)\s+(model|object|asset|version|mesh|file)\b`,
    String.raw`\b(make|turn|convert|create|build|generate|change)\b[^.?!\n]{0,50}\b(into|in|to|as)\s+(a\s+)?(3d|3-d|three[- ]d)\b`,
    String.raw`\b(glb|gltf)\b`,
  ].join('|'),
  'i',
);

/** What the photo shows, from the request's words (ARO 3D's categories); "other" when it does not say. */
export function categoryFromText(text: string): string {
  const t = text.toLowerCase();
  const rules: [RegExp, string][] = [
    [/\b(ambulance|fire ?truck|fire engine|police car)\b/, 'emergency_vehicle'],
    [/\b(lorry|trailer|tipper|tanker|semi|heavy truck|18-wheeler|articulated)\b/, 'heavy_truck'],
    [/\b(pick-?up)\b/, 'pickup'],
    [/\b(bus|minibus|coach|danfo)\b/, 'bus'],
    [/\b(suv|jeep|4x4|land cruiser)\b/, 'suv'],
    [/\b(van|truck)\b/, 'medium_truck'],
    [/\b(car|sedan|saloon|hatchback|coupe|taxi)\b/, 'car'],
    [/\b(tractor|excavator|bulldozer|forklift|crane|keke|tricycle|motorbike|motorcycle|okada)\b/, 'special_vehicle'],
    [/\b(house|building|shop|church|mosque|school|tower|hut)\b/, 'building'],
    [/\b(bridge)\b/, 'bridge'],
    [/\b(sign|billboard|signpost)\b/, 'sign'],
    [/\b(bench|street ?light|lamp ?post|bin|bollard|bus stop)\b/, 'street_furniture'],
    [/\b(chair|table|sofa|couch|bed|desk|shelf|cabinet|wardrobe|stool)\b/, 'furniture'],
    [/\b(cup|mug|bottle|pot|kettle|vase|bowl|plate|lamp|clock|bag|shoe)\b/, 'household_object'],
    [/\b(generator|machine|tool|drill|engine|pump|computer|laptop|phone|camera|speaker)\b/, 'equipment'],
  ];
  for (const [re, category] of rules) if (re.test(t)) return category;
  return 'other';
}

/** A request for a 3D model: a plan when a photo is attached, else ask for one. Null when it is not about 3D. */
export function propose3d(text: string, hasPhoto: boolean): PlanProposal | OrchestratorReply | null {
  const t = text.trim();
  if (t.length < 6 || t.length > 4_000 || !MODEL3D.test(t) || VIDEO.test(t) || FILM_WORDS.test(t) || HOW_TO.test(t)) return null;
  if (!hasPhoto) {
    return {
      reply: 'I can turn a photo into a game-ready 3D model with ARO 3D 1.0. Send one clear photo of the object (the whole object in view, ' +
        'plain background if you can), say what it is, and its real length if you know it, for example "this truck is 6.9 m long". ' +
        'You can also use the 3D Studio for more settings.',
    };
  }
  const category = categoryFromText(t);
  const length = lengthFromText(t);
  return {
    title: `3D model: ${topic(t)}`,
    summary: 'ARO 3D 1.0 (built on open models: TripoSG plus ARO\'s game-ready pipeline) turns the photo into a GLB with detail levels ' +
      'and collision, checks it and saves it to your Library. About 3 minutes; the first run after a quiet spell can take up to about 8.',
    notes: [
      ...(length ? [] : ['Proportions are best when ARO knows the real size: tell me the length (for example "it is 4.5 m long") and I will make a new plan.']),
      'The texture comes from one photo, so sides the photo does not show are filled in. Wheels are part of the body (no separate wheels yet).',
    ],
    jobs: [{ engine: '3d.from_image', title: 'Build the 3D model', input: { category, ...(length ? { length_m: length } : {}), prompt: t.slice(0, 2000) } }],
    intro: `I can build that as a 3D model (${category.replace(/_/g, ' ')}). It uses credits, shown on the plan; approve it to start:`,
    needsPhoto: true,
  };
}

/** "Draw a lion", "make me a logo for my bakery", "generate 3 poster ideas", "design a flyer". */
const IMAGE = new RegExp(
  [
    String.raw`\b(draw|paint|sketch|illustrate|doodle)\s+(me\s+|us\s+)?(a|an|the|some|my|our|\d|two|three|four|this|it)\b`,
    String.raw`\b(make|create|generate|design|produce|render|give me|i need|i want|can you make)\b[^.?!\n]{0,50}\b(image|images|picture|pictures|pic|pics|photo|photos|illustration|illustrations|artwork|logo|logos|poster|posters|flyer|flyers|wallpaper|banner|icon|icons|sticker|stickers|thumbnail|book cover|album cover|cover art|meme|drawing|painting|digital art|concept art|clip ?art|mockup)\b`,
    String.raw`^\s*(image|picture|photo|illustration|drawing|painting) of\b`,
  ].join('|'),
  'i',
);
/** Things that are not pictures, even when "image" is said ("a report with images", "a website with a logo"). */
const NOT_IMAGE = /\b(report|document|essay|article|website|web ?page|landing page|app|presentation|slides?|code|html|css|svg|spreadsheet|excel|chart|graph|data table|table of (contents|data|results)|caption|alt text|prompt for|describe (this|the) (image|photo|picture))\b/i;
const COUNT_WORDS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, several: 3, 'a few': 3, multiple: 3 };
const COUNT = /\b(\d{1,2}|two|three|four|five|six|several|a few|multiple)\s+([a-z-]+\s+){0,2}?(images|pictures|pics|photos|versions|options|variations|variants|logos|designs|ideas|posters|flyers|icons|stickers|drawings|takes)\b/i;
export const MAX_IMAGES_PER_REQUEST = 4;

/** How many images the request asks for (1 to 4), and whether it asked for more than 4. */
export function imageCount(text: string): { count: number; capped: boolean } {
  const m = text.match(COUNT);
  if (!m) return { count: 1, capped: false };
  const word = m[1].toLowerCase();
  const n = /^\d+$/.test(word) ? Number(word) : COUNT_WORDS[word] ?? 1;
  return { count: Math.max(1, Math.min(MAX_IMAGES_PER_REQUEST, n)), capped: n > MAX_IMAGES_PER_REQUEST };
}

/** Not about a picture at all: a question, a video, a 3D model, a document. */
function otherWork(text: string): boolean {
  const t = text.replace(/\bfilm (look|style|grain|effect|filter|vibe|photos?|camera)\b/gi, '$1'); // a look, not a movie
  return t.length < 2 || t.length > 4_000 || HOW_TO.test(t) || VIDEO.test(t) || MODEL3D.test(t) || FILM_WORDS.test(t) || NOT_IMAGE.test(t);
}

/** Is this a request for ARO Image? (An edit needs a photo attached.) */
export function isImageRequest(text: string, photoCount: number): boolean {
  const t = text.trim();
  if (otherWork(t)) return false;
  return photoCount > 0 ? IMAGE.test(t) || asksPhotoEdit(t) : IMAGE.test(t) && t.length >= 4;
}

/**
 * A message without a photo: the earlier pictures it asks to change (newest first), 'missing' when it names a photo
 * this chat doesn't have, or null when it is about something else (a new picture included).
 */
export function followUpEdit(text: string, earlier: EarlierPicture[]): EarlierPicture[] | 'missing' | null {
  const t = text.trim();
  if (otherWork(t) || !asksPhotoEdit(t) || (IMAGE.test(t) && !refersToPicture(t))) return null;
  const meant = earlier.filter((p) => editsEarlier(t, p));
  return meant.length ? meant : namesOwnPhoto(t) ? 'missing' : null;
}

/** Asks for the best quality ("in 4K", "highest quality", "ultra detailed", "ARO Image 2"): ARO Image 2.0, when it is set up. */
export const BEST_PICTURE = /\b(4k|8k|uhd|ultra[- ]?hd|(best|highest|top|premium|maximum|very high) quality|(high|highest) resolution|(ultra|hyper)[- ]?(realistic|detailed|realism)|(highly|very|extremely|insanely) detailed|aro image 2(\.0)?)\b/i;

/**
 * A request for pictures: a plan to approve (images cost credits). One job per image. Attached photos (up to 4) are
 * edited or combined; ai-router stores them and sets reference_paths. Clear refusals are answered at once, free.
 */
export function proposeImage(text: string, photoCount: number, followUp = false, bestReady = false): PlanProposal | OrchestratorReply | null {
  const t = text.trim();
  if (!followUp && !isImageRequest(t, photoCount)) return null;
  const refused = quickRefusal(t);
  if (refused) return { reply: refused.message };
  const edit = photoCount > 0;
  const best = bestReady && !edit && BEST_PICTURE.test(t);
  const { count, capped } = imageCount(t);
  // An edit keeps the photo's own shape (the engine measures it) unless another one is asked for.
  const shape = edit ? editShapeFromText(t) : shapeFromText(t) ?? 'square';
  const prompt = t.slice(0, IMAGE_PROMPT_MAX);
  const what = edit ? 'Edit' : 'Image';
  const jobs: ProposedJob[] = Array.from({ length: count }, (_, i) => ({
    engine: best ? 'image.best' : 'image.generate',
    title: count > 1 ? `${what} ${i + 1} of ${count}` : edit ? 'Edit the photo' : 'Make the image',
    input: { prompt, ...(shape ? { shape } : {}) },
  }));
  const credits = count * (best ? IMAGE_BEST_CREDITS : IMAGE_CREDITS);
  return {
    title: `${edit ? 'Photo edit' : count > 1 ? `${count} images` : 'Image'}: ${topic(t)}`,
    summary: `${best ? 'ARO Image 2.0 (built on HiDream-O1-Image and FLUX.2 [klein] 4B, open models)' : 'ARO Image 1.0 (built on FLUX.2 [klein] 4B, an open model)'} ${edit ? 'edits your photo' : 'makes the picture'} in ${shape ? SHAPES[shape].label.toLowerCase() : 'its own shape'}, ` +
      `checks it is safe and saves it to your Library with an invisible ARO watermark and an "AI-generated" label. Usually ${best ? 'one to two minutes' : 'under a minute'} an image; ` +
      'the first one after a quiet spell can take a few minutes.',
    notes: [
      ...(capped ? [`ARO Image makes up to ${MAX_IMAGES_PER_REQUEST} images at a time, so this plan has ${MAX_IMAGES_PER_REQUEST}.`] : []),
      ...(photoCount > MAX_REFERENCES ? [`Only the first ${MAX_REFERENCES} photos are used.`] : []),
      ...(count > 1 ? ['Each image is a different take on the same request.'] : []),
      'Images of real, named people, sexual content and well-known copyrighted characters are refused (nothing is charged).',
    ],
    jobs,
    // Chat shows only the picture (a placeholder while it is made), so the price and any limits go in this line.
    intro: [
      `On it: ${edit ? 'editing your photo' : count > 1 ? `making ${count} images` : 'making your image'}${best ? ' in the best quality' : ''} now (${credits} credits).`,
      ...(capped ? [`ARO Image makes up to ${MAX_IMAGES_PER_REQUEST} at a time.`] : []),
      ...(photoCount > MAX_REFERENCES ? [`I'm using the first ${MAX_REFERENCES} photos.`] : []),
    ].join(' '),
    needsPhoto: edit,
    autoStart: true,
  };
}

/**
 * An ad for the user's business, however the request is written ("pls i need advert for my shop … call 0803…"). The plan
 * shows what ARO found that will appear exactly as written (the contact, prices and offers), so a wrong number is caught
 * before the ad is made, and says what is missing.
 */
export function proposeAd(t: string, voice = false): PlanProposal {
  const f = adFacts(t);
  const shape = aspectFromBrief(t) ?? AD_DEFAULTS.aspect;
  const seconds = Math.min(60, Math.max(6, secondsFromBrief(t) ?? AD_DEFAULTS.seconds));
  return {
    title: `${f.hiring ? 'Job ad' : 'Ad'}: ${adSubject(t, f)}`,
    summary: `ARO Video turns your request into a ${seconds}-second ${shape} ad: a hook, what you offer, why choose you and a clear call to action, ` +
      'with music and sound effects, rendered to an MP4 in your Library.',
    notes: [
      f.contacts.length
        ? `On the last scene, exactly as you wrote it: ${f.contacts.join(' · ')}.`
        : 'Tip: add your phone number, WhatsApp, website or handle and ARO will put it on the last scene. It never makes one up.',
      ...(f.offers.length ? [`Prices and offers, exactly as you wrote them: ${f.offers.join(', ')}.`] : []),
      ...(aspectFromBrief(t) ? [] : ['Vertical (9:16) for WhatsApp Status, Instagram and TikTok. Say "wide" for YouTube or a screen.']),
      ...(FOOTAGE.test(t) ? ['Real footage and actors are not in ARO Video yet: the ad tells it with animated type, numbers and scenes.'] : []),
      ...voiceNotes(t, voice),
    ],
    jobs: [{ engine: 'video.motion', title: 'Direct and render the ad', input: { brief: t, ad: true } }],
    intro: "On it: I'm making your ad now. It takes a few minutes; you can keep chatting or leave the app, and it will be in your Library.",
    autoStart: true,
  };
}

/** What the plan says about a requested voice-over: which voice and language, or why there is none. */
export function voiceNotes(text: string, voiceOn = false): string[] {
  if (!wantsVoiceover(text)) return [];
  if (!voiceOn) return ['Voice-over is not available yet, so the video has no sound.'];
  const hints = voiceHints(text);
  const voice = pickVoice(text, { gender: hints.gender, lang: hints.lang });
  if (!voice) return [`ARO has no voice for this language yet (it speaks ${SUPPORTED_LANGUAGES_TEXT}), so the video has no voice-over.`];
  const info = VOICES.find((v) => v.id === voice)!;
  return [`With a voice-over: ${info.name}, a ${info.gender} ${LANGUAGE_NAMES[info.lang]} voice by ARO Voice (watermarked as AI-made).`];
}

/** A 3D model in the user's Library that a showcase film can use (newest first). */
export interface LibraryModel { id: string; title: string }

/** A car to film, as opposed to a business that has to do with cars ("a promo for my car wash"): that is motion design. */
const CAR_BUSINESS = /\b(wash|dealer\w*|rental|hire|business|company|shop|store|sales?|discount|insurance|loan|repair|mechanic|spare parts|garage|logistics|delivery|school|launch event)\b/i;
/** The cars ARO's own library can stand in for: a truck, bus or keke is not one of them. */
const LIBRARY_CAR = new RegExp(String.raw`\b(car|cars|sports ?car|supercar|super car|coupe|sedan|concept car|race car|racing car|vehicle|automobile|${CAR_BRANDS})\b`, 'i');
/** A real make or model: ARO films its own concept car instead (trade marks and trade dress), and says so. */
const BRAND = new RegExp(String.raw`\b${CAR_BRANDS}\b`, 'i');
/** Buildings and places: a realistic 3D scene in Blender (a villa at dusk, a fly-through of a skyscraper, a hotel lobby). */
export const ARCHITECTURE = /\b(house|houses|home|villa|mansion|penthouse|building|buildings|skyscraper|skyscrapers|tower|towers|apartment|apartments|flat|duplex|hotel|resort|office|offices|interior|lobby|living room|kitchen|bedroom|real estate|property|estate|architecture|architectural|city ?scape|skyline|bridge|stadium|mosque|church|museum|shopping mall|mall)\b/i;
/** A business promo about property ("an advert for my real estate agency with our prices"): motion design tells it best. */
const PROPERTY_BUSINESS = /\b(agency|agent|agents|company|business|firm|brand|discount|prices?|pricing|offer|deal|sale|sales|for sale|hiring|logo|contact|phone number|whatsapp)\b/i;
const FILM_WORDS = /\b(video|film|clip|showcase|turntable|advert|commercial|promo|reel)\b/i;

function pickByTitle(text: string, items: LibraryModel[], skip: string[]): LibraryModel | null {
  const t = text.toLowerCase();
  const named = items.find((m) => {
    const words = m.title.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !skip.includes(w));
    return words.length > 0 && words.some((w) => t.includes(w));
  });
  return named ?? items[0] ?? null;
}

/** The user's model a request means: one whose title the request names, else the newest. */
export function pickModel(text: string, models: LibraryModel[]): LibraryModel | null {
  return pickByTitle(text, models, ['model', 'photo', 'from']);
}

/** The user's song a request means: one whose title the request names, else the newest. */
export function pickSong(text: string, songs: LibraryModel[]): LibraryModel | null {
  return pickByTitle(text, songs, ['song', 'track', 'audio', 'music', 'final', 'master', 'mixed', 'version', 'record', 'video']);
}

/** A showcase film (video.showcase): the user's own 3D model, or ARO's concept car when a car film is asked for.
 *  ARO picks this over Blender and motion design because a rigged real model filmed under real light is the most
 *  realistic and the fastest of the three for a vehicle. Null when the request is not that. */
export function proposeShowcase(text: string, models: LibraryModel[] = [], songs: LibraryModel[] = []): PlanProposal | null {
  const t = text.trim();
  if (SCRIPT_ONLY.test(t) || PEOPLE.test(t) || HOW_TO.test(t) || !(VIDEO.test(t) || FILM_WORDS.test(t) || MUSIC_VIDEO.test(t))) return null;
  const own = OWN_MODEL.test(t) && models.length ? pickModel(t, models) : null;
  const car = !own && VEHICLE_FILM.test(t) && LIBRARY_CAR.test(t) && !CAR_BUSINESS.test(t);
  if (!own && !car) return null;
  const settings = showcaseSettings({}, t);
  const minutes = estimateShowcaseMinutes(settings);
  const wantsSong = settings.musicVideo || OWN_SONG.test(t);
  const song = wantsSong ? pickSong(t, songs) : null;
  const city = settings.scene === 'city';
  const what = own ? `"${clip(own.title, 60)}"` : 'a car';
  const motion = settings.motion === 'turntable'
    ? 'turning on a turntable'
    : `driving ${city ? 'through the city' : 'on a road'}${own && settings.motion !== 'drive' ? ' (or on a turntable if its wheels are part of the body)' : ''}`;
  const look = { sunset: 'at sunset', day: 'by day', night: 'at night', studio: 'in a studio' }[settings.style];
  const camera = settings.camera === 'cuts'
    ? 'cuts between six camera angles (tracking, low, side, crane, chase and orbit) like a music video'
    : `a ${settings.camera === 'track' ? 'tracking' : settings.camera} camera`;
  const sound = song
    ? [`Soundtrack: your song "${clip(song.title, 60)}" from your Library, starting at its most energetic part. Say which song by name to use another one.`]
    : wantsSong
    ? ['Add your song to your Library (Music Studio or upload it in chat) and ask again to have it under the film: this one has no sound.']
    : wantsVoiceover(t)
    ? ['Voice-over is not available for showcase films yet, so the film has no sound.']
    : ['No sound. Ask for a music video of your song to put it under the film.'];
  return {
    title: `${settings.musicVideo ? 'Music video' : 'Showcase film'}: ${topic(t)}`,
    summary: 'ARO Showcase 1.0 finds and rigs the wheels, then films the model like a car advert: real sky light and reflections, ' +
      `${city ? 'a downtown avenue of glass towers with lit windows and street lamps' : 'an asphalt road or a studio turntable'}, motion blur and a smooth camera. ` +
      'The MP4 is saved to your Library.',
    notes: [
      `The film: ${what} ${motion} ${look}, ${settings.seconds} seconds, ${settings.aspect}, with ${camera}${settings.paint ? ', in the colour you asked for' : ''}.`,
      ...(own
        ? ['If the wheels are part of the body (usual for models made from one photo), the model is shown on a turntable instead of driving.']
        : [`The car is ARO's concept car (${SHOWCASE_LIBRARY.concept_car.credit}), ` +
          (BRAND.test(t) ? 'not the make you named: ARO does not show real car brands (their names and designs are trade marks). ' : 'not a particular make. ') +
          'To film your own car, turn a photo of it into a 3D model in 3D Studio first, then ask for a video of it.']),
      ...(city ? ['The city is ARO\'s own: made-up towers, not a real place, so it is safe to publish anywhere.'] : []),
      ...(settings.musicVideo ? ['ARO films the car and the city only, not people: cut your own performance shots in later if you want them.'] : []),
      ...sound,
    ],
    jobs: [{
      engine: 'video.showcase', title: own ? 'Rig and film your model' : 'Film the concept car',
      input: {
        brief: t.slice(0, 2000),
        ...(own ? {} : { library: 'concept_car' }),
        ...(own || song ? { from_assets: [...(own ? [own.id] : []), ...(song ? [song.id] : [])] } : {}),
      },
    }],
    intro: `On it: I'm filming ${what} now${song ? ` with "${clip(song.title, 40)}" as the soundtrack` : ''}. It takes about ${minutes} minutes; ` +
      'you can keep chatting or leave the app, and it will be in your Library.',
    autoStart: true,
  };
}

/** The plan for a request, or null when chat should simply answer it. */
const MAKE = /\b(make|create|build|generate|prepare|produce|draft|design|put together|set up|give me|i need|i want|turn|convert|write)\b/i;
const SHEET = /\b(spreadsheets?|excel( file| sheet| workbook)?|xlsx|workbooks?|google sheets?)\b/i;
const DECK = /\b(presentations?|slides?|slide ?decks?|pitch ?decks?|powerpoint|pptx|keynote)\b/i;
// Asking for words or help about a file, not the file itself.
const NOT_FILE = /\b((speech|script|talking points|notes|outline) (for|to go with) (my|the|a|this) (presentation|slides?|deck|pitch)|(excel|sheets?|spreadsheet) (formulas?|functions?|shortcuts?|macros?|vba)|formula (for|in|to))\b/i;

/** A file attached to a chat message, as its text. */
export interface AttachedDocument {
  name: string;
  text: string;
}

/** Office files that need facts from the web: "the latest", "research", "market size", "look up". */
const LOOKUP = /\b(research(ed)?|look(ing)? (it |them |these |those )?up|latest|newest|up[- ]to[- ]date|real (data|figures|numbers|prices)|market (size|share|data)|statistics|current (prices?|rates?|figures|data|population|rankings?))\b/i;

/** How much attached text a background job takes with it: at most 4 files and 40,000 characters in all. */
export const MATERIAL_LIMITS = { documents: 4, chars: 40_000 };

/**
 * The user's own words and the files attached to the message. The app and the web send each file as a "document"
 * block whose first line is the file name, with backtick runs broken up so the block can't end early.
 */
export function splitDocuments(text: string): { request: string; documents: AttachedDocument[] } {
  const documents: AttachedDocument[] = [];
  const request = text.replace(/```document\n([^\n]*)\n([\s\S]*?)\n```/g, (_, name: string, body: string) => {
    documents.push({ name: name.trim().slice(0, 200) || 'Attachment', text: body.replaceAll('``\u200b`', '```') });
    return '\n';
  }).replace(/\n{3,}/g, '\n\n').trim();
  return { request, documents };
}

/** The attached files a job takes, within MATERIAL_LIMITS; a file cut short says so at its end. */
export function jobMaterial(documents: AttachedDocument[]): { material: AttachedDocument[]; cut: string[] } {
  const material: AttachedDocument[] = [];
  const cut: string[] = [];
  let room = MATERIAL_LIMITS.chars;
  for (const d of documents.slice(0, MATERIAL_LIMITS.documents)) {
    const text = d.text.trim();
    if (!text) continue;
    if (room < 1_000) {
      cut.push(d.name);
      continue;
    }
    if (text.length > room) {
      material.push({ name: d.name, text: `${text.slice(0, room - 80)}\n[Only the first part of this file is included.]` });
      cut.push(d.name);
      room = 0;
      continue;
    }
    material.push({ name: d.name, text });
    room -= text.length;
  }
  for (const d of documents.slice(MATERIAL_LIMITS.documents)) cut.push(d.name);
  return { material, cut };
}

/**
 * "Make a budget spreadsheet", "turn this into slides": an Office file built in the background (aro-jobs/office_engine.ts).
 * `text` is what the user typed; files attached to the message come in `documents` and go to the job as its material.
 */
export function proposeOffice(text: string, documents: AttachedDocument[] = []): PlanProposal | null {
  const t = text.trim();
  if (t.length < 8 || t.length > 4_000 || HOW_TO.test(t) || VIDEO.test(t) || NOT_FILE.test(t) || !MAKE.test(t)) return null;
  const sheet = SHEET.test(t);
  const deck = DECK.test(t);
  if (!sheet && !deck) return null;
  const { material, cut } = jobMaterial(documents);
  const web = wantsWeb(t) || LOOKUP.test(t);
  const notes = [
    web
      ? 'ARO searches the web for the facts, uses them with your message and any files you attached, and lists the sources it read in the file.'
      : 'Facts come from your message and any files you attached. Say "look up" or "latest" for ARO to search the web too.',
    ...(material.length ? [`Built from ${material.map((d) => `"${d.name}"`).join(', ')}.`] : []),
    ...(cut.length ? [`Only the first part of ${cut.map((n) => `"${n}"`).join(', ')} is used: the files are long.`] : []),
  ];
  const input = (extra: Record<string, unknown> = {}) => ({ brief: t, ...extra, ...(material.length ? { material } : {}), ...(web ? { web: true } : {}) });
  // Both named ("a spreadsheet and slides"): the workbook, then the deck.
  if (sheet && deck) {
    return {
      title: `Workbook and slides: ${topic(t)}`,
      summary: 'ARO builds an Excel workbook with working formulas and a PowerPoint deck, checks both open, and saves them to your Library.',
      notes,
      jobs: [
        { engine: 'sheet.xlsx', title: 'Build the workbook', input: input() },
        { engine: 'slides.pptx', title: 'Build the slides', input: input() },
      ],
      intro: "On it: I'm building the workbook and the slides now. They'll be in your Library in a minute or two.",
      autoStart: true,
    };
  }
  if (sheet) {
    return {
      title: `Workbook: ${topic(t)}`,
      summary: 'ARO builds an Excel workbook with headers, formats, live formulas and charts where they help, works out every formula, checks the file opens and saves it to your Library.',
      notes,
      jobs: [{ engine: 'sheet.xlsx', title: 'Build the workbook', input: input() }],
      intro: "On it: I'm building the workbook now. It will be in your Library in a minute or so.",
      autoStart: true,
    };
  }
  return {
    title: `Slides: ${topic(t)}`,
    summary: 'ARO writes the deck, measures the text on every slide so it fits, checks the file opens and saves it to your Library.',
    notes: [...notes, /\bdark\b/i.test(t) ? 'Look: dark.' : 'Look: light. Say "dark" for a dark deck.'],
    jobs: [{ engine: 'slides.pptx', title: 'Build the slides', input: input() }],
    intro: "On it: I'm building the slides now. They'll be in your Library in a minute or so.",
    autoStart: true,
  };
}

// ------------------------------------------------------------------ electronics and chips

/** "Design and simulate a 5 V regulator", "write an SPI master in Verilog": aro-jobs/electronics_engine.ts designs it and real tools judge it. */
/** `shown`: the kind of design a picture in the message asks for. */
/** `silicon`: chip layouts are switched on. */
export function proposeElectronics(text: string, documents: AttachedDocument[] = [], shown: DesignKind | null = null, silicon = false): PlanProposal | null {
  const t = text.trim();
  const kind = shown ?? designRequest(t);
  if (!kind) return null;
  const { material, cut } = jobMaterial(documents);
  const input = { brief: t, kind, ...(material.length ? { material } : {}) }, draw = silicon && kind === 'logic' && wantsSilicon(t);
  const notes = [
    ...(material.length ? [`Built from ${material.map((d) => `"${d.name}"`).join(', ')}.`] : []),
    ...(cut.length ? [`Only the first part of ${cut.map((n) => `"${n}"`).join(', ')} is used: the files are long.`] : []),
    'Everything is tested in software. Nothing is built, measured or sent to a manufacturer; have an engineer review it before you build it.',
    ...(draw ? ['The silicon is one block in the open SKY130 process of 130 nm, drawn only when the design has passed all of its tests. It adds about a quarter of an hour.']
      : /\b(?:pcb|board|layout|gerber|gds(?:ii)?|tape-?out)\b/i.test(t) ? ['ARO can\'t make board layouts, Gerber or GDSII files yet: you get the tested design they start from.'] : []),
  ];
  return kind === 'logic'
    ? {
      title: `Chip design: ${topic(t)}`,
      summary: 'ARO writes down the requirements, plans the blocks, and then designs them one by one in SystemVerilog. Each block is simulated in two simulators, turned into gates, proven for every input and tried with planted faults before the next one. The finished design is placed on a real FPGA type to measure its speed.' +
        (draw ? ' Then it is drawn as silicon: cells, wires and layers, checked against the rules of the factory.' : ''),
      notes,
      jobs: [{ engine: 'electronics.design', title: 'Design, test and prove it', input }, ...(draw ? [DRAW([0])] : [])],
      intro: "On it: I'm designing it now, block by block, and real chip tools check every step. A small design takes a few minutes, a big one much longer; you can keep chatting or leave the app. The report will be in your Library.",
      autoStart: true,
    }
    : {
      title: `Circuit: ${topic(t)}`,
      summary: 'ARO chooses the circuit and its parts, simulates it in ngspice, checks the load on every part, two temperatures and 100 builds with real part tolerances, and corrects what does not meet your requirements.',
      notes,
      jobs: [{ engine: 'electronics.design', title: 'Design and simulate it', input }],
      intro: "On it: I'm designing the circuit now and testing it in a real circuit simulator. It takes a few minutes; the report will be in your Library.",
      autoStart: true,
    };
}

const DRAW = (after: number[], from?: string) => ({ engine: 'electronics.chip', title: 'Draw the silicon', input: from ? { from_assets: [from] } : {}, ...(after.length ? { depends_on: after } : {}) });

/** "Now draw its silicon", after a finished chip design in this conversation: aro-jobs/chip_engine.ts (docs/CHIP_LAYOUT.md). */
export function proposeSilicon(last: LastMade | undefined): PlanProposal | null {
  if (last?.engine !== 'electronics.design' || last.state !== 'completed' || !last.asset_id || last.input?.kind === 'circuit') return null;
  return {
    title: 'Chip layout',
    summary: 'ARO turns the finished code into cells, places and connects them, and checks the drawing against the rules of the factory.',
    notes: ['One block in the open SKY130 process of 130 nm. Nothing is manufactured; a chip engineer has to look at it before money is spent on it.'],
    jobs: [DRAW([], last.asset_id)],
    intro: "On it: I'm drawing the silicon of your design now. It takes about a quarter of an hour; you can keep chatting or leave the app. The layout will be in your Library.",
    autoStart: true,
  };
}

/** "Design a circuit board for…": aro-jobs/board_engine.ts (docs/BOARDS.md). */
export function proposeBoard(text: string, documents: AttachedDocument[] = [], seen?: unknown): PlanProposal | null {
  const t = text.trim();
  if (!seen && !boardRequest(t)) return null;
  const { material, cut } = jobMaterial(documents);
  return {
    title: `Circuit board: ${topic(t)}`,
    summary: 'ARO takes real parts from its library, connects them, and draws the schematic. KiCad and a router then make the board. ARO checks it with KiCad\'s own rules, works out the current in every track and the heat, and corrects what is wrong until the factory files can be written.',
    notes: [
      ...(material.length ? [`Built from ${material.map((d) => `"${d.name}"`).join(', ')}.`] : []),
      ...(cut.length ? [`Only the first part of ${cut.map((n) => `"${n}"`).join(', ')} is used: the files are long.`] : []),
      'Two layers, up to 60 V. Not for mains voltage.',
      'Everything is checked in software. No board is built, measured or ordered; have an engineer look at it before you order it.',
    ],
    jobs: [{ engine: 'electronics.board', title: 'Design, route and check the board', input: { brief: t, ...(seen ? { seen } : {}), ...(material.length ? { material } : {}) } }],
    intro: "On it: I'm designing the board now. KiCad's own checks decide whether it is right, and I correct what they find. It usually takes several minutes; you can keep chatting or leave the app. The board and its files will be in your Library.",
    autoStart: true,
  };
}

// ------------------------------------------------------------------ explanation films

/** "Show me how an 8-bit processor works": aro-jobs/explain_engine.ts (docs/DESIGN_VISUALIZATION.md). */
export function proposeFilm(text: string, documents: AttachedDocument[] = []): PlanProposal | null {
  const t = text.trim();
  if (!filmRequest(t)) return null;
  const { material, cut } = jobMaterial(documents), ready = !material.length && lessonFor(subjectOf(t));
  return {
    title: `How it works: ${topic(t)}`,
    summary: 'ARO divides the subject into a few steps and draws them: the parts, how they are connected, and what moves through them.',
    notes: [
      'A concept drawing: it shows the idea, not a real product, and nothing in it was measured.',
      ...(cut.length ? [`Only the first part of ${cut.map((n) => `"${n}"`).join(', ')} is used: the files are long.`] : []),
    ],
    jobs: [{ engine: 'explain.film', title: 'Draw it step by step', input: { brief: t, ...(material.length ? { material } : {}) } }],
    intro: ready ? 'I have this one ready. Here it is, step by step:' : "I'm drawing it now, step by step.",
    autoStart: true,
  };
}

/** The last job of a conversation, as far as a film is concerned. */
export interface LastMade { plan_id?: string; engine: string; state: string; asset_id?: string | null; input?: Record<string, any> | null }

/** "Make the background white" after a film: the same film, changed. After its video, the video is made again too. */
export function proposeFilmChange(text: string, last: LastMade | undefined): PlanProposal | null {
  if (!last || last.state !== 'completed') return null;
  const video = last.engine === 'explain.video', film = video ? last.input?.from_assets?.[0] : last.engine === 'explain.film' || DESIGNS.includes(last.engine) ? last.asset_id : null;
  if (!film) return null;
  const change = text.trim(), copy = DESIGNS.includes(last.engine);
  return {
    title: `Change the film: ${topic(change)}`,
    summary: 'ARO changes the film as you asked and keeps the rest.',
    notes: [],
    jobs: [
      { engine: 'explain.film', title: 'Change the film', input: { ...(copy ? { from_assets: [film] } : { target_asset_id: film }), change } },
      ...(video ? [{ engine: 'explain.video', title: 'Make the video again', input: { from_assets: [film], aspect: last.input?.aspect ?? '16:9' }, depends_on: [0] }] : []),
    ],
    intro: video ? "I'm changing the film and making the video again." : "I'm changing it now.",
    autoStart: true,
  };
}

// ------------------------------------------------------------------ posters

/** "Make a flyer for my shop, 20% off on Saturday": words that must be right, drawn by code (docs/POSTERS.md). `pictures`: how many of
 * the user's own go on it; ai-router stores them and sets photo_paths. */
export function proposePoster(text: string, pictures = 0): PlanProposal | OrchestratorReply | null {
  const { request, documents } = splitDocuments(text), t = request.slice(0, MAX_POSTER_BRIEF);
  if (!posterRequest(request, pictures > 0)) return null;
  const refused = quickRefusal(t);
  if (refused) return { reply: refused.message };
  const { count } = imageCount(t), many = Math.min(count, 4), format = formatFrom(t), { material } = jobMaterial(documents);
  return {
    title: `${many > 1 ? `${many} posters` : 'Poster'}: ${topic(t)}`,
    summary: pictures
      ? 'ARO looks at your picture, chooses the words and the colours, and its own code sets them: your picture is not changed, every letter is right, and it is ready to print. Only what you said is on it.'
      : 'ARO chooses the words, the picture and the colours, and its own code draws them: every letter is right, and it is ready to print. Only what you said is on it.',
    notes: [...(count > many ? [`ARO makes up to ${many} at a time.`] : [])],
    jobs: Array.from({ length: many }, (_, i) => ({
      engine: 'poster.make', title: many > 1 ? `Poster ${i + 1} of ${many}` : 'Design the poster',
      input: { brief: t, ...(format ? { format } : {}), ...(i ? { variant: i } : {}), ...(material.length ? { material } : {}) },
    })),
    intro: `${many > 1 ? `I'm designing ${many} different ones now` : "I'm designing it now"}${pictures ? ' with your picture' : ''}${format ? ` (${FORMATS[format].label.toLowerCase()})` : ''}. You can change anything afterwards: just say it.`,
    autoStart: true,
  };
}

/** "Make it gold, and the time is 7 pm" after a poster: the same poster, changed. */
export function proposePosterChange(text: string, last: LastMade[] | undefined, pictures = 0): PlanProposal | OrchestratorReply | null {
  const newest = last?.[0];
  if (newest?.engine !== 'poster.make' || !posterChange(text, pictures > 0)) return null;
  if (!['completed', 'failed', 'cancelled'].includes(newest.state)) return { reply: 'That poster is still being drawn. Ask again when it shows.' };
  // Several ideas were made together: the first unless the message says which.
  const set = last!.filter((j) => j.engine === 'poster.make' && j.state === 'completed' && j.asset_id && (j === newest || (!!newest.plan_id && j.plan_id === newest.plan_id)))
    .sort((a, b) => Number(a.input?.variant ?? 0) - Number(b.input?.variant ?? 0));
  if (!set.length) return null;
  const change = text.trim(), refused = quickRefusal(change);
  if (refused) return { reply: refused.message };
  return {
    title: `Change the poster: ${topic(change)}`, summary: 'ARO changes the poster as you asked and keeps the rest.', notes: [],
    jobs: [{ engine: 'poster.make', title: 'Change the poster', input: { target_asset_id: set[whichPicture(change, set.length)].asset_id, change } }],
    intro: "I'm changing it now.", autoStart: true,
  };
}

// ------------------------------------------------------------------ browser tasks

const URL_IN = /\bhttps?:\/\/[^\s<>"'`)\]]+/i;
/** Work on a form or a booking, for the user. */
const FORM_DO = /\b(fill (it |this |the form )?(in|out)|complete (the|this|my) (form|application|registration)|submit (the|this|my)|apply (for|to|on)|register (me|for|on)|sign me up|enrol+ (me|in)|book (me|a|an|the))\b/i;
/** The user names the browser on their own computer. */
const MY_BROWSER = /\b(in|with|using|on|through) (my|the) (own )?(browser|computer|laptop|pc|chrome|desktop)\b/i;
/** File names: one word ("plan.pdf"), or in quotes when they have spaces ("My CV.pdf"). */
const FILE_NAME = /["“]([^"”\n]{1,80}\.(?:pdf|docx?|odt|rtf|txt|png|jpe?g|webp|csv|xlsx?))["”]|\b([\w][\w.()-]{0,80}\.(?:pdf|docx?|odt|rtf|txt|png|jpe?g|webp|csv|xlsx?))\b/gi;

/** The file names a browser task message mentions (at most 10). */
export function namedFiles(text: string): string[] {
  return [...new Set([...text.replace(URL_IN, ' ').matchAll(FILE_NAME)].map((m) => (m[1] ?? m[2]).trim()))].slice(0, 10);
}

/** Library files whose title is the named file (with or without its extension, any case), at most 5. */
export function matchLibraryFiles(names: string[], library: LibraryModel[]): { id: string; name: string }[] {
  const norm = (x: string) => x.normalize('NFC').trim().toLowerCase();
  const stem = (x: string) => norm(x).replace(/\.[a-z0-9]{1,5}$/, '');
  const out: { id: string; name: string }[] = [];
  for (const name of names) {
    const hit = library.find((a) => norm(a.title) === norm(name)) ?? library.find((a) => norm(a.title) === stem(name));
    if (hit && !out.some((o) => o.id === hit.id)) out.push({ id: hit.id, name });
  }
  return out.slice(0, 5);
}

/** "Fill in the application at https://… for me": the URL and the goal, or null when this is not a browser task. */
export function browserTaskRequest(text: string): { url: string; goal: string; explicit: boolean } | null {
  const t = text.trim();
  if (t.length < 12 || t.length > 3_000 || HOW_TO.test(t)) return null;
  const url = t.match(URL_IN)?.[0]?.replace(/[.,;:!?]+$/, '');
  if (!url) return null;
  const explicit = MY_BROWSER.test(t);
  if (!explicit && !FORM_DO.test(t)) return null;
  return { url, goal: t, explicit };
}

/**
 * The plan for a browser task on the user's computer; with no browser connected, a plan for ARO's cloud browser when
 * the server has one (`cloud`), else how to set up their own (for an explicit "in my browser" only).
 */
export function proposeBrowserTask(
  req: { url: string; goal: string; explicit: boolean }, hasBrowser: boolean, cloud = false, libraryHits: { id: string; name: string }[] = [],
): PlanProposal | OrchestratorReply | null {
  let host = '';
  try { host = new URL(req.url).hostname; } catch { return null; }
  // Named files found in the user's Library come from there (on either browser); the rest from their computer.
  const library = libraryHits.slice(0, 5);
  const files = namedFiles(req.goal).filter((f) => !library.some((l) => l.name === f));
  const libraryNote = library.length
    ? [`From your Library: ${library.map((l) => l.name).join(', ')}. ARO saves a copy in the browser's folder just before the upload, after you say yes.`]
    : [];
  // Stage 9: an application (job, funding, registration, booking) works through its skill, and may use the profile.
  const skillId = detectSkill(req.goal);
  const skill = APPLICATION_SKILLS.find((x) => x.id === skillId);
  const useProfile = !!skill || ASKS_FOR_PROFILE.test(req.goal);
  const detailsNote = useProfile
    ? 'Before it starts, ARO shows you what from your profile it would use, and you choose. Nothing else is used: it asks when something is missing, never makes details up, and it never sends the same form twice.'
    : 'Only the details in your message are used. ARO asks when something is missing, and it never sends the same form twice.';
  const skillNotes = skill
    ? [`${skill.title}: ARO checks that it is open and whether you are likely eligible (it can't promise acceptance), and keeps a record in your Applications list.`]
    : [];
  const extra = { ...(skill ? { skill: skill.id } : {}), ...(useProfile ? { use_profile: true } : {}) };
  const title = `${skill ? skill.title : 'Browser task'}: ${host}`;
  if (!hasBrowser) {
    const setup = 'install ARO Bridge (Create with tools → Connect your computer), run `aro-bridge add browser` once, keep `aro-bridge` running, then ask me again';
    // The user's own browser was asked for, or the task needs files from their computer: the setup steps.
    if (req.explicit || (cloud && files.length)) {
      return {
        reply: req.explicit
          ? `To work on websites in your own browser, ${setup}. ARO asks you before it sends anything, and you do human checks, card and sign-in fields yourself.${cloud ? ' Or ask again without "my browser" and ARO can use its cloud browser instead.' : ''}`
          : `${files.join(', ')} ${files.length === 1 ? 'is' : 'are'} not in your Library, so ${files.length === 1 ? 'it needs' : 'they need'} the browser on your own computer: ${setup}. Or add ${files.length === 1 ? 'it' : 'them'} to your Library and ask again: ARO's cloud browser can upload files from there.`,
      };
    }
    if (!cloud) return null;
    return {
      title,
      summary: `ARO opens ${host} in its cloud browser and works through it step by step, saving each step so it can carry on after a break.`,
      notes: [
        "Runs in ARO's cloud browser: a fresh browser that starts for this task only and is switched off when it is done or idle. It keeps no sign-ins or cookies.",
        'ARO asks you first before it opens another site, ticks a declaration or sends a form. Each request shows what will be sent.',
        'At a human check (CAPTCHA), card, bank or sign-in fields, or a payment button, ARO stops and tells you: those need the browser on your own computer. ARO never tries to pass a human check.',
        detailsNote,
        ...skillNotes,
        'Up to 30 minutes for one task, and 12 cloud browser tasks a day.',
        ...libraryNote,
      ],
      jobs: [{ engine: 'browser.task', title: `Work on ${host}`, input: { goal: req.goal, start_url: req.url, where: 'cloud', ...(library.length ? { library } : {}), ...extra } }],
      intro: `I can do this in ARO's cloud browser. Approve the plan and I'll start on ${host}; I'll stop and ask you before anything is sent.`,
    };
  }
  return {
    title,
    summary: `ARO opens ${host} in the browser on your computer and works through it step by step, saving each step so it can carry on after a break.`,
    notes: [
      'ARO asks you first before it opens another site, uploads a file, ticks a declaration or sends a form. Each request shows what will be sent.',
      'You do human checks (CAPTCHA), card, bank and sign-in fields and payment buttons yourself in the browser window, then tap Carry on. ARO never tries to pass a human check.',
      detailsNote,
      ...skillNotes,
      ...libraryNote,
      files.length
        ? `Files: ${files.join(', ')}. They must be in the ARO Browser Files folder on your computer.`
        : library.length ? '' : 'To upload a file, name it in your message: a file in your Library, or one in the ARO Browser Files folder on your computer.',
    ].filter(Boolean),
    jobs: [{ engine: 'browser.task', title: `Work on ${host}`, input: { goal: req.goal, start_url: req.url, ...(files.length ? { files } : {}), ...(library.length ? { library } : {}), ...extra } }],
    intro: `I can do this in the browser on your computer. Approve the plan and I'll start on ${host}; I'll stop and ask you before anything is sent.`,
  };
}

// ------------------------------------------------------------------ finding opportunities (stage 9)

const OPP_NOUN = String.raw`(grants?|scholarships?|bursar(?:y|ies)|fellowships?|funding|stipends?|accelerators?|incubators?|jobs?|vacanc(?:y|ies)|positions|internships?|roles|openings|graduate schemes?)`;
/** "Find me grants for…", "search for remote jobs…", "apply for scholarships in…" with no link. */
const OPP_FIND = new RegExp(String.raw`\b(find|search(?: for)?|look(?:ing)? for|hunt for|show me|list|recommend|suggest|apply (?:for|to))\b[^.?!\n]{0,80}\b${OPP_NOUN}\b`, 'i');
/** "What grants are open for…", "are there scholarships for…". */
const OPP_ASK = new RegExp(String.raw`^\s*(what|which|are there|any)\b[^?\n]{0,40}\b${OPP_NOUN}\b[^?\n]{0,80}\b(available|open|accepting|can i apply|for me|right now)\b`, 'i');
const OPP_FUNDING = /\b(grants?|scholarships?|bursar(y|ies)|fellowships?|funding|stipends?|accelerators?|incubators?)\b/i;

/** A request to find opportunities to apply for (no link): the kind, or null. "How do I find a job?" is advice, not this. */
export function opportunityRequest(text: string): { kind: 'job' | 'funding' } | null {
  const t = text.trim();
  if (t.length < 12 || t.length > 2_000 || URL_IN.test(t) || /^\s*(how|why)\b/i.test(t)) return null;
  if (!OPP_FIND.test(t) && !OPP_ASK.test(t)) return null;
  return { kind: OPP_FUNDING.test(t) ? 'funding' : 'job' };
}

export function proposeOpportunities(text: string): PlanProposal | null {
  const req = opportunityRequest(text);
  if (!req) return null;
  const t = text.trim();
  const what = req.kind === 'funding' ? 'funding' : 'jobs';
  return {
    title: `Find ${what}: ${topic(t)}`,
    summary: `ARO searches the web for ${req.kind === 'funding' ? 'grants, scholarships and other calls' : 'openings'} that match, reads each listing's page and gives you a shortlist with deadlines and links.`,
    notes: [
      'The search uses only the words in your message, not your profile.',
      "Every link is a page the search found: ARO never makes one up. A listing whose deadline has passed is marked closed, and one that asks for a fee or bank details to apply is flagged.",
      'Applying is a separate step: tap Apply on one, and ARO shows you a plan to approve before it opens the form.',
    ],
    jobs: [{ engine: 'research.report', title: `Find ${what}`, input: { question: t, mode: 'opportunities', kind: req.kind } }],
    intro: `I'll look for open ${what} in the background and give you a shortlist with links. Here's the plan:`,
  };
}

export function proposePlan(
  text: string,
  opts: { /** Explanation films are switched on (aro_engines). */ films?: boolean; /** Circuit boards too. */ boards?: boolean; /** And chip layouts. */ silicon?: boolean; animation3d?: boolean; voice?: boolean; showcase?: boolean; models?: LibraryModel[]; songs?: LibraryModel[] } = {},
): PlanProposal | null {
  const t = text.trim();
  // Files attached to the message are material, not the request: an Office file is chosen from the user's own words
  // (a document that mentions slides doesn't start a deck), and a long attachment no longer stops the file being made.
  const { request, documents } = splitDocuments(t);
  if (documents.length) {
    const made = proposeOffice(request, documents) ?? (opts.boards ? proposeBoard(request, documents) : null) ?? proposeElectronics(request, documents, null, opts.silicon);
    if (made) return made;
  }
  // A whole specification of a chip or a circuit is longer than any other request, and its last pages may well ask for slides or
  // an animation: its beginning decides.
  const specified = t.length > SPECIFICATION && !documents.length ? (opts.boards ? proposeBoard(t) : null) ?? proposeElectronics(t, [], null, opts.silicon) : null;
  if (specified || t.length > 4_000) return specified;
  if (t.length < 12) return null;
  // "Should I build…?" is a question, but one worth a researched answer.
  if (IDEA.test(t)) {
    return {
      title: `Idea check: ${topic(t)}`,
      summary: 'ARO researches the problem, who has it, what already exists and the risks, then gives a verdict (GO, CHECK FIRST or STOP) ' +
        'with sources and cheap experiments to run first.',
      notes: [],
      jobs: [{ engine: 'research.report', title: 'Check the idea', input: { question: t, mode: 'idea' } }],
      intro: "That deserves a researched answer, so I'll check it in the background: the problem, competitors, risks and a verdict. Here's the plan:",
    };
  }
  // "Find me grants for…" (no link): a shortlist first; applying to one is a browser task the user starts.
  const opportunities = proposeOpportunities(t);
  if (opportunities) return opportunities;
  // "Show me how a processor works" wants to see it; "how does it work?" is answered in the chat.
  const shown = opts.films ? proposeFilm(t, documents) : null;
  if (shown) return shown;
  if (HOW_TO.test(t)) return null;

  if (VIDEO.test(t) && SCRIPT_ONLY.test(t) && !/\b(and|then)\s+(make|render|generate|animate)\b/i.test(t)) {
    return {
      title: `Video script: ${topic(t)}`,
      summary: 'ARO writes the script and shot list in the background.',
      notes: [],
      jobs: [{ engine: 'text.document', title: 'Write the video script', input: { brief: t, kind: 'script' } }],
      intro: "I'll write the script and shot list in the background. Here's the plan:",
    };
  }
  const office = documents.length ? null : proposeOffice(t);
  if (office) return office;
  const electronics = documents.length || VIDEO.test(t.slice(0, 900)) ? null : (opts.boards ? proposeBoard(t) : null) ?? proposeElectronics(t, [], null, opts.silicon);
  if (electronics) return electronics;
  // Which video pipeline: a vehicle or the user's own 3D model is filmed (fastest and most real), other 3D scenes are
  // built in Blender, and everything else (stories, explainers, words and numbers) is motion design.
  const film = opts.showcase ? proposeShowcase(t, opts.models, opts.songs) : null;
  if (film) return film;
  // A building or a place with no people and no sales pitch ("a video tour of a luxury villa at sunset") is a realistic
  // 3D scene: Blender builds it. A property business promo with prices and contacts stays motion design.
  const place = VIDEO.test(t) && ARCHITECTURE.test(t) && !PEOPLE.test(t) && !PROPERTY_BUSINESS.test(t) && !CAR_BUSINESS.test(t);
  if (opts.animation3d && !SCRIPT_ONLY.test(t) && (ANIMATION_3D.test(t) || (LOOK_VIDEO.test(t) && !PEOPLE.test(t)) || place)) {
    const settings = animationSettings({}, t);
    const minutes = estimateMinutes(settings);
    return {
      title: `3D animation: ${topic(t)}`,
      summary: 'ARO Animation 1.0 designs the scene in Blender, checks four preview frames, renders every frame with EEVEE and saves the MP4 to your Library.',
      notes: [
        settings.style === 'cartoon'
          ? 'Look: cartoon (cel shading, ink outlines, bright colours, bouncy motion).'
          : 'Look: realistic (real photographed lighting and materials, depth of field). Say "cartoon" for a cartoon look.',
        ...(PEOPLE.test(t) ? ['ARO Animation does not make people or characters: the video shows the places, objects and motion instead.'] : []),
        ...(place ? ['The building is designed by ARO from your description (not a real address), with a slow camera move through or around it.'] : []),
        ...(MUSIC_VIDEO.test(t) ? ['Your song is not laid under 3D animations yet: ask for a music video with a car to have it as the soundtrack.'] : []),
        ...voiceNotes(t, opts.voice),
        `${wantsVoiceover(t) && opts.voice ? 'No music or sound effects yet' : 'No sound yet'}. Up to 20 seconds. Real physics works for cloth, falling and bouncing objects and wind; water, smoke and fire are not available yet.`,
      ],
      jobs: [{ engine: 'video.blender', title: 'Design and render the 3D animation', input: { brief: t } }],
      intro: `On it: I'm building your 3D animation in Blender now. Rendering takes about ${minutes} minutes; you can keep chatting or leave the app, and it will be in your Library.`,
      autoStart: true,
    };
  }
  if (isAdRequest(t) && !SCRIPT_ONLY.test(t)) return proposeAd(t, opts.voice);
  if (VIDEO.test(t)) {
    return {
      title: `Video: ${topic(t)}`,
      summary: 'ARO Video 1.0 directs a storyboard (story, scenes, look), animates it with its motion kit and renders an MP4 to your Library.',
      notes: [
        ...(FOOTAGE.test(t)
          ? ['Real footage and actors are not in ARO Video 1.0 yet: this video tells the story with animated type, numbers and scenes.']
          : []),
        ...voiceNotes(t, opts.voice),
      ],
      jobs: [{ engine: 'video.motion', title: 'Direct and render the video', input: { brief: t } }],
      intro: "On it: I'm directing and rendering your video now. It takes a few minutes; you can keep chatting or leave the app, and it will be in your Library.",
      autoStart: true,
    };
  }
  if (SONG.test(t)) return releaseKit({ idea: t });
  if (RESEARCH.test(t)) {
    const deep = wantsDeep(t);
    return {
      title: `Research: ${topic(t)}`,
      summary: deep
        ? 'ARO searches the web, reads the best sources and takes notes, searches again for what is still missing, then writes a report ' +
          'with citations, checks its key claims and says what it could not find.'
        : 'ARO searches the web, reads the best sources, writes a report with citations and checks its key claims.',
      notes: [],
      jobs: [{ engine: 'research.report', title: 'Research and write the report', input: { question: t, ...(deep ? { mode: 'deep' } : {}) } }],
      intro: "This takes a few minutes, so I'll do it in the background: you can keep chatting or leave the app. Here's the plan:",
    };
  }
  return null;
}
