// Chat modes: one tap in the composer changes how ARO answers (the idea of behaviour modes comes
// from SuperClaude, MIT; the wording is ARO's). "short" also caps the answer length, which saves cost.

export type ChatMode = 'brainstorm' | 'teach' | 'short';

export const CHAT_MODES: Record<ChatMode, { label: string; maxTokens?: number; instructions: string }> = {
  brainstorm: {
    label: 'Brainstorm',
    instructions: [
      'MODE: Brainstorm. Help the user explore, not decide too early.',
      '- Give 6–10 varied ideas, from safe to bold, each in one or two lines, as a numbered list.',
      '- Mix angles (audience, price, format, tech, place); avoid near-duplicates.',
      '- Then name the 2–3 strongest and say why in one line each, and end with one question that would help narrow them down.',
      '- No long essays, and no judging ideas harshly while listing them.',
    ].join('\n'),
  },
  teach: {
    label: 'Teach me',
    instructions: [
      'MODE: Teach me. The user wants to understand, not just get the answer.',
      '- Start from what a beginner already knows, then build up in small steps with plain words.',
      '- Use one concrete everyday example, and define any technical word the first time it appears.',
      '- Show the reasoning step by step; for maths or code, walk through it.',
      '- End with a short check question (and its answer hidden after "Answer:") so they can test themselves.',
    ].join('\n'),
  },
  short: {
    label: 'Short answers',
    maxTokens: 350,
    instructions: [
      'MODE: Short answers. Answer in at most 3 sentences or 5 short bullets.',
      '- Lead with the answer itself; no introductions, no restating the question, no closing offers.',
      '- If the question really needs more, give the short answer and say "Ask for more detail if you want it."',
    ].join('\n'),
  },
};

export function parseChatMode(raw: unknown): ChatMode | undefined {
  return typeof raw === 'string' && raw in CHAT_MODES ? (raw as ChatMode) : undefined;
}
