// ARO's tools for the user's connected services (docs/SERVICE_CONNECTIONS.md): Supabase databases and auth settings,
// Firebase security rules. Reading is free; every change is checked first (a test run that is rolled back, or
// Firebase's compile check), shown to the user in full, and only made after they approve it. Changes are recorded in
// the user's activity log. Background builds never get these tools.

import { unifiedDiff } from '../../diff.ts';
import type { ToolDefinition } from '../../llm/tool_chat.ts';
import type { Confirmation } from '../policy.ts';
import { FIREBASE_PROJECT, FirebaseService, MAX_RULES_CHARS, parseServiceAccount, releaseId, rulesFileName, type RulesTarget } from './firebase.ts';
import { inTransaction, MAX_SQL_CHARS, reviewSql } from './sql.ts';
import { PROJECT_REF, SECRET_SETTING, SupabaseService } from './supabase.ts';

export interface ServiceCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface ServiceDeps {
  /** Adds an entry to the user's activity log. */
  audit?: (action: string, target: string, detail: Record<string, unknown>) => Promise<unknown>;
  status?: (text: string) => void;
}

type Supa = { kind: 'supabase'; login: string; api: SupabaseService; projects?: string[] };
type Fire = { kind: 'firebase'; login: string; api: FirebaseService };

const CHANGING = ['supabase_apply_sql', 'supabase_update_auth_settings', 'firebase_deploy_rules'];
export const SERVICE_CHANGING_TOOLS = new Set(CHANGING);
const MAX_OUTPUT = 20_000;

const projectArg = { type: 'string', minLength: 10, maxLength: 40, pattern: '^[a-z0-9]+$', description: 'Project reference (the xxxx in xxxx.supabase.co).' };
const whyArg = { type: 'string', minLength: 3, maxLength: 500, description: 'What this does and why, in one or two plain sentences for the user.' };
const firebaseTarget = {
  project: { type: 'string', minLength: 5, maxLength: 30, description: 'Firebase project id. Leave out when only one Firebase project is connected.' },
  service: { type: 'string', enum: ['firestore', 'storage'] },
  database: { type: 'string', maxLength: 63, description: 'Firestore database id; leave out for (default).' },
  bucket: { type: 'string', maxLength: 222, description: 'Storage bucket, e.g. my-app.appspot.com or my-app.firebasestorage.app.' },
};

export const SUPABASE_TOOLS: ToolDefinition[] = [
  {
    name: 'supabase_projects',
    description: "Lists the user's connected Supabase projects (reference, name, region, status).",
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'supabase_query',
    description: 'Runs read-only SQL on a Supabase project (SELECT, EXPLAIN, catalog queries such as information_schema or pg_policies) ' +
      'and returns the rows as JSON. Use it to look at tables, columns, policies and data before changing anything. It cannot change anything.',
    parameters: {
      type: 'object',
      properties: { project: projectArg, sql: { type: 'string', minLength: 1, maxLength: 20_000 } },
      required: ['project', 'sql'],
      additionalProperties: false,
    },
  },
  {
    name: 'supabase_apply_sql',
    description: "Changes a Supabase project's database with SQL (tables, columns, indexes, RLS policies, functions, triggers, data). " +
      "ARO first runs it in a transaction that is rolled back; if that fails, nothing happens and you get the error. Then the user sees the " +
      'whole SQL with warnings for anything that removes data or widens access, and it runs only if they approve, in one transaction. ' +
      'Read the current schema with supabase_query first. When the repository keeps migrations (supabase/migrations), also add the same SQL ' +
      'as a migration file so the repository matches the database.',
    parameters: {
      type: 'object',
      properties: { project: projectArg, sql: { type: 'string', minLength: 1, maxLength: MAX_SQL_CHARS }, why: whyArg },
      required: ['project', 'sql', 'why'],
      additionalProperties: false,
    },
  },
  {
    name: 'supabase_auth_settings',
    description: "Reads a Supabase project's auth settings (site URL, redirect URLs, sign-up, email and provider switches, token lifetimes). Secrets are left out.",
    parameters: { type: 'object', properties: { project: projectArg }, required: ['project'], additionalProperties: false },
  },
  {
    name: 'supabase_update_auth_settings',
    description: "Changes a Supabase project's auth settings. Send only the settings to change, with the names supabase_auth_settings shows. " +
      'The user sees each old and new value and approves. Secrets (keys, passwords, tokens) are never set by ARO: tell the user to set them in the dashboard.',
    parameters: {
      type: 'object',
      properties: { project: projectArg, settings: { type: 'object', description: 'Setting name → new value.' }, why: whyArg },
      required: ['project', 'settings', 'why'],
      additionalProperties: false,
    },
  },
];

