/**
 * Progress notes: the short sentences an agent writes between its steps ("Found it: the token is read before login
 * finishes, in auth.ts line 42. Fixing it now." → steps → "Fixed. Now let me run the tests."). The app shows them
 * between the step groups, so the user can follow the work like a colleague thinking aloud.
 */

/** The rule both agents (ARO Code and Workspace) follow. */
export const PROGRESS_NOTES_RULE =
  'Talk the user through your work as you go, like a colleague thinking aloud. In the same reply as your next tool calls, ' +
  'write one or two short plain sentences (no headings or lists) at these moments:\n' +
  '   - before you start: what you will look at first and why ("Let me look at the login flow first, since the crash happens after sign-in.");\n' +
  '   - when you find something: what, where (file and line) and what it means ("Found it: auth.ts line 42 reads the token before login finishes, so user is null.");\n' +
  '   - after a change: what you fixed and what you will check next ("Fixed the null check. Now let me run the tests to make sure nothing else breaks.");\n' +
  '   - when a check fails or something blocks you: say so and what you will try instead ("The test still fails, so it is not only the null check. Let me check the token refresh.").\n' +
  '   Write a note whenever the last results changed what you know. Use the user\'s language. No filler ("Great!", "Sure!") and no repeating earlier notes.\n' +
  '   A note about what you will do next goes in the SAME reply as the tool call that does it. A reply with no tool call ends your turn, ' +
  'so never end with "let me check…" or "next I will…": either make the call now, or give the user your final answer.\n' +
  '   Never stop to ask "Would you like me to proceed?" for work the user already asked for: do it. Steps that need approval ask ' +
  'the user by themselves. Stop only when the work is done, or when you need a decision or something only the user can do.';

/** After this many tool-call replies in a row without a note, the model is reminded. */
export const SILENT_TURNS_BEFORE_NUDGE = 2;

export const PROGRESS_NOTE_NUDGE =
  '\n\n[From ARO, not from the tool: the user has seen several steps without a note from you. Before your next tool calls, ' +
  'write one or two sentences: what you found so far and what you will do next.]';

/** Counts tool-call replies without text; resets when the model writes a note. */
export class SilenceCounter {
  private silent = 0;

  /** Call once per model reply. Returns true when the next tool results should carry the reminder. */
  observe(text: string, toolCalls: number): boolean {
    if (toolCalls === 0 || text.trim().length >= 12) {
      this.silent = 0;
      return false;
    }
    this.silent++;
    if (this.silent >= SILENT_TURNS_BEFORE_NUDGE) {
      this.silent = 0;
      return true;
    }
    return false;
  }
}

/** Adds the reminder to the last tool result (once). */
export function withNudge<T extends { content: string }>(results: T[]): T[] {
  if (!results.length) return results;
  const last = results[results.length - 1];
  if (last.content.endsWith(PROGRESS_NOTE_NUDGE)) return results;
  return [...results.slice(0, -1), { ...last, content: last.content + PROGRESS_NOTE_NUDGE }];
}

/**
 * Follow-through: a reply that says what it will do next ("Now let me run the tests.") but has no tool call ran
 * nothing, and the run used to end there, so the user saw "let me check…" and then silence. When a reply ends that
 * way, the agent is sent back once or twice to actually do it (or to give its final answer if the work is done), and
 * the user sees "Continuing…". A reply that ends with a question, or "let me know…", is a real ending and is left alone.
 */
export const FOLLOW_THROUGH_PREFIX = '[From ARO, not from the user:';

/** Replies with no tool call that may be sent back in a row before the run is allowed to end. */
export const MAX_FOLLOW_THROUGH = 2;

