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

import { LANGUAGE_NAMES, pickVoice, SUPPORTED_LANGUAGES_TEXT, VOICES, voiceHints, wantsVoiceover } from './voice.ts';
import { releaseKit } from './kits.ts';
import { lengthFromText } from '../aro-jobs/model3d_engine.ts';
import { animationSettings, estimateMinutes } from './animation.ts';

/** The chat block the app shows as a plan card. */
export const PLAN_BLOCK = /```aro-plan\s*\n[\s\S]*?```/g;
export const planBlock = (planId: string) => `\n\n\`\`\`aro-plan\n${JSON.stringify({ plan_id: planId })}\n\`\`\``;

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
    String.raw`\bresearch\b[^.?!\n]{0,60}\b(and|then)\b[^.?!\n]{0,20}\b(write|report|summari[sz]e)\b`,
  ].join('|'),
  'i',
);
const IDEA = /\b(should i (build|make|start|launch|create)|is (this|it|my idea) a good (idea|business)|validate my (\w+ )?idea|is there a market for|worth building|good business idea|check my idea)\b/i;
const SONG = /\b(make|create|compose|produce|generate|record)\b[^.?!\n]{0,40}\b(song|track|beat|nasheed|anthem|jingle)\b/i;
const VIDEO = /\b(make|create|produce|generate|shoot|edit|render|animate)\b[^.?!\n]{0,40}\b(video|film|movie|animation|commercial|music video|short|explainer|promo|reel)\b/i;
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
  if (t.length < 6 || t.length > 4_000 || !MODEL3D.test(t) || VIDEO.test(t) || HOW_TO.test(t)) return null;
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

/** The plan for a request, or null when chat should simply answer it. */
export function proposePlan(text: string, opts: { animation3d?: boolean; voice?: boolean } = {}): PlanProposal | null {
  const t = text.trim();
  if (t.length < 12 || t.length > 4_000) return null;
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
  if (opts.animation3d && !SCRIPT_ONLY.test(t) && (ANIMATION_3D.test(t) || (LOOK_VIDEO.test(t) && !PEOPLE.test(t)))) {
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
        ...voiceNotes(t, opts.voice),
        `${wantsVoiceover(t) && opts.voice ? 'No music or sound effects yet' : 'No sound yet'}. Up to 20 seconds. Real physics works for cloth, falling and bouncing objects and wind; water, smoke and fire are not available yet.`,
      ],
      jobs: [{ engine: 'video.blender', title: 'Design and render the 3D animation', input: { brief: t } }],
      intro: `On it: I'm building your 3D animation in Blender now. Rendering takes about ${minutes} minutes; you can keep chatting or leave the app, and it will be in your Library.`,
      autoStart: true,
    };
  }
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
    return {
      title: `Research: ${topic(t)}`,
      summary: 'ARO searches the web, reads the best sources, writes a report with citations and checks its key claims.',
      notes: [],
      jobs: [{ engine: 'research.report', title: 'Research and write the report', input: { question: t } }],
      intro: "This takes a few minutes, so I'll do it in the background: you can keep chatting or leave the app. Here's the plan:",
    };
  }
  return null;
}