export const FIREBASE_TOOLS: ToolDefinition[] = [
  {
    name: 'firebase_rules',
    description: 'Reads the live security rules of a Firebase project. With service (firestore or storage) it returns that rules file and its ' +
      'ruleset id; without it, it lists which databases and buckets have rules.',
    parameters: {
      type: 'object',
      properties: { project: firebaseTarget.project, service: firebaseTarget.service, database: firebaseTarget.database, bucket: firebaseTarget.bucket },
      additionalProperties: false,
    },
  },
  {
    name: 'firebase_deploy_rules',
    description: 'Publishes security rules to a Firebase project (Cloud Firestore or Cloud Storage). Send the whole rules file in rules. ' +
      'Firebase compiles it first: errors come back to you and nothing is published. The user sees a diff against the live rules and approves. ' +
      'To roll back, send ruleset (an earlier ruleset id from firebase_rules or a previous publish) instead of rules. Read the live rules first, ' +
      'and when the repository has the rules file (firestore.rules, storage.rules), update it too.',
    parameters: {
      type: 'object',
      properties: {
        ...firebaseTarget,
        rules: { type: 'string', minLength: 10, maxLength: MAX_RULES_CHARS },
        ruleset: { type: 'string', maxLength: 200, pattern: '^projects/[a-z0-9-]+/rulesets/[A-Za-z0-9-]+$' },
        why: whyArg,
      },
      required: ['service', 'why'],
      additionalProperties: false,
    },
  },
];

const clip = (text: string, max = MAX_OUTPUT) => (text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text);
const show = (v: unknown) => {
  const s = JSON.stringify(v);
  return s === undefined ? 'unset' : s.length > 200 ? `${s.slice(0, 200)}…` : s;
};

export class ServiceTools {
  private readonly supabase: Supa[] = [];
  private readonly firebase: Fire[] = [];
  /** What the check before approval found, shown on the approval card. */
  private readonly prepared = new Map<string, string[]>();

  constructor(private readonly deps: ServiceDeps = {}) {}

  /** From the user's open service connections. Unknown or broken ones are skipped. */
  static from(conns: { provider: string; login: string; credential: string; status?: string }[], fetchImpl: typeof fetch = fetch, deps: ServiceDeps = {}): ServiceTools {
    const tools = new ServiceTools(deps);
    for (const c of conns) {
      if (c.status === 'needs_reauth') continue;
      if (c.provider === 'supabase') tools.supabase.push({ kind: 'supabase', login: c.login, api: new SupabaseService(c.credential, fetchImpl) });
      if (c.provider === 'firebase') {
        const key = parseServiceAccount(c.credential);
        if (typeof key !== 'string') tools.firebase.push({ kind: 'firebase', login: c.login, api: new FirebaseService(key, fetchImpl) });
      }
    }
    return tools;
  }

  get empty(): boolean {
    return !this.supabase.length && !this.firebase.length;
  }

  definitions(): ToolDefinition[] {
    return [...(this.supabase.length ? SUPABASE_TOOLS : []), ...(this.firebase.length ? FIREBASE_TOOLS : [])];
  }

  has(name: string): boolean {
    return this.definitions().some((d) => d.name === name);
  }

  definition(name: string): ToolDefinition | undefined {
    return this.definitions().find((d) => d.name === name);
  }

  /** For the system prompt. */
  promptLines(): string[] {
    if (this.empty) return [];
    const parts = [
      ...this.supabase.map((s) => `Supabase (${s.login})`),
      ...this.firebase.map((f) => `Firebase project ${f.api.project}`),
    ];
    return [
      `   Connected services: ${parts.join('; ')}. You can read them freely and change them with the user's approval ` +
      '(supabase_apply_sql, supabase_update_auth_settings, firebase_deploy_rules). Look before you change: read the schema, policies or live rules ' +
      'first, make the smallest change that does the job, and keep the repository in step (a migration file, firestore.rules). Never put secrets in SQL or rules.',
    ];
  }

  // ------------------------------------------------------------------ approval

