// The end of a piece of work: ARO says what it did, what it checked, what the user still has to do themselves, and
// what it recommends next (docs/FINAL_REPORT.md). What only the user can do is also worked out from the committed
// files, so a key to set or a migration to run is never left out of the report.

/** The rule both agents (ARO Code and Workspace) follow for their last message. */
export const FINAL_REPORT_RULE =
  'When the work is finished, end with a report to the user. Write it for someone who may not be a programmer, in their language, ' +
  'in this order:\n' +
  '   - What I did: the result first. For a fix, what was wrong and how it was fixed, one sentence each. For several requests, one line for each, including any you did not do and why.\n' +
  '   - What I checked: what you ran or looked at and what came out. Say plainly what is not tested yet.\n' +
  '   - What you need to do: every step only the user can do before it works, numbered and in order: what to open, where to click, the exact ' +
  'names (keys and secrets to set and where to get them, migrations to run, things to deploy, a branch or pull request to merge, a new app ' +
  'version to install, accounts, payments, store or DNS settings). Never ask for a secret in the chat. If there is nothing, say "Nothing for you to do."\n' +
  '   - What I recommend next: one to three things, the most useful first, with the reason in a few words. Offer them; don\'t start them.\n' +
  '   Use these as short bold headings when the work was more than one small change. A small change gets two or three sentences that still ' +
  'say what changed, whether it was checked and what the user must do. An answer to a question needs no report. Don\'t list every file, and ' +
  'never call something done, tested or deployed when it isn\'t.';

export interface ManualStep {
  /** What the report has to mention for this step to count as told. */
  key: string;
  /** The step in plain words. */
  text: string;
}

const MAX_STEPS = 20;
const CODE = /\.(?:dart|[cm]?[jt]sx?|vue|svelte|astro|py|rb|go|rs|java|kt|kts|swift|cs|php|ya?ml|toml|json|gradle|xml|html?)$/i;
const SKIP = /(?:^|\/)(?:test|tests|__tests__|spec|fixtures|vendor|node_modules|docs?)\/|[._-](?:test|spec)\.\w+$|(?:package-lock|composer)\.json$|(?:^|\/)pnpm-lock\.yaml$/i;

