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
}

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
const SONG = /\b(make|create|compose|produce|generate|record)\b[^.?!\n]{0,40}\b(song|track|beat|nasheed|anthem|jingle)\b/i;
const VIDEO = /\b(make|create|produce|generate|shoot|edit)\b[^.?!\n]{0,40}\b(video|film|movie|animation|commercial|music video|short)\b/i;

/** The plan for a request, or null when chat should simply answer it. */
export function proposePlan(text: string): PlanProposal | null {
  const t = text.trim();
  if (t.length < 12 || t.length > 4_000 || HOW_TO.test(t)) return null;

  if (VIDEO.test(t)) {
    return {
      title: `Video: ${topic(t)}`,
      summary: 'ARO writes the script and shot list now. Turning it into a finished video needs the Video Studio, which is not available yet.',
      notes: ['Generating and editing the video itself: the Video Studio is coming soon.'],
      jobs: [{ engine: 'text.document', title: 'Write the video script', input: { brief: t, kind: 'script' } }],
      intro: "I can't make the video itself yet, but I can write the script and shot list for it now, in the background. Here's the plan:",
    };
  }
  if (SONG.test(t)) {
    return {
      title: `Song: ${topic(t)}`,
      summary: 'ARO writes the lyrics now. Producing the music needs the Music Studio, which is not available yet.',
      notes: ['Producing the music and vocals: the Music Studio is coming soon.'],
      jobs: [{ engine: 'text.document', title: 'Write the lyrics', input: { brief: t, kind: 'lyrics' } }],
      intro: "I can't produce the music yet, but I can write the lyrics for it now, in the background. Here's the plan:",
    };
  }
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