  needsConfirmation(call: ServiceCall): Confirmation | null {
    if (!SERVICE_CHANGING_TOOLS.has(call.name)) return null;
    const a = call.args;
    const found = this.prepared.get(call.id) ?? [];
    const why = typeof a.why === 'string' ? a.why.trim() : '';
    if (call.name === 'supabase_apply_sql') {
      const sql = String(a.sql ?? '');
      const review = reviewSql(sql);
      return {
        summary: `Change the database of Supabase project ${a.project}`,
        details: [
          ...(why ? [why] : []),
          `${review.statements} statement${review.statements === 1 ? '' : 's'}${review.notTransactional ? '' : ', run in one transaction (all or nothing)'}.`,
          ...review.risks.map((r) => `⚠ ${r}`),
          ...found,
          `SQL:\n${clip(sql, 6_000)}`,
        ],
      };
    }
    if (call.name === 'supabase_update_auth_settings') {
      const asked = a.settings && typeof a.settings === 'object' ? Object.entries(a.settings as Record<string, unknown>).map(([k, v]) => `${k} → ${show(v)}`) : [];
      return { summary: `Change auth settings of Supabase project ${a.project}`, details: [...(why ? [why] : []), ...(found.length ? found : asked)] };
    }
    const target = this.targetOf(a);
    return {
      summary: a.ruleset
        ? `Roll back ${target.service === 'firestore' ? 'Firestore' : 'Storage'} rules in Firebase project ${this.fireFor(a)?.api.project ?? a.project ?? ''}`
        : `Publish ${target.service === 'firestore' ? 'Firestore' : 'Storage'} rules to Firebase project ${this.fireFor(a)?.api.project ?? a.project ?? ''}`,
      details: [...(why ? [why] : []), ...found],
    };
  }

  /**
   * Checked before the user is asked, so nobody approves something that would fail: the SQL is run in a transaction
   * that is rolled back, settings are compared with the live ones, rules are compiled and diffed. Returns why it
   * can't be done, or null (and keeps what it found for the approval card).
   */
  async precheck(call: ServiceCall): Promise<string | null> {
    if (!SERVICE_CHANGING_TOOLS.has(call.name)) return null;
    const a = call.args;
    if (call.name === 'supabase_apply_sql') {
      const sql = String(a.sql ?? '');
      const supa = await this.supaFor(String(a.project));
      const review = reviewSql(sql);
      if (review.readOnly) return 'That SQL only reads. Use supabase_query for it.';
      if (review.notTransactional) {
        this.prepared.set(call.id, [`It couldn't be tried first: ${review.notTransactional}. If it fails part-way, earlier statements stay.`]);
        return null;
      }
      try {
        await supa.api.query(String(a.project), inTransaction(sql, 'rollback'), false);
      } catch (err) {
        return `Not run, and the user wasn't asked: a test run (rolled back) failed: ${err instanceof Error ? err.message : err}. Fix the SQL and try again.`;
      }
      this.prepared.set(call.id, ['A test run inside a transaction that was rolled back worked.']);
      return null;
    }
    if (call.name === 'supabase_update_auth_settings') {
      const settings = this.settingsArg(a);
      if (typeof settings === 'string') return settings;
      const supa = await this.supaFor(String(a.project));
      const live = await supa.api.authSettings(String(a.project));
      const unknown = Object.keys(settings).filter((k) => !(k in live));
      if (unknown.length) return `Unknown setting${unknown.length === 1 ? '' : 's'}: ${unknown.join(', ')}. Read them with supabase_auth_settings first.`;
      const changes = Object.entries(settings).filter(([k, v]) => JSON.stringify(live[k]) !== JSON.stringify(v));
      if (!changes.length) return 'Those settings already have these values: nothing to change.';
      this.prepared.set(call.id, changes.map(([k, v]) => `${k}: ${show(live[k])} → ${show(v)}`));
      return null;
    }
    // firebase_deploy_rules
    const fire = this.fireFor(a);
    if (!fire) return this.firebaseMissing(a);
    const target = this.targetOf(a);
    try {
      releaseId(target);
    } catch (err) {
      return err instanceof Error ? err.message : 'Invalid target.';
    }
    const live = await fire.api.liveRules(target);
    let next: string;
    const notes: string[] = [];
    if (typeof a.ruleset === 'string') {
      if (typeof a.rules === 'string') return 'Send rules or ruleset, not both.';
      if (!a.ruleset.startsWith(`projects/${fire.api.project}/rulesets/`)) return 'That ruleset belongs to another project.';
      if (live?.ruleset === a.ruleset) return 'That ruleset is already live.';
      next = await fire.api.rulesetSource(a.ruleset);
      notes.push(`Goes back to ruleset ${a.ruleset.split('/').pop()}.`);
    } else if (typeof a.rules === 'string') {
      next = a.rules;
      const issues = await fire.api.test(target, next);
      const errors = issues.filter((i) => i.severity === 'ERROR');
      if (errors.length) {
        return `Not published, and the user wasn't asked: Firebase found errors in the rules:\n${errors.slice(0, 10).map((i) => `- line ${i.line ?? '?'}: ${i.description}`).join('\n')}\nFix them and try again.`;
      }
      if (issues.length) notes.push(...issues.slice(0, 5).map((i) => `${i.severity.toLowerCase()} on line ${i.line ?? '?'}: ${i.description}`));
      notes.push('Firebase compiled the rules: no errors.');
    } else {
      return 'Send the rules file in rules, or a ruleset id to roll back to.';
    }
    if (live && live.source === next) return 'These rules are already live: nothing to publish.';
    if (live) notes.push(`The live ruleset (${live.ruleset.split('/').pop()}) is kept, so this can be rolled back.`);
    else notes.push(`${target.service === 'firestore' ? 'This database' : 'This bucket'} has no rules published yet.`);
    notes.push(`Changes:\n${unifiedDiff(rulesFileName(target), live?.source ?? null, next, 3, 200)}`);
    this.prepared.set(call.id, notes);
    return null;
  }

