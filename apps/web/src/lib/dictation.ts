// Joins what the browser's speech recognition hears across its own restarts, so nothing said before a pause is
// lost. Browsers end recognition after a silence; MicButton starts it again at once. Each session reports only its
// own words, and words still "interim" when a session ends are never sent as final. The old code kept only finals,
// so a pause could delete what was just said. Here a session's latest words (final or not) are kept when it ends,
// and the pause becomes a comma unless the words already end with punctuation.
export class DictationBuffer {
  private kept = '';
  private live = '';
  private sessionId = 0;

  get session(): number { return this.sessionId; }
  get text(): string { return join(this.kept, this.live); }

  reset(): void { this.kept = ''; this.live = ''; this.sessionId++; }

  /** The browser ended the session at a pause: keep its words and start a new session. */
  nextSession(): number {
    if (this.live) {
      this.kept = join(this.kept, this.live);
      this.live = '';
      if (!/[.,!?;:…]$/.test(this.kept)) this.kept += ',';
    }
    return ++this.sessionId;
  }

  /** The whole text heard so far in session [from]; null when it is from an old session. */
  result(from: number, words: string): string | null {
    if (from !== this.sessionId) return null;
    this.live = words.replace(/\s+/g, ' ').trim();
    return this.text;
  }
}

function join(a: string, b: string): string { return !a ? b : !b ? a : `${a} ${b}`; }
