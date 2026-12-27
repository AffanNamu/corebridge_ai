// The look of an old video tape (docs/VIDEO_PIPELINE.md, "The look of an old tape"): does a request ask for it, and how strong? The sandbox
// runs the finished video through it (infra/sandbox/handler.py, _tape), so it works the same for every kind of ARO video.
// Only the look counts, never the subject: "explain how a VHS recorder works" and "our shop opened in the 1990s" ask for nothing.

export const TAPES = ['tape_light', 'tape', 'tape_worn'] as const;
export type Tape = (typeof TAPES)[number];
export const isTape = (v: unknown): v is Tape => TAPES.includes(v as Tape);

const DECADE = String.raw`(?:the |early |late |mid[- ]?)*(?:(?:19)?[89]0['’]?s|eighties|nineties)`;
const THING = String.raw`(?:(?:vhs|betamax)(?: (?:video ?)?(?:tapes?|cassettes?|videos?))?|(?:old |retro |vintage |analog(?:ue)? )*(?:video ?)?(?:tapes?|cassettes?)|(?:old |retro |vintage )*(?:camcorders?|home videos?|home movies?)|(?:old |retro |analog(?:ue)? )+(?:tv|television|video)s?|crt(?: tv| screen| monitor)?)`;
const ERA = String.raw`(?:(?:${DECADE} |old |retro |vintage )*${THING}|${DECADE}(?: (?:tv|television|video|camera|film|movie)s?)?)`;
const KIND = String.raw`(?:(?:style|look|looking|effects?|filters?|vibes?|feel|feeling|aesthetics?|quality|recordings?|footage|glitch(?:es)?|noise|lines)\b ?)+`;
const HOW = String.raw`(?:very |really |slightly |a (?:bit|little) |light(?:ly)? |subtle |soft |slight |strong(?:ly)? |heavy |heavily |badly |worn(?:[- ]out)? |damaged |broken |bad |glitchy |real )*`;
const MADE = String.raw`(?:shot|filmed|recorded|made|taken|captured|played|come|coming|came|is|was|were)`;
const ASK = [
  // "VHS style", "a worn 90s tape look"
  String.raw`(?:in |with |using |add |as )?(?:(?:a|an|the|some) )?${HOW}${ERA}[- ]${KIND}`,
  // "look like an old tape", "make it feel like it was recorded in the 90s"
  String.raw`(?:(?:look(?:s|ing)?|feel(?:s|ing)?|be|seem|appear) )?(?:just |exactly |more |kind of )?(?:like|as if|as though) (?:(?:it(?:'s| is| was| were)?|they (?:are|were)|something|a|an|one|video|film) )*(?:${MADE} )*(?:(?:on|in|from|with|by|of|off) )?(?:(?:a|an|the|my|your) )?${HOW}${ERA}`,
  // "shot on VHS", "recorded on an old camcorder"
  String.raw`(?:shot|filmed|recorded|captured) (?:on|with) (?:(?:a|an|the) )?${HOW}(?:old |retro |vintage |${DECADE} )*(?:vhs|camcorder|video ?(?:tape|cassette)|tape)`,
  // "in the style of 90s home videos"
  String.raw`(?:in )?(?:the |a )?(?:style|look|feel|quality|spirit) of (?:(?:a|an|the) )?${HOW}${ERA}`,
].map((s) => new RegExp(String.raw`(?<![\w'-])${s}(?![\w-])`, 'i'));
const OFF = /\b(?:no|not|without|remove|drop|delete|undo|stop|take (?:off|away|out)|get rid of|turn off|don'?t (?:want|use|add|make)|never|less of)\b[^.!?;,]{0,24}$/i;
const LIGHT = /\b(?:light(?:ly)?|slight(?:ly)?|subtle|soft(?:ly)?|a (?:bit|little)|little|gentle|small)\b/i, WORN = /\b(?:worn|damaged|broken|bad(?:ly)?|heavy|heavily|strong(?:ly)?|very|really|glitch\w*|destroyed|ruined|extreme(?:ly)?)\b/i;

/** The look asked for ('none': to take it away), and the text without those words. */
export function readTape(text: string): { tape: Tape | 'none' | null; rest: string } {
  const t = text.replace(/[’`]/g, "'");
  for (const re of ASK) {
    const m = t.match(re);
    if (!m) continue;
    const before = t.slice(0, m.index!), off = before.match(OFF);
    const start = off ? off.index! : m.index!, near = `${before.slice(-18)}${m[0]}`;
    const rest = `${t.slice(0, start)} ${t.slice(m.index! + m[0].length)}`;
    return { tape: off ? 'none' : WORN.test(near) ? 'tape_worn' : LIGHT.test(near) ? 'tape_light' : 'tape', rest };
  }
  return { tape: null, rest: text };
}

/** What a job's video gets: what was chosen, else what the request says. */
export function tapeOf(input: Record<string, unknown>, brief: string): Tape | undefined {
  if (input.tape !== undefined) return isTape(input.tape) ? input.tape : undefined;
  const { tape } = readTape(brief);
  return isTape(tape) ? tape : undefined;
}

/** What came of it, in words for the user: nothing when nobody asked or it worked. */
export const tapeNote = (asked: Tape | undefined, made: { look?: string } | undefined): string[] => (asked && !made?.look ? ['The old-tape look could not be added, so this video is clean. Ask again to try it once more.'] : []);