  // ------------------------------------------------------------------ running

  async call(call: ServiceCall): Promise<string> {
    const a = call.args;
    switch (call.name) {
      case 'supabase_projects': {
        const lines: string[] = [];
        for (const s of this.supabase) {
          const projects = await s.api.projects();
          s.projects = projects.map((p) => p.id);
          lines.push(`${s.login}:`, ...(projects.length ? projects.map((p) => `- ${p.id} — ${p.name}${p.region ? ` (${p.region}` : ''}${p.status ? `, ${p.status})` : p.region ? ')' : ''}`) : ['- (no projects)']));
        }
        return lines.join('\n');
      }
      case 'supabase_query': {
        const supa = await this.supaFor(String(a.project));
        const rows = await supa.api.query(String(a.project), String(a.sql), true);
        return rows.length ? `${rows.length} row${rows.length === 1 ? '' : 's'}:\n${clip(JSON.stringify(rows, null, 1))}` : 'No rows.';
      }
      case 'supabase_apply_sql': {
        const project = String(a.project);
        const sql = String(a.sql);
        const supa = await this.supaFor(project);
        const review = reviewSql(sql);
        this.deps.status?.(`Changing the database of ${project}…`);
        const rows = await supa.api.query(project, review.notTransactional ? sql : inTransaction(sql, 'commit'), false);
        await this.deps.audit?.('service.sql_applied', `supabase:${project}`, {
          statements: review.statements, risks: review.risks.slice(0, 4), why: String(a.why ?? '').slice(0, 300), sql: sql.slice(0, 1_000),
        });
        return `Done: ${review.statements} statement${review.statements === 1 ? '' : 's'} applied to ${project}.` +
          (rows.length ? `\nResult:\n${clip(JSON.stringify(rows, null, 1), 4_000)}` : '') +
          '\nIf the repository keeps migrations, add this SQL as a migration file too.';
      }
      case 'supabase_auth_settings': {
        const supa = await this.supaFor(String(a.project));
        return clip(JSON.stringify(await supa.api.authSettings(String(a.project)), null, 1));
      }
      case 'supabase_update_auth_settings': {
        const settings = this.settingsArg(a);
        if (typeof settings === 'string') throw new Error(settings);
        const project = String(a.project);
        const supa = await this.supaFor(project);
        await supa.api.updateAuthSettings(project, settings);
        await this.deps.audit?.('service.settings_changed', `supabase:${project}`, { settings: Object.keys(settings), why: String(a.why ?? '').slice(0, 300) });
        return `Done: changed ${Object.keys(settings).join(', ')} on ${project}.`;
      }
      case 'firebase_rules': {
        const fire = this.fireFor(a);
        if (!fire) throw new Error(this.firebaseMissing(a));
        if (!a.service) {
          const releases = await fire.api.releases();
          return releases.length
            ? `Rules in ${fire.api.project}:\n${releases.map((r) => `- ${r.id} → ruleset ${r.ruleset.split('/').pop()}`).join('\n')}`
            : `${fire.api.project} has no published rules.`;
        }
        const live = await fire.api.liveRules(this.targetOf(a));
        return live ? `Live ruleset: ${live.ruleset}\n\n${clip(live.source)}` : 'No rules are published for this yet.';
      }
      case 'firebase_deploy_rules': {
        const fire = this.fireFor(a);
        if (!fire) throw new Error(this.firebaseMissing(a));
        const target = this.targetOf(a);
        const release = releaseId(target);
        this.deps.status?.(`Publishing rules to ${fire.api.project}…`);
        let out: { ruleset: string; previous: string | null };
        if (typeof a.ruleset === 'string') {
          if (!a.ruleset.startsWith(`projects/${fire.api.project}/rulesets/`)) throw new Error('That ruleset belongs to another project.');
          out = { ruleset: a.ruleset, previous: await fire.api.point(target, a.ruleset) };
        } else {
          // Compiled again: the rules may have been approved a while ago, but they are the same text.
          const errors = (await fire.api.test(target, String(a.rules))).filter((i) => i.severity === 'ERROR');
          if (errors.length) throw new Error(`Not published: Firebase found errors: ${errors.map((i) => `line ${i.line ?? '?'}: ${i.description}`).join('; ')}`);
          out = await fire.api.release(target, String(a.rules));
        }
        await this.deps.audit?.(typeof a.ruleset === 'string' ? 'service.rules_rolled_back' : 'service.rules_released', `firebase:${fire.api.project}/${release}`, {
          ruleset: out.ruleset, previous: out.previous, why: String(a.why ?? '').slice(0, 300),
        });
        return `Published: ${release} in ${fire.api.project} now uses ${out.ruleset}.` +
          (out.previous ? ` The previous ruleset was ${out.previous}; to roll back, publish with ruleset set to it.` : '');
      }
      default:
        throw new Error(`Unknown tool "${call.name}".`);
    }
  }

