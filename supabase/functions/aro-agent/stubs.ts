// Unfinished code: a model that runs out of patience writes "// ... rest of the code", "TODO: implement" or a button
// that does nothing, and says the job is done. The lines a change ADDS are checked for that, when a file is written
// (a note in the result) and before a commit (held back at most twice), so the user gets complete code.

export interface Stub {
  path: string;
  line: number;
  text: string;
}

/** Commits held back in a row for unfinished code before the agent may commit anyway. */
export const MAX_STUB_ROUNDS = 2;

const CODE = /\.(?:dart|[cm]?[jt]sx?|vue|svelte|astro|py|rb|go|rs|java|kt|kts|swift|cs|php|c|cc|cpp|h|hpp|m|mm|scala|ex|exs|lua|sql|html?|css|scss|sh)$/i;
const COMMENT = String.raw`(?:\/\/|\/\*|#|--|<!--|\{\/\*|\*)`;

const STUBS: RegExp[] = [
  // "// ... rest of the code", "/* existing code */", "# (same as before)"
  new RegExp(`${COMMENT}.*(?:\\.{3}|…)?\\s*\\(?\\b(?:rest of (?:the|your|this)|remaining (?:code|fields|methods|items|screens|widgets|routes)|(?:existing|previous|other|original) (?:code|methods|imports|logic|routes|fields) (?:here|remains?|stays?|unchanged|goes)|same as (?:before|above)|code (?:remains|unchanged|omitted)|omitted for brevity)\\b`, 'i'),
  new RegExp(`${COMMENT}\\s*(?:\\.{3}|…)\\s*(?:existing|rest|other|more|remaining|same|and so on|etc)\\b`, 'i'),
  // "TODO: implement", "FIXME add the call", "// implement this"
  new RegExp(`${COMMENT}.*\\b(?:TODO|FIXME)\\b.*\\b(?:implement|add|build|create|write|connect|wire|handle|navigate|replace|call|finish|complete|fetch|load|save|integrate)`, 'i'),
  new RegExp(`${COMMENT}\\s*(?:implement|add|put|write|insert|place)\\b.{0,60}\\b(?:here|later|logic|functionality)\\b`, 'i'),
  new RegExp(`${COMMENT}\\s*(?:your|actual|real)\\b.{0,40}\\b(?:here|goes here)\\b`, 'i'),
  new RegExp(`${COMMENT}.*\\b(?:in a real (?:app|application|project|implementation)|for (?:now|demo purposes),? (?:we|just|this|return)|not (?:yet )?implemented|stub(?:bed)?(?: out)?\\b|dummy implementation|placeholder (?:for|implementation|logic|screen|page))`, 'i'),
  // Code that says it is not written.
  /\bthrow\s+(?:new\s+)?(?:UnimplementedError|NotImplementedError|NotImplementedException|UnsupportedOperationException)\b/,
  /\bthrow\s+(?:new\s+)?(?:Error|Exception)\(\s*['"`](?:not (?:yet )?implemented|todo)/i,
  /\braise\s+NotImplementedError\b/,
  /\b(?:todo!|unimplemented!)\(/,
  // A button that does nothing but describe what it should do: onPressed: () { // Navigate to signup }
  /\bon(?:Pressed|Tap|Click|Submit|Press)\s*[:=]\s*\{?\s*(?:async\s*)?\(\w*\)\s*(?:async\s*)?(?:=>)?\s*\{\s*(?:\/\*.*\*\/\s*)?\}/,
];
/** "// Navigate to signup screen" as the whole body of a handler: only a stub when the next line closes it. */
const DESCRIBES = new RegExp(`^\\s*${COMMENT}\\s*(?:navigate|go|open|show|handle|call|send|submit|save|load|fetch|log|sign|delete|update)\\b`, 'i');
const OPENS_HANDLER = /\bon(?:Pressed|Tap|Click|Submit|Press)\b.*\{\s*$/;

/** The unfinished lines in [content] that were not already in [before]. */
export function findStubs(path: string, content: string | null, before: string | null = null): Stub[] {
  if (!content || !CODE.test(path) || /(?:^|\/)(?:test|tests|__tests__|spec|fixtures|vendor|node_modules)\//i.test(path) || /[._-](?:test|spec)\.\w+$/i.test(path)) return [];
  const old = new Set((before ?? '').split('\n').map((l) => l.trim()));
  const lines = content.split('\n');
  const out: Stub[] = [];
  for (const [i, line] of lines.entries()) {
    const t = line.trim();
    if (!t || t.length > 400) continue;
    // An empty handler can span three lines: "onPressed: () {" / "// Navigate to signup" / "},".
    const emptyHandler = DESCRIBES.test(line) && OPENS_HANDLER.test(lines[i - 1] ?? '') && /^\s*\}/.test(lines[i + 1] ?? '');
    if (old.has(t) && !emptyHandler) continue;
    if (emptyHandler && old.has(t) && old.has((lines[i - 1] ?? '').trim())) continue;
    if (emptyHandler || STUBS.some((r) => r.test(line))) out.push({ path, line: i + 1, text: t.slice(0, 160) });
    if (out.length >= 20) break;
  }
  return out;
}

export function formatStubs(stubs: Stub[], max = 12): string {
  const shown = stubs.slice(0, max).map((s) => `- ${s.path}:${s.line}: ${s.text}`);
  return [...shown, ...(stubs.length > max ? [`- … and ${stubs.length - max} more`] : [])].join('\n');
}