/** Settings read from the environment: process.env.X, Deno.env.get('X'), os.getenv('X'), String.fromEnvironment('X')… */
const ENV_READS: RegExp[] = [
  /\bprocess\.env\.([A-Z][A-Z0-9_]{2,})/g,
  /\bprocess\.env\[\s*['"]([A-Z][A-Z0-9_]{2,})['"]\s*\]/g,
  /\bimport\.meta\.env\.([A-Z][A-Z0-9_]{2,})/g,
  /\bDeno\.env\.get\(\s*['"]([A-Z][A-Z0-9_]{2,})['"]/g,
  /\bos\.(?:getenv\(|environ\.get\(|environ\[)\s*['"]([A-Z][A-Z0-9_]{2,})['"]/g,
  /\b(?:String|bool|int)\.fromEnvironment\(\s*['"]([A-Z][A-Z0-9_]{2,})['"]/g,
  /\b(?:dotenv|Platform)\.(?:env|environment)\[\s*['"]([A-Z][A-Z0-9_]{2,})['"]\s*\]/g,
  /\bSystem\.getenv\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
  /\bENV(?:\[|\.fetch\()\s*['"]([A-Z][A-Z0-9_]{2,})['"]/g,
  /\bos\.(?:Getenv|LookupEnv)\(\s*"([A-Z][A-Z0-9_]{2,})"/g,
];
const WORKFLOW_SECRET = /\$\{\{\s*secrets\.([A-Z][A-Z0-9_]{2,})\s*\}\}/g;
/** Set by the platform or the tools, never by the user. */
const PROVIDED = /^(?:NODE_ENV|PORT|HOST|HOME|PATH|PWD|USER|SHELL|LANG|TZ|TMPDIR|CI|DEBUG|MODE|DEV|PROD|SSR|BASE_URL|GITHUB_\w+|VERCEL(?:_\w+)?|NETLIFY|NEXT_RUNTIME|NEXT_PHASE|FLUTTER_\w+)$/;
const SUPABASE_PROVIDED = /^SUPABASE_(?:URL|ANON_KEY|SERVICE_ROLE_KEY|DB_URL|PUBLISHABLE_KEYS?|SECRET_KEYS?|JWKS)$/;

/** Values left for the user to fill in: YOUR_API_KEY, <your-domain>, REPLACE_ME. */
const PLACEHOLDER = /\b(?:YOUR|MY)_[A-Z0-9_]*(?:KEY|TOKEN|SECRET|ID|URL|DOMAIN|PASSWORD|EMAIL|PROJECT)\b|\bREPLACE_(?:ME|WITH_\w+)\b|<your[-_ ][\w -]{2,30}>/g;

const MIGRATION = /(?:^|\/)(?:migrations|db\/migrate|alembic\/versions)\/(?:.*\/)?[^/]+\.(?:sql|py|rb|[jt]s)$|(?:^|\/)prisma\/migrations\/[^/]+\/migration\.sql$/i;
const EDGE_FUNCTION = /(?:^|\/)supabase\/functions\/([^_/][^/]*)\//;
const RULES = /(?:^|\/)(firestore\.rules|storage\.rules|database\.rules\.json|firestore\.indexes\.json)$/;

const all = (text: string, patterns: RegExp[]): Set<string> => {
  const out = new Set<string>();
  for (const p of patterns) for (const m of text.matchAll(p)) out.add(m[1] ?? m[0]);
  return out;
};
const added = (before: string, after: string, patterns: RegExp[]) => {
  const old = all(before, patterns);
  return [...all(after, patterns)].filter((x) => !old.has(x));
};

/** What the user has to do by hand for these committed files to work: [before] is null for a new file, [after] for a deleted one. */
export function manualSteps(files: { path: string; before: string | null; after: string | null }[]): ManualStep[] {
  const out = new Map<string, ManualStep>();
  const add = (key: string, text: string) => { if (!out.has(key) && out.size < MAX_STEPS) out.set(key, { key, text }); };
  // Already used in one of these files before the change: it was set up earlier.
  const known = new Set(files.flatMap((f) => (f.before ? [...all(f.before, ENV_READS)] : [])));
  const migrations: string[] = [];
  const functions = new Set<string>();
  for (const { path, before, after } of files) {
    if (after === null) continue;
    if (MIGRATION.test(path)) {
      if (before === null) migrations.push(path);
      continue;
    }
    const rules = path.match(RULES);
    if (rules) add(rules[1], `Publish the new ${rules[1]} to Firebase (Firebase console, or \`firebase deploy\`).`);
    if (SKIP.test(path) || !CODE.test(path)) continue;
    const fn = path.match(EDGE_FUNCTION)?.[1];
    if (fn) functions.add(fn);
    for (const name of added(before ?? '', after, ENV_READS)) {
      if (PROVIDED.test(name) || known.has(name) || (fn && SUPABASE_PROVIDED.test(name))) continue;
      add(name, `Set \`${name}\` ${fn ? 'in your Supabase project (Edge Functions → Secrets)' : 'where your app runs (its environment variables or secrets)'}. It is read in \`${path}\`.`);
    }
    if (/(?:^|\/)\.github\/workflows\//.test(path)) {
      for (const name of added(before ?? '', after, [WORKFLOW_SECRET])) {
        if (!PROVIDED.test(name)) add(name, `Add the secret \`${name}\` on GitHub (repository Settings → Secrets and variables → Actions).`);
      }
    }
    for (const name of added(before ?? '', after, [PLACEHOLDER])) add(name, `Replace \`${name}\` with your own value in \`${path}\`.`);
  }
  if (migrations.length) {
    const names = migrations.slice(0, 5).map((p) => `\`${p}\``).join(', ') + (migrations.length > 5 ? ` and ${migrations.length - 5} more` : '');
    add('migration', `Run the new database migration${migrations.length > 1 ? 's' : ''} on your live database: ${names}.`);
  }
  for (const fn of functions) add(fn, `Deploy the changed Supabase function \`${fn}\`.`);
  return [...out.values()];
}

/** Adds steps found by a later commit; the same key is kept once. */
export function mergeSteps(a: ManualStep[] | undefined, b: ManualStep[]): ManualStep[] {
  const seen = new Set<string>();
  return [...(a ?? []), ...b].filter((s) => !seen.has(s.key) && !!seen.add(s.key)).slice(0, MAX_STEPS);
}

/** Told to the model with the commit, so the steps end up in its own words. */
export function stepsNote(steps: ManualStep[], branch?: { work: string; base: string; hasPullRequest: boolean }): string {
  const lines = steps.map((s) => `- ${s.text}`);
  if (branch && branch.work !== branch.base) {
    lines.push(branch.hasPullRequest
      ? `- Merge the pull request: until then the changes are only on ${branch.work}, not in ${branch.base}.`
      : `- The changes are on the branch ${branch.work}. They reach ${branch.base} once they are merged (offer to open a pull request).`);
  }
  if (!lines.length) return '';
  return `\n[From ARO, for your final report. The user has to do these unless you already did them in this task:]\n${lines.join('\n')}`;
}

/** The steps the final message doesn't mention. */
export function untoldSteps(steps: ManualStep[] | undefined, finalText: string): ManualStep[] {
  const said = finalText.toLowerCase();
  return (steps ?? []).filter((s) => !said.includes(s.key.toLowerCase()));
}

/** Those steps as a message of their own, after ARO's report. */
export function stepsText(steps: ManualStep[]): string {
  return `**What you still need to do**\n${steps.map((s, i) => `${i + 1}. ${s.text}`).join('\n')}`;
}

/** Steps kept in a saved state, checked. */
export function parseSteps(raw: unknown): ManualStep[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out = raw.filter((s): s is ManualStep => !!s && typeof s.key === 'string' && typeof s.text === 'string' && s.key.length > 0)
    .slice(0, MAX_STEPS).map((s) => ({ key: s.key.slice(0, 200), text: s.text.slice(0, 600) }));
  return out.length ? out : undefined;
}
