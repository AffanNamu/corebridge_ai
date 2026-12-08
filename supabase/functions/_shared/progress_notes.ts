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
  '   Write a note whenever the last results changed what you know. Use the user\'s language. No filler ("Great!", "Sure!") and no repeating earlier notes.';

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