  // ------------------------------------------------------------------ helpers

  private async supaFor(project: string): Promise<Supa> {
    if (!PROJECT_REF.test(project)) throw new Error('That is not a Supabase project reference. List them with supabase_projects.');
    if (this.supabase.length === 1) return this.supabase[0];
    for (const s of this.supabase) {
      s.projects ??= (await s.api.projects().catch(() => [])).map((p) => p.id);
      if (s.projects.includes(project)) return s;
    }
    throw new Error(`No connected Supabase account has project ${project}. List them with supabase_projects.`);
  }

  private fireFor(a: Record<string, unknown>): Fire | undefined {
    if (typeof a.project === 'string' && a.project) return this.firebase.find((f) => f.api.project === a.project);
    return this.firebase.length === 1 ? this.firebase[0] : undefined;
  }

  private firebaseMissing(a: Record<string, unknown>): string {
    const known = this.firebase.map((f) => f.api.project).join(', ');
    if (typeof a.project === 'string' && a.project && !FIREBASE_PROJECT.test(a.project)) return 'That is not a Firebase project id.';
    return typeof a.project === 'string' && a.project
      ? `Firebase project ${a.project} isn't connected (connected: ${known}). The user can connect it in Settings → Connections.`
      : `Name the Firebase project (connected: ${known}).`;
  }

  private targetOf(a: Record<string, unknown>): RulesTarget {
    return {
      service: a.service === 'storage' ? 'storage' : 'firestore',
      database: typeof a.database === 'string' && a.database ? a.database : undefined,
      bucket: typeof a.bucket === 'string' && a.bucket ? a.bucket : undefined,
    };
  }

  private settingsArg(a: Record<string, unknown>): Record<string, unknown> | string {
    const s = a.settings;
    if (!s || typeof s !== 'object' || Array.isArray(s)) return 'Send settings as an object of setting name → new value.';
    const entries = Object.entries(s as Record<string, unknown>);
    if (!entries.length) return 'Name at least one setting to change.';
    if (entries.length > 30) return 'Change at most 30 settings at once.';
    const secret = entries.map(([k]) => k).filter((k) => SECRET_SETTING.test(k));
    if (secret.length) return `ARO doesn't set secrets (${secret.join(', ')}). Ask the user to set them in the Supabase dashboard.`;
    if (entries.some(([k, v]) => !/^[a-z0-9_]{1,80}$/.test(k) || (v !== null && typeof v === 'object'))) return 'Setting names are snake_case and values are plain (text, number, true/false or null).';
    return Object.fromEntries(entries);
  }
}