const ENDINGS = /\b(let me know|feel free|if you('d| would)? (like|want)|would you like|do you want|shall i|should i|happy to help|hope (this|that) helps)\b/i;
const PROMISES = new RegExp(
  [
    "\\blet(?:'s| me)\\b(?! know)",
    "\\bi(?:'ll| will| am going to|'m going to| need to| should)\\s+(?:now\\s+|next\\s+|first\\s+|also\\s+|then\\s+)?(?:check|look|run|read|open|search|find|fix|try|test|verify|inspect|update|edit|add|write|create|see|start|install|build|commit|push|make|review|go)\\b",
    '\\b(?:next|now),?\\s+i\\b',
    '\\b(?:checking|looking|running|searching|reading|opening|fixing|installing|building|testing|trying)\\b[^.!?]*(?:now|next|\\.{3}|…)',
  ].join('|'),
  'i',
);

/** True when [text] ends by announcing more work instead of finishing or asking the user. */
export function promisesMoreWork(text: string): boolean {
  const t = text.trim();
  if (!t || t.endsWith('?')) return false;
  // Only the end counts: the last two sentences (an earlier "let me check" that was followed by the answer is fine).
  const tail = t.split(/(?<=[.!?…:])\s+/).slice(-2).join(' ').slice(-320);
  if (ENDINGS.test(tail)) return false;
  return PROMISES.test(tail) || /[:…]$|\.\.\.$/.test(t);
}

/** The note that sends the agent back to do what it said. */
export function followThroughNote(text: string): string {
  const said = text.trim().split(/(?<=[.!?…:])\s+/).slice(-1)[0].slice(0, 200);
  return `${FOLLOW_THROUGH_PREFIX} your last reply said "${said}" but called no tool, so nothing ran.] ` +
    'Do that step now with a tool call. If the work is actually finished, give your final answer to the user instead.';
}

const PERMISSION = /\b(?:would you like (?:me )?to|(?:do )?you want me to|shall i|should i|may i|can i|is it ok(?:ay)? (?:if i|to))\b[^?]*\b(?:proceed|continue|go ahead|go on|start|begin|carry on|move on|keep going|do (?:this|that|it|these|so))\b[^?]*\?$/i;

/** True when [text] ends by asking only for a go-ahead ("Would you like me to proceed?"), not for a choice. */
export function asksToProceed(text: string): boolean {
  const last = text.trim().split(/(?<=[.!?…:])\s+|\n+/).slice(-1)[0] ?? '';
  return PERMISSION.test(last) && !/\bor\b/i.test(last);
}

const NON_STOP = /\bnon[- ]?stop\b|\b(?:don'?t|do not|never) (?:stop|ask)\b|\bstop asking\b|\bwithout (?:stopping|asking)\b|\buntil (?:you(?:'re| are)? |it(?:'s| is) )?(?:done|finish(?:ed)?|complete)\b|\bkeep (?:going|working)\b/i;
const ASK_FIRST = /\bask me (?:first|before)\b|\bwait for (?:me|my)\b|\bstop (?:after|before|and (?:ask|wait))\b/i;
const GO_AHEAD = /^\s*(?:yes|yeah|yep|ok|okay|sure|go|proceed|continue|do it|start|approved?)\b/i;

/** The user already said to go on: the newest message is a yes, or they asked for non-stop work and didn't take it back. */
export function userSaidGoOn(userTexts: string[]): boolean {
  const newest = userTexts[userTexts.length - 1]?.trim() ?? '';
  if (GO_AHEAD.test(newest) && !newest.endsWith('?') && !ASK_FIRST.test(newest)) return true;
  for (let i = userTexts.length - 1; i >= 0; i--) {
    if (NON_STOP.test(userTexts[i])) return true;
    if (ASK_FIRST.test(userTexts[i])) return false;
  }
  return false;
}

/** One message's say about non-stop work: true (don't stop, don't ask), false (ask me first), or null (says nothing about it). */
export function nonStopSays(text: string): boolean | null {
  return NON_STOP.test(text) ? true : ASK_FIRST.test(text) ? false : null;
}

/** What the user typed in this session (not ARO's own notes), oldest first. */
export function userTexts(transcript: { role: string; text?: string }[]): string[] {
  return transcript.filter((m) => m.role === 'user' && !!m.text && !isAroNote(m.text)).map((m) => m.text!);
}

const GO_ON_NOTE = `${FOLLOW_THROUGH_PREFIX} the user already told you to go ahead, so don't ask again.] ` +
  'Do the work now with tool calls, and stop only when it is done or when you need something only the user can do.';

/** Counts replies that announced work without doing it; resets when a tool is called. */
export class FollowThrough {
  private count = 0;

  /** Call once per model reply. Returns the note to send back, or null when the run may end (or keep going as usual). */
  check(text: string, toolCalls: number, goOn = false): string | null {
    if (toolCalls > 0) {
      this.count = 0;
      return null;
    }
    if (this.count >= MAX_FOLLOW_THROUGH) return null;
    const asks = goOn && asksToProceed(text);
    if (!asks && !promisesMoreWork(text)) return null;
    this.count++;
    return asks ? GO_ON_NOTE : followThroughNote(text);
  }
}

/** A user turn in the transcript that ARO added (follow-through), not something the user typed. */
export function isAroNote(text: string | undefined): boolean {
  return !!text?.startsWith(FOLLOW_THROUGH_PREFIX);
}
