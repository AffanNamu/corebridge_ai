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
  'so never end with "let me check…" or "next I will…": either make the call now, or give the user your final answer.';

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

/** Counts replies that announced work without doing it; resets when a tool is called. */
export class FollowThrough {
  private count = 0;

  /** Call once per model reply. Returns the note to send back, or null when the run may end (or keep going as usual). */
  check(text: string, toolCalls: number): string | null {
    if (toolCalls > 0) {
      this.count = 0;
      return null;
    }
    if (this.count >= MAX_FOLLOW_THROUGH || !promisesMoreWork(text)) return null;
    this.count++;
    return followThroughNote(text);
  }
}

/** A user turn in the transcript that ARO added (follow-through), not something the user typed. */
export function isAroNote(text: string | undefined): boolean {
  return !!text?.startsWith(FOLLOW_THROUGH_PREFIX);
}
