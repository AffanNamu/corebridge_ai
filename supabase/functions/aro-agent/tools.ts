// The tools the ARO coding agent can use inside a user's GitHub repo.
// File edits are staged in AgentState.pending and land on GitHub as ONE
// commit when the agent calls commit_and_push.

import { type FileChanges, GitHubError, type TreeEntry } from '../_shared/github.ts';
import { ProviderError } from '../_shared/integrations/errors.ts';
import { CI_BLOCKED_PATH, type Confirmation, reviewChangeRequest, reviewCommit, reviewMerge } from '../_shared/integrations/policy.ts';
import { changeRequestWord } from '../_shared/integrations/registry.ts';
import type { SourceProvider } from '../_shared/integrations/source/provider.ts';
import type { ToolCall, ToolDefinition, ToolResult } from '../_shared/llm/tool_chat.ts';
import { CALC_TOOLS, runCalcTool } from '../_shared/calc.ts';
import { type JsonSchema, validate } from '../_shared/schema.ts';
import { readPage, type WebDeps, webSearch } from '../_shared/web.ts';
import { DocsError, docsLookupConfigured, lookupDocs } from '../_shared/docs_lookup.ts';
import { FIND_TOOLS, isMcpToolName, type McpRegistry } from '../_shared/mcp.ts';
import { classLine, decide } from '../_shared/connect/classes.ts';
import { SERVICE_CHANGING_TOOLS, type ServiceTools } from '../_shared/integrations/service/tools.ts';
import { checkConnection, CONNECT_TOOL, type ConnectEvent } from '../_shared/integrations/connect_check.ts';
import type { Db } from '../_shared/db.ts';
import type { ScreenshotSaver } from '../_shared/screenshots.ts';
import { findFiles, grep, loadSnapshot, type Snapshot } from '../_shared/repo_snapshot.ts';
import {
  formatResult, isJobId, runSandbox, runWorkspace, workspaceConfigured, type SandboxDeps, SandboxError, type SandboxInput, type SandboxOutcome, sandboxResult, toolchainsFor,
} from '../_shared/sandbox.ts';
import { ASK_TOOL, PLAN_TOOL, planFromArgs } from './plan.ts';
import { SKILLS, skillByName } from '../_shared/skills/index.ts';
import type { AgentState } from './state.ts';


/** Opens a skill (a proven working method) by name; the ones that fit the request are already in the instructions. */
export const READ_SKILL_TOOL: ToolDefinition = {
  name: 'read_skill',
  description: 'Open one of the listed skills (a proven working method) to follow it, e.g. read_skill {"name": "safe-refactoring"}.',
  parameters: {
    type: 'object',
    properties: { name: { type: 'string', enum: SKILLS.map((s) => s.name) } },
    required: ['name'],
    additionalProperties: false,
  },
};

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'list_files',
    description:
      'List file paths in the repository (including staged, uncommitted changes). Optionally only paths under a directory prefix.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: 'Directory prefix, e.g. "src/". Omit for the whole repo.' } },
    },
  },
  {
    name: 'read_file',
    description: 'Read a text file with line numbers. Use start_line/end_line for large files.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        start_line: { type: 'integer', minimum: 1 },
        end_line: { type: 'integer', minimum: 1 },
      },
      required: ['path'],
    },
  },
  {
    name: 'search_code',
    description:
      "Search the repository's code with GitHub code search (default branch only; very new commits may not be indexed). Returns matching paths and snippets.",
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'write_file',
    description: 'Create or fully overwrite a file with new content (staged until commit_and_push).',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, content: { type: 'string' } },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description:
      'Replace one exact occurrence of old_text with new_text in a file (staged until commit_and_push). old_text must match exactly once, including whitespace.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } },
      required: ['path', 'old_text', 'new_text'],
    },
  },
  {
    name: 'delete_file',
    description: 'Delete a file (staged until commit_and_push).',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  },
  {
    name: 'commit_and_push',
    description:
      'Commit every staged change as one commit and push it to the working branch on GitHub. Use a clear, specific commit message.',
    parameters: { type: 'object', properties: { message: { type: 'string' } }, required: ['message'] },
  },
  {
    name: 'create_pull_request',
    description: 'Open a pull request from the working branch into the base branch, after at least one commit.',
    parameters: {
      type: 'object',
      properties: { title: { type: 'string' }, body: { type: 'string' } },
      required: ['title', 'body'],
    },
  },
  {
    name: 'merge_pull_request',
    description: 'Merge the pull request (merge request on GitLab) you opened in this session into the base branch. ' +
      'Only when the user asked you to merge. The user is asked to approve first. Refused while checks have failed or are still running.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'get_ci_status',
    description: 'Get the CI results (checks, pipelines and their jobs) for the latest pushed commit. Failed jobs include the end of their log where the host offers it.',
    parameters: { type: 'object', properties: {} },
  },
  {
    name: 'web_search',
    description:
      'Search the internet. Use it when the user asks you to look something up online, or to find current docs, ' +
      'error-message fixes, library versions or release notes. Returns titles, URLs and snippets.',
    parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
  },
  {
    name: 'read_webpage',
    description: 'Read the text of a public web page (e.g. a result from web_search, docs, an issue thread).',
    parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
  },
  {
    name: 'grep',
    description:
      'Search the text of EVERY file in the repository (working branch plus your staged edits), like grep -rn. Much better ' +
      'than search_code for exploring: exact, up to date, with line numbers. pattern is a regular expression unless regex is false.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', minLength: 1, maxLength: 300 },
        path: { type: 'string', maxLength: 200, description: 'Folder or glob to limit the search, e.g. "lib/" or "**/*.dart".' },
        regex: { type: 'boolean' },
        ignore_case: { type: 'boolean' },
        context: { type: 'integer', minimum: 0, maximum: 3, description: 'Lines of context around each match.' },
        max_results: { type: 'integer', minimum: 1, maximum: 300 },
      },
      required: ['pattern'],
      additionalProperties: false,
    },
  },
  {
    name: 'find_files',
    description: 'List repository files whose path matches a glob, e.g. "**/*_test.dart", "lib/features/live/**", "*.json".',
    parameters: {
      type: 'object',
      properties: { glob: { type: 'string', minLength: 1, maxLength: 200 } },
      required: ['glob'],
      additionalProperties: false,
    },
  },
  {
    name: 'git_history',
    description:
      'Recent commits on the working branch (optionally only those touching a path), or — with sha — the files and diff of ' +
      'one commit. Use it when diagnosing: "what changed recently in this file?"',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', maxLength: 300 },
        sha: { type: 'string', pattern: '^[0-9a-fA-F]{7,40}$' },
        limit: { type: 'integer', minimum: 1, maximum: 30 },
      },
      additionalProperties: false,
    },
  },
  ...CALC_TOOLS,
  PLAN_TOOL,
  ASK_TOOL,
  READ_SKILL_TOOL,
];

/** Real execution (only offered when the sandbox is configured). */
export const SANDBOX_TOOLS: ToolDefinition[] = [
  {
    name: 'run_in_sandbox',
    description:
      'Run a shell command in an isolated Linux sandbox containing this repository at the working branch PLUS your staged ' +
      'changes (Python 3.12, pip, git, gcc/make; Node 22 and Go are installed automatically when the command uses them). ' +
      'Use it to run tests, linters, type checkers or a build before committing, e.g. "npm ci && npm test" or ' +
      '"pip install -r requirements.txt && pytest -q". Returns the exit code and output. No secrets are available; ' +
      'internet access is for installing packages.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', minLength: 1, maxLength: 2000 },
        commands: {
          type: 'array', minItems: 1, maxItems: 8, items: { type: 'string', minLength: 1, maxLength: 1000 },
          description: 'Several commands run one after another in ONE sandbox job (one start-up wait instead of several); each output is labelled.',
        },
        timeout_seconds: { type: 'integer', minimum: 10, maximum: 300 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'check_in_browser',
    description:
      'Open this repository\'s app (working branch + your staged changes) in a real headless browser and report what a user ' +
      'would get: HTTP status, JavaScript and console errors, failed requests, broken images, sideways scrolling on a phone, ' +
      'headings and visible text. Screenshots (desktop and phone) are shown to the user. Works for websites (Next.js, Vite, ' +
      'React, static) and Flutter apps (built for the web; text is read from Flutter\'s accessibility labels). Use `steps` to ' +
      'tap through the app on a phone-size screen and photograph screens, e.g. [{"screenshot":"home"},{"tap":"Settings"},' +
      '{"screenshot":"settings"}]. Fix every PROBLEM or FAILED step it reports. Setup is worked out from package.json or ' +
      'pubspec.yaml; pass setup / serve / static_dir (or app_dir for an app in a subfolder) to override. A server must listen ' +
      'on 127.0.0.1:$PORT. Flutter builds take a few minutes; if it is still running, collect it with sandbox_result.',
    parameters: {
      type: 'object',
      properties: {
        paths: { type: 'array', minItems: 1, maxItems: 5, items: { type: 'string', minLength: 1, maxLength: 200 }, description: 'Pages to open, e.g. ["/", "/settings"]. Default ["/"].' },
        steps: {
          type: 'array', maxItems: 15,
          description: 'Actions on a phone-size screen, starting at the first page. Each is one of: {"tap": "label or text"}, ' +
            '{"type": "text", "into": "field label"}, {"press": "Enter"}, {"go": "/path"}, {"back": true}, {"wait": 1000}, {"screenshot": "name"}.',
          items: {
            type: 'object',
            properties: {
              tap: { type: 'string', maxLength: 100 }, type: { type: 'string', maxLength: 500 }, into: { type: 'string', maxLength: 100 },
              press: { type: 'string', maxLength: 30 }, go: { type: 'string', maxLength: 200 }, back: { type: 'boolean' },
              wait: { type: 'integer', minimum: 0, maximum: 10000 }, screenshot: { type: 'string', maxLength: 60 },
            },
            additionalProperties: false,
          },
        },
        app_dir: { type: 'string', maxLength: 200, description: 'The app\'s folder when it is not the repository root, e.g. "apps/mobile".' },
        setup: { type: 'string', maxLength: 1000, description: 'Install and build, e.g. "npm ci && npm run build".' },
        serve: { type: 'string', maxLength: 500, description: 'Command that serves the site on 127.0.0.1:$PORT, e.g. "npx vite preview --port 4173 --host 127.0.0.1".' },
        static_dir: { type: 'string', maxLength: 200, description: 'Serve these built files instead of a command, e.g. "dist".' },
        port: { type: 'integer', minimum: 1025, maximum: 65535 },
        timeout_seconds: { type: 'integer', minimum: 60, maximum: 540 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'run_python',
    description: 'Run a Python 3.12 script in an isolated sandbox (no repository) and return its output. ' +
      'Use it for data processing or heavy maths that calculate cannot do.',
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', minLength: 1, maxLength: 20000 },
        timeout_seconds: { type: 'integer', minimum: 10, maximum: 300 },
      },
      required: ['code'],
      additionalProperties: false,
    },
  },
  {
    name: 'sandbox_result',
    description: 'Get the output of a sandbox job that was still running when its tool call returned.',
    parameters: {
      type: 'object',
      properties: { job_id: { type: 'string', pattern: '^[A-Za-z0-9-]{8,80}$' } },
      required: ['job_id'],
      additionalProperties: false,
    },
  },
];

/** Current library documentation (Context7). Offered only when the CONTEXT7_API_KEY secret is set. */
export const DOCS_TOOL: ToolDefinition = {
  name: 'lookup_docs',
  description:
    'Get current documentation and code examples for a library, framework or SDK (e.g. "next.js", "flutter_riverpod", ' +
    '"supabase-js"), answering one specific question. Use it before writing code against an API you are not sure about. ' +
    'Pass the version the repo uses (from package.json, pubspec.yaml, …) when you know it.',
  parameters: {
    type: 'object',
    properties: {
      library: { type: 'string', description: 'Library name, or a Context7 id like "/vercel/next.js".' },
      question: { type: 'string', description: 'What you need, e.g. "middleware that redirects signed-out users".' },
      version: { type: 'string', description: 'Optional version, e.g. "14.2.3".' },
    },
    required: ['library', 'question'],
  },
};
/** Documentation lookups per request (each one uses the owner's Context7 quota). */
export const MAX_DOC_LOOKUPS = 5;

export function toolDefinitions(options: { sandbox: boolean; docs?: boolean }): ToolDefinition[] {
  return [...TOOL_DEFINITIONS, ...(options.docs ? [DOCS_TOOL] : []), ...(options.sandbox ? SANDBOX_TOOLS : [])];
}

const TOOLS_BY_NAME = new Map([...TOOL_DEFINITIONS, DOCS_TOOL, ...SANDBOX_TOOLS].map((t) => [t.name, t]));
/** Sandbox jobs per request (each one is billed CPU time). */
export const MAX_SANDBOX_RUNS = 6;
const MAX_SANDBOX_FILE_BYTES = 6 * 1024 * 1024;

export interface TestPlan {
  command: string;
  toolchains: ('node' | 'go')[];
  /** e.g. "npm test", shown to the user. */
  label: string;
}

export interface SandboxSetup extends SandboxDeps {
  /** Epoch ms by which a tool call must return (the run's time budget). */
  deadline: () => number;
}

/** Tools that only read: safe to retry automatically on a transient GitHub/network error. */
const READ_ONLY = new Set(['list_files', 'read_file', 'search_code', 'get_ci_status', 'web_search', 'read_webpage', 'grep', 'find_files', 'git_history']);

const MAX_TOOL_RETRIES = 3;

// Which paths are sensitive, and what needs confirmation, is decided in _shared/integrations/policy.ts.

/**
 * GitHub mode has no one to approve live: the work stays on a branch and arrives as a pull request,
 * which is the review. Approve that; refuse direct pushes and changes to CI or secret files.
 */
export function ciDecision(call: ToolCall, state: AgentState): { approve: true } | { approve: false; reason: string } {
  if (call.name === 'create_pull_request') return { approve: true };
  if (call.name === 'merge_pull_request') return { approve: false, reason: 'ARO never merges from a comment. Review it, then merge it yourself.' };
  if (isMcpToolName(call.name)) return { approve: false, reason: 'Connected tools that can change things need approval in the ARO app.' };
  if (SERVICE_CHANGING_TOOLS.has(call.name)) return { approve: false, reason: 'Changes to your services (database, settings, rules) are only made from the ARO app, with your approval.' };
  if (state.pushMode === 'direct' || state.workBranch === state.baseBranch) {
    return { approve: false, reason: 'ARO on GitHub never pushes straight to the base branch.' };
  }
  const blocked = Object.keys(state.pending).filter((p) => CI_BLOCKED_PATH.test(p));
  if (blocked.length) {
    return {
      approve: false,
      reason: `ARO on GitHub doesn't change CI or secret files (${blocked.slice(0, 5).join(', ')}).`,
    };
  }
  return { approve: true };
}

export type { Confirmation };

const MAX_READ_CHARS = 60_000;
const MAX_LIST = 800;

/** Events the tool runner reports to the app as they happen. */
export type ToolEvent =
  | { type: 'commit'; sha: string; url: string; branch: string; message: string; files: string[] }
  | { type: 'pull_request'; number: number; url: string }
  | { type: 'merged'; number: number; url: string; sha: string | null }
  | { type: 'plan'; plan: AgentState['plan'] }
  | { type: 'status'; text: string }
  | { type: 'skills'; skills: { name: string; title: string }[] }
  | { type: 'screenshots'; items: { path: string; view: 'desktop' | 'phone'; url: string }[] }
  | ConnectEvent;

export type SandboxRun = { outcome: SandboxOutcome; text: string };

/** How to build and serve an app for a browser check. */
export interface WebPlan {
  setup?: string;
  serve?: string;
  static_dir?: string;
  node: boolean;
  flutter?: boolean;
  spa?: boolean;
  label: string;
}

const shellQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export class ToolRunner {
  private tree: TreeEntry[] | null = null;
  private treeTruncated = false;
  private sandboxRuns = 0;
  private snapshot: Snapshot | null = null;

  constructor(
    private readonly source: SourceProvider,
    private readonly state: AgentState,
    private readonly emit: (event: ToolEvent) => void,
    private readonly web?: WebDeps,
    private readonly sandbox?: SandboxSetup,
  ) {}

  get sandboxEnabled(): boolean {
    return !!this.sandbox;
  }

  /** Documentation lookup is on when the Context7 key is set. */
  get docsEnabled(): boolean {
    return !!this.web && docsLookupConfigured(this.web.env);
  }

  private docLookups = 0;

  /** The user's connected MCP tools for this request (none when not connected). */
  mcp?: McpRegistry;

  /** The user's connected services (Supabase, Firebase) for this request (none in background builds). */
  services?: ServiceTools;
  /** check_connection (live sessions only): the user's connected accounts. */
  accounts?: { db: Db; user: string; githubApp: boolean };

  /** Stores browser-check screenshots and returns links for the app (none: not stored). */
  saveScreenshots?: ScreenshotSaver;

  /** Shows a finished browser check's screenshots to the user; returns a note for the model. */
  private async showScreenshots(run: SandboxRun): Promise<SandboxRun> {
    const shots = run.outcome.state === 'done' ? run.outcome.result.screenshots ?? [] : [];
    if (run.outcome.state === 'done') delete run.outcome.result.screenshots;
    if (!shots.length || !this.saveScreenshots) return run;
    try {
      const items = await this.saveScreenshots(shots);
      if (!items.length) return run;
      this.emit({ type: 'screenshots', items });
      return { ...run, text: `${run.text}\n(${items.length} screenshot(s) of these pages were shown to the user.)` };
    } catch (err) {
      console.error('saving screenshots failed', err instanceof Error ? err.message : err);
      return run;
    }
  }

  /** The ref to read from: the working branch once it exists on GitHub. */
  private get readRef(): string {
    return this.state.branchCreated ? this.state.workBranch : this.state.baseBranch;
  }

  /**
   * Runs one tool call. Arguments are validated against the tool's JSON Schema
   * first: an invalid call is never executed, and comes back as an error the
   * model can fix (`invalid: true`). Read-only tools retry transient failures.
   */
  async run(call: ToolCall): Promise<ToolResult> {
    const invalid = this.check(call);
    if (invalid) return invalid;
    for (let attempt = 1; ; attempt++) {
      try {
        return { id: call.id, name: call.name, content: await this.dispatch(call) };
      } catch (err) {
        const transient = err instanceof ProviderError ? err.transient : false;
        if (transient && READ_ONLY.has(call.name) && attempt < MAX_TOOL_RETRIES) {
          await new Promise((r) => setTimeout(r, 250 * 2 ** attempt));
          continue;
        }
        const message = err instanceof Error ? err.message : String(err);
        return { id: call.id, name: call.name, content: message, isError: true };
      }
    }
  }

  /** Schema check only: an error result for an invalid call, or null when it may run. */
  check(call: ToolCall): ToolResult | null {
    const mcpTool = isMcpToolName(call.name) ? this.mcp?.get(call.name) : undefined;
    if (mcpTool) {
      // Checked against the schema as ARO converted it (section 6 of docs/ARO_CONNECT.md); the server checks the rest.
      if ('_invalid_json' in call.args) {
        return { id: call.id, name: call.name, content: 'The arguments were not valid JSON. Send a JSON object.', isError: true, invalid: true };
      }
      const problems = this.mcp!.check(call.name, call.args);
      return problems.length
        ? { id: call.id, name: call.name, isError: true, invalid: true, content: `Invalid arguments for ${call.name}, so it was not run:\n- ${problems.join('\n- ')}\nFix them and call it again.` }
        : null;
    }
    const def = TOOLS_BY_NAME.get(call.name) ?? this.services?.definition(call.name) ?? (this.accounts && call.name === CONNECT_TOOL.name ? CONNECT_TOOL : undefined) ??
      (this.mcp?.searchable && call.name === FIND_TOOLS.name ? FIND_TOOLS : undefined);
    if (!def) return { id: call.id, name: call.name, content: `Unknown tool "${call.name}".`, isError: true, invalid: true };
    if ('_invalid_json' in call.args) {
      return { id: call.id, name: call.name, content: 'The arguments were not valid JSON. Send a JSON object that matches the tool schema.', isError: true, invalid: true };
    }
    const problems = validate(def.parameters as JsonSchema, call.args);
    if (problems.length) {
      return {
        id: call.id, name: call.name, isError: true, invalid: true,
        content: `Invalid arguments for ${call.name}, so it was not run:\n- ${problems.join('\n- ')}\nFix them and call it again.`,
      };
    }
    return null;
  }

  /** The file as it is on GitHub (before staged edits), or null if it doesn't exist there. */
  async originalText(path: string): Promise<string | null> {
    return await this.source.readFile(path, this.readRef);
  }

  /**
   * High-stakes or irreversible actions need the user's explicit approval:
   * pushing straight to the base branch, deleting files, large or sensitive
   * commits (CI, secrets, infrastructure, migrations), and opening a pull
   * request (it notifies other people). Returns what to ask, or null.
   */
  needsConfirmation(call: ToolCall): Confirmation | null {
    const mcpTool = isMcpToolName(call.name) ? this.mcp?.get(call.name) : undefined;
    // ARO's class decides (docs/ARO_CONNECT.md, section 5): only reading runs without asking.
    if (mcpTool && decide(mcpTool.cls, 'live') !== 'allow') {
      const args = JSON.stringify(call.args);
      return {
        summary: `Use "${mcpTool.remoteName}" on ${mcpTool.server}`,
        details: [
          classLine(mcpTool.cls, mcpTool.server),
          ...(mcpTool.reason && mcpTool.cls !== 'write' ? [mcpTool.reason] : []),
          `With: ${args.length > 600 ? `${args.slice(0, 600)}…` : args}`,
        ],
      };
    }
    if (this.services?.has(call.name)) return this.services.needsConfirmation(call);
    if (call.name === 'create_pull_request') {
      return reviewChangeRequest({
        provider: this.source.provider, head: this.state.workBranch, base: this.state.baseBranch, title: String(call.args.title ?? ''),
      });
    }
    if (call.name === 'merge_pull_request') {
      const pr = this.state.pullRequest;
      return reviewMerge({ provider: this.source.provider, number: pr?.number ?? 0, head: this.state.workBranch, base: this.state.baseBranch });
    }
    if (call.name !== 'commit_and_push') return null;
    return reviewCommit({
      pushMode: this.state.pushMode === 'direct' ? 'direct' : 'branch',
      baseBranch: this.state.baseBranch,
      message: String(call.args.message ?? ''),
      changes: this.state.pending,
    });
  }

  /** A connected tool's price and how today's spending limit stands, for its approval card (phase F). */
  async priceLines(call: ToolCall): Promise<string[]> {
    if (!isMcpToolName(call.name) || !this.mcp?.get(call.name)) return [];
    return await this.mcp.price(call.name, call.args).catch(() => []);
  }

  private async dispatch(call: ToolCall): Promise<string> {
    const args = call.args;
    if (call.name === FIND_TOOLS.name && this.mcp?.searchable) return this.mcp.findTools(args);
    if (isMcpToolName(call.name) && this.mcp?.get(call.name)) {
      this.emit({ type: 'status', text: `Using ${this.mcp.get(call.name)!.server}…` });
      return await this.mcp.call(call.name, args);
    }
    if (this.services?.has(call.name)) {
      if (this.state.ci && SERVICE_CHANGING_TOOLS.has(call.name)) throw new Error('Changes to services are only made from the ARO app.');
      return await this.services.call(call);
    }
    if (call.name === CONNECT_TOOL.name && this.accounts) {
      const out = await checkConnection(this.accounts.db, this.accounts.user, args, { githubApp: this.accounts.githubApp });
      if (out.event) this.emit(out.event);
      return out.content;
    }
    switch (call.name) {
      case 'list_files':
        return await this.listFiles(optionalString(args.path));
      case 'read_file':
        return await this.readFile(requireString(args, 'path'), optionalInt(args.start_line), optionalInt(args.end_line));
      case 'search_code':
        return await this.searchCode(requireString(args, 'query'));
      case 'write_file':
        return this.stage(requireString(args, 'path'), requireString(args, 'content', true));
      case 'edit_file':
        return await this.editFile(
          requireString(args, 'path'),
          requireString(args, 'old_text', true),
          requireString(args, 'new_text', true),
        );
      case 'delete_file':
        return await this.deleteFile(requireString(args, 'path'));
      case 'commit_and_push':
        return await this.commitAndPush(requireString(args, 'message'));
      case 'create_pull_request':
        return await this.createPullRequest(requireString(args, 'title'), optionalString(args.body) ?? '');
      case 'get_ci_status':
        return await this.ciStatus();
      case 'merge_pull_request':
        return await this.mergePullRequest();
      case 'web_search':
        return await this.webSearch(requireString(args, 'query'));
      case 'read_webpage':
        return await this.readWebpage(requireString(args, 'url'));
      case 'lookup_docs':
        return await this.lookupDocs(requireString(args, 'library'), requireString(args, 'question'), optionalString(args.version));
      case 'calculate':
      case 'date_math':
        return runCalcTool(call.name, args);
      case 'run_in_sandbox': {
        const commands = Array.isArray(args.commands) ? (args.commands as string[]) : [];
        if (!commands.length && typeof args.command !== 'string') throw new Error('Send command or commands.');
        const script = commands.length ? batchScript(commands) : String(args.command);
        return (await this.runCommand(script, optionalInt(args.timeout_seconds) ?? 120, commands.length ? `The ${commands.length} commands` : 'The command')).text;
      }
      case 'grep':
        return grep(await this.files(), {
          pattern: requireString(args, 'pattern'),
          path: optionalString(args.path),
          regex: args.regex !== false,
          ignoreCase: args.ignore_case === true,
          context: optionalInt(args.context) ?? 0,
          maxResults: optionalInt(args.max_results),
        });
      case 'find_files':
        return findFiles(await this.files(), requireString(args, 'glob'));
      case 'git_history':
        return await this.gitHistory(optionalString(args.path), optionalString(args.sha), optionalInt(args.limit) ?? 12);
      case 'run_python': {
        const code = requireString(args, 'code');
        const timeout = optionalInt(args.timeout_seconds) ?? 60;
        if (this.sandbox && !this.sandbox.env('SANDBOX_URL')?.trim() && workspaceConfigured(this.sandbox.env)) {
          // Workspace only: run the script from a heredoc (its delimiter can't appear in the code).
          const tag = `ARO_PY_${crypto.randomUUID().replaceAll('-', '')}`;
          return (await this.runCommand(`python3 -I - <<'${tag}'\n${code}\n${tag}`, timeout, 'The script')).text;
        }
        return (await this.runSandboxJob({ mode: 'python', code, timeout_seconds: timeout }, 'The script')).text;
      }
      case 'sandbox_result':
        return (await this.collect(requireString(args, 'job_id'))).text;
      case 'check_in_browser':
        return (await this.checkInBrowser(args)).text;
      case 'read_skill': {
        const skill = skillByName(requireString(args, 'name'));
        if (!skill) return 'No skill with that name.';
        this.emit({ type: 'status', text: `Using skill: ${skill.title}` });
        this.emit({ type: 'skills', skills: [{ name: skill.name, title: skill.title }] });
        return `Skill: ${skill.title}\n\n${skill.body}`;
      }
      case 'set_plan': {
        this.state.plan = planFromArgs(args);
        this.state.planStale = false;
        this.emit({ type: 'plan', plan: this.state.plan });
        const done = this.state.plan.steps.filter((s) => s.status === 'done').length;
        return `Plan saved (${done}/${this.state.plan.steps.length} steps done). Keep it updated with set_plan as you finish steps.`;
      }
      default:
        throw new Error(`Unknown tool: ${call.name}`);
    }
  }

  /** Runs a command in the sandbox on the working branch plus the staged changes. */
  async runCommand(command: string, timeoutSeconds: number, label = 'The command'): Promise<SandboxRun> {
    const files = { ...this.state.pending };
    if (Object.values(files).reduce((n, c) => n + (c?.length ?? 0), 0) > MAX_SANDBOX_FILE_BYTES) {
      throw new Error('The staged changes are too large to send to the sandbox (6 MB max). Commit some first.');
    }
    const repoUrl = await this.source.snapshotUrl(this.readRef);
    if (this.sandbox && workspaceConfigured(this.sandbox.env)) {
      // Persistent workspace: the session's checkout is kept; it re-syncs only when the branch moves.
      const head = await this.source.branchHead(this.readRef).catch(() => null);
      return await this.runInWorkspace({
        session: this.state.sessionId ?? 'no-session', repo_url: repoUrl, ref_key: `${this.readRef}@${head ?? 'unknown'}`,
        files, command, toolchains: toolchainsFor(command), timeout_seconds: Math.min(Math.max(timeoutSeconds, 10), 300),
      }, label);
    }
    return await this.runSandboxJob(
      { mode: 'repo', repo_url: repoUrl, files, command, toolchains: toolchainsFor(command), timeout_seconds: Math.min(Math.max(timeoutSeconds, 10), 300) },
      label,
    );
  }

  private async runInWorkspace(input: import('../_shared/sandbox.ts').WorkspaceRun, label: string): Promise<SandboxRun> {
    if (this.sandboxRuns >= MAX_SANDBOX_RUNS * 3) throw new Error('Command limit reached for this run. Continue in the next step if more are needed.');
    this.sandboxRuns++;
    try {
      const outcome = await runWorkspace(input, this.sandbox!, this.remainingWait());
      return { outcome, text: this.describe(outcome, label) };
    } catch (err) {
      throw err instanceof SandboxError ? new Error(err.message) : err;
    }
  }

  private remainingWait(): number {
    // Leave time to report back before the request's time budget ends.
    return Math.max(0, Math.min(100_000, this.sandbox!.deadline() - (this.sandbox!.now ?? Date.now)() - 15_000));
  }

  private async runSandboxJob(input: SandboxInput, label: string): Promise<SandboxRun> {
    if (!this.sandbox) throw new Error('Code execution is not available here.');
    if (this.sandboxRuns >= MAX_SANDBOX_RUNS) {
      throw new Error(`Sandbox limit reached for this run (${MAX_SANDBOX_RUNS} jobs). Continue in the next step if more are needed.`);
    }
    this.sandboxRuns++;
    try {
      const outcome = await runSandbox(input, this.sandbox, this.remainingWait());
      this.state.sandboxJobs = [...(this.state.sandboxJobs ?? []), outcome.jobId].slice(-20);
      return { outcome, text: this.describe(outcome, label) };
    } catch (err) {
      throw err instanceof SandboxError ? new Error(err.message) : err;
    }
  }

  /** Collects a job started earlier in this session (and only those). */
  async collect(jobId: string): Promise<SandboxRun> {
    if (!this.sandbox) throw new Error('Code execution is not available here.');
    if (!isJobId(jobId) || !(this.state.sandboxJobs ?? []).includes(jobId)) throw new Error(`Unknown sandbox job "${jobId}".`);
    try {
      const outcome = await sandboxResult(jobId, this.sandbox, this.remainingWait());
      // The pre-commit test job finished: remember whether these changes passed.
      if (outcome.state === 'done' && this.state.verified?.jobId === jobId) {
        const passed = outcome.result.exit_code === 0 && !outcome.result.timed_out;
        this.state.verified = passed ? { hash: this.state.verified.hash, passed: true } : undefined;
      }
      return await this.showScreenshots({ outcome, text: this.describe(outcome, 'The job') });
    } catch (err) {
      throw err instanceof SandboxError ? new Error(err.message) : err;
    }
  }

  private describe(outcome: SandboxOutcome, label: string): string {
    return outcome.state === 'done'
      ? formatResult(outcome.result, label)
      : `${label} is still running in the sandbox (job ${outcome.jobId}). Call sandbox_result with job_id "${outcome.jobId}" to get the output.`;
  }

  /**
   * The repository's test command, if it has a standard one (checked at the
   * repository root, including staged changes): npm/yarn/pnpm "test" script,
   * pytest, or Go tests.
   */
  async detectTests(): Promise<TestPlan | null> {
    const files = new Set((await this.loadTree()).filter((e) => e.type === 'blob').map((e) => e.path));
    for (const [path, content] of Object.entries(this.state.pending)) content === null ? files.delete(path) : files.add(path);
    if (files.has('package.json')) {
      try {
        const pkg = JSON.parse((await this.currentText('package.json')) ?? '{}');
        const test = typeof pkg.scripts?.test === 'string' ? pkg.scripts.test : '';
        if (test && !/no test specified/i.test(test)) {
          const corepack = 'corepack enable --install-directory "$HOME/.local/bin"';
          if (files.has('pnpm-lock.yaml')) return { command: `${corepack} && pnpm install --frozen-lockfile && pnpm test`, toolchains: ['node'], label: 'pnpm test' };
          if (files.has('yarn.lock')) return { command: `${corepack} && yarn install && yarn test`, toolchains: ['node'], label: 'yarn test' };
          const install = files.has('package-lock.json') ? 'npm ci --no-audit --no-fund' : 'npm install --no-audit --no-fund';
          return { command: `${install} && npm test`, toolchains: ['node'], label: 'npm test' };
        }
      } catch { /* not valid JSON: no npm tests */ }
    }
    const pyTests = [...files].some((f) => /(^|\/)(test_[^/]+|[^/]+_test)\.py$/.test(f));
    const pyConfig = files.has('pytest.ini') || files.has('conftest.py') ||
      (files.has('pyproject.toml') && /\[tool\.pytest/.test((await this.currentText('pyproject.toml')) ?? ''));
    if (pyTests || pyConfig) {
      const steps = ['python3 -m venv .venv', '. .venv/bin/activate', 'pip install -q pytest'];
      if (files.has('requirements.txt')) steps.push('pip install -q -r requirements.txt');
      if (files.has('pyproject.toml') || files.has('setup.py')) steps.push('(pip install -q -e . || true)');
      steps.push('python -m pytest -q -x');
      return { command: steps.join(' && '), toolchains: [], label: 'pytest' };
    }
    if (files.has('go.mod')) return { command: 'go test ./...', toolchains: ['go'], label: 'go test' };
    return null;
  }

  /** How to build and serve this repository's app, from its files (null: can't tell). `appDir`: the app's folder. */
  async webPlan(appDir = ''): Promise<WebPlan | null> {
    const all = new Set((await this.loadTree()).filter((e) => e.type === 'blob').map((e) => e.path));
    for (const [path, content] of Object.entries(this.state.pending)) content === null ? all.delete(path) : all.add(path);
    const dir = appDir.replace(/^\.?\/+|\/+$/g, '');
    if (dir) safePath(dir);
    const prefix = dir ? `${dir}/` : '';
    const files = new Set([...all].filter((f) => f.startsWith(prefix)).map((f) => f.slice(prefix.length)));
    const within = (plan: WebPlan | null): WebPlan | null => !plan || !dir ? plan : {
      ...plan,
      setup: plan.setup ? `cd ${shellQuote(dir)} && ${plan.setup}` : undefined,
      serve: plan.serve ? `cd ${shellQuote(dir)} && ${plan.serve}` : undefined,
      static_dir: plan.static_dir ? (plan.static_dir === '.' ? dir : `${dir}/${plan.static_dir}`) : undefined,
      label: `${plan.label} in ${dir}`,
    };
    // Flutter: built for the web (a headless browser runs it); its text is read from the accessibility tree.
    if (files.has('pubspec.yaml') && /^\s{2,}flutter:\s*\n\s+sdk:\s*flutter/m.test((await this.currentText(`${prefix}pubspec.yaml`)) ?? '')) {
      return within({
        setup: '([ -f web/index.html ] || flutter create --platforms=web . >/dev/null) && flutter pub get && flutter build web --release --no-wasm-dry-run',
        static_dir: 'build/web', node: false, flutter: true, spa: true, label: 'Flutter (web build)',
      });
    }
    if (!dir) {
      // A Flutter or web app in a subfolder (monorepos such as apps/mobile).
      const nested = [...all].filter((f) => /^([^/]+\/){1,2}pubspec\.yaml$/.test(f)).sort((a, b) => a.length - b.length);
      for (const pub of nested) {
        if (/^\s{2,}flutter:\s*\n\s+sdk:\s*flutter/m.test((await this.currentText(pub)) ?? '') && !files.has('package.json') && !files.has('index.html')) {
          return this.webPlan(pub.replace(/\/pubspec\.yaml$/, ''));
        }
      }
    }
    return within(await this.plainWebPlan(files, prefix));
  }

  private async plainWebPlan(files: Set<string>, prefix: string): Promise<WebPlan | null> {
    if (files.has('package.json')) {
      let pkg: any = {};
      try {
        pkg = JSON.parse((await this.currentText(`${prefix}package.json`)) ?? '{}');
      } catch { /* treat as no scripts */ }
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      const scripts = pkg.scripts ?? {};
      const corepack = 'corepack enable --install-directory "$HOME/.local/bin"';
      const [install, run] = files.has('pnpm-lock.yaml')
        ? [`${corepack} && pnpm install --frozen-lockfile`, 'pnpm run']
        : files.has('yarn.lock')
        ? [`${corepack} && yarn install`, 'yarn run']
        : [files.has('package-lock.json') ? 'npm ci --no-audit --no-fund' : 'npm install --no-audit --no-fund', 'npm run'];
      const setup = typeof scripts.build === 'string' ? `${install} && ${run} build` : install;
      if (deps.next) {
        const config = [...files].find((f) => /^next\.config\.[cm]?[jt]s$/.test(f));
        const exported = config && /output\s*:\s*['"]export['"]/.test((await this.currentText(`${prefix}${config}`)) ?? '');
        return exported
          ? { setup, static_dir: 'out', node: true, label: 'Next.js (static export)' }
          : { setup, serve: 'npx next start -p "$PORT" -H 127.0.0.1', node: true, label: 'Next.js' };
      }
      if (deps.vite) return { setup, serve: 'npx vite preview --port "$PORT" --strictPort --host 127.0.0.1', node: true, label: 'Vite' };
      if (typeof scripts.start === 'string') return { setup, serve: `${run} start`, node: true, label: `${run} start` };
      const out = ['dist', 'build', 'out', 'public'].find((d) => [...files].some((f) => f.startsWith(`${d}/`)));
      return { setup, static_dir: out ?? 'dist', node: true, label: `static files in ${out ?? 'dist'}` };
    }
    for (const dir of ['', 'docs/', 'public/', 'site/']) {
      if (files.has(`${dir}index.html`)) return { static_dir: dir.replace(/\/$/, '') || '.', node: false, label: `static files${dir ? ` in ${dir}` : ''}` };
    }
    return null;
  }

  private async checkInBrowser(args: Record<string, unknown>): Promise<SandboxRun> {
    if (!this.sandbox?.env('SANDBOX_URL')?.trim()) throw new Error('Browser checks need the serverless sandbox, which is not set up here.');
    const files = { ...this.state.pending };
    if (Object.values(files).reduce((n, c) => n + (c?.length ?? 0), 0) > MAX_SANDBOX_FILE_BYTES) {
      throw new Error('The staged changes are too large to send to the sandbox (6 MB max). Commit some first.');
    }
    const custom = optionalString(args.setup) !== undefined || optionalString(args.serve) !== undefined || optionalString(args.static_dir) !== undefined;
    const plan = custom ? null : await this.webPlan(optionalString(args.app_dir) ?? '');
    if (!custom && !plan) {
      throw new Error("Couldn't tell how to run this app (no package.json, pubspec.yaml or index.html). Pass setup and serve, or static_dir, or app_dir.");
    }
    const setup = optionalString(args.setup) ?? plan?.setup;
    const serve = optionalString(args.serve) ?? (custom ? undefined : plan?.serve);
    const staticDir = optionalString(args.static_dir) ?? (custom ? undefined : plan?.static_dir);
    if (staticDir !== undefined && staticDir !== '.') safePath(staticDir);
    const tools = toolchainsFor(`${setup ?? ''} ${serve ?? ''}`);
    const toolchains: ('node' | 'go' | 'flutter')[] = [
      ...((plan?.node || tools.includes('node')) ? ['node' as const] : []),
      ...((plan?.flutter || /\bflutter\b/.test(setup ?? '')) ? ['flutter' as const] : []),
    ];
    const flutter = toolchains.includes('flutter');
    if (plan) this.emit({ type: 'status', text: `Opening the app in a browser (${plan.label})${flutter ? '; building a Flutter app takes a few minutes' : ''}…` });
    const run = await this.runSandboxJob({
      mode: 'browser',
      repo_url: await this.source.snapshotUrl(this.readRef),
      files,
      setup,
      serve,
      static_dir: staticDir,
      port: optionalInt(args.port) ?? 4173,
      paths: Array.isArray(args.paths) && args.paths.length ? (args.paths as string[]) : ['/'],
      ...(Array.isArray(args.steps) && args.steps.length ? { steps: args.steps as Record<string, unknown>[] } : {}),
      ...(plan?.spa || flutter ? { spa: true } : {}),
      toolchains,
      timeout_seconds: optionalInt(args.timeout_seconds) ?? (flutter ? 540 : 280),
    }, 'The browser check');
    return await this.showScreenshots(run);
  }

  /** Every text file of the working branch (downloaded once per request) with the staged edits applied. */
  private async files(): Promise<Map<string, string>> {
    if (!this.snapshot) {
      const url = await this.source.snapshotUrl(this.readRef);
      this.snapshot = await loadSnapshot(url, this.source.fetcher);
    }
    const files = new Map(this.snapshot.files);
    for (const [path, content] of Object.entries(this.state.pending)) content === null ? files.delete(path) : files.set(path, content);
    return files;
  }

  private async gitHistory(path?: string, sha?: string, limit = 12): Promise<string> {
    if (sha) {
      const c = await this.source.getCommit(sha);
      const files = c.files.slice(0, 30).map((f) => {
        const patch = f.patch ? `\n${f.patch.length > 2_500 ? `${f.patch.slice(0, 2_500)}\n… (patch shortened)` : f.patch}` : '';
        return `${f.status} ${f.filename} (+${f.additions} −${f.deletions})${patch}`;
      });
      return [`${c.sha.slice(0, 7)} ${c.message.split('\n')[0]}`, ...files].join('\n\n').slice(0, 20_000);
    }
    const commits = await this.source.history(this.readRef, path ? safePath(path) : undefined, limit);
    if (!commits.length) return `No commits found${path ? ` touching ${path}` : ''}.`;
    return commits.map((c) => `${c.sha.slice(0, 7)} ${c.date.slice(0, 10)} ${c.author}: ${c.message.split('\n')[0].slice(0, 160)}`).join('\n');
  }

  private async webSearch(query: string): Promise<string> {
    if (!this.web) throw new Error('Web search is not available here.');
    const { provider, results } = await webSearch(query, this.web, 6);
    if (!results.length) return `No web results for "${query}" (${provider}).`;
    return results.map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.snippet}`).join('\n\n') +
      '\n\nUse read_webpage on the most relevant result before relying on it, and cite the URLs you used.';
  }

  private async lookupDocs(library: string, question: string, version?: string): Promise<string> {
    if (!this.docsEnabled) throw new Error('Documentation lookup is not available here. Use web_search.');
    if (this.docLookups >= MAX_DOC_LOOKUPS) {
      throw new Error(`You already looked up documentation ${MAX_DOC_LOOKUPS} times in this run. Use what you found, or web_search.`);
    }
    this.docLookups++;
    try {
      return await lookupDocs(library, question, this.web!, { version, maxChars: 6_000 });
    } catch (err) {
      throw err instanceof DocsError ? err : new Error('The documentation lookup failed. Use web_search instead.');
    }
  }

  private async readWebpage(url: string): Promise<string> {
    if (!this.web) throw new Error('Reading web pages is not available here.');
    const page = await readPage(url, this.web, 12_000);
    return `${page.title}\n${page.url}\n\n${page.text || '(no readable text)'}`;
  }

  private async loadTree(): Promise<TreeEntry[]> {
    if (!this.tree) {
      const { entries, truncated } = await this.source.listTree(this.readRef);
      this.tree = entries;
      this.treeTruncated = truncated;
    }
    return this.tree;
  }

  private async listFiles(prefix?: string): Promise<string> {
    const normalized = prefix ? safePath(prefix.replace(/\/+$/, '')) + '/' : '';
    const files = new Set(
      (await this.loadTree()).filter((e) => e.type === 'blob').map((e) => e.path),
    );
    for (const [path, content] of Object.entries(this.state.pending)) {
      if (content === null) files.delete(path);
      else files.add(path);
    }
    const matching = [...files].filter((p) => p.startsWith(normalized)).sort();
    const shown = matching.slice(0, MAX_LIST);
    const notes: string[] = [];
    if (matching.length > shown.length) notes.push(`(${matching.length - shown.length} more not shown — narrow the path)`);
    if (this.treeTruncated) notes.push('(GitHub truncated the tree for this large repo — list a subdirectory)');
    if (shown.length === 0) return normalized ? `No files under ${normalized}` : 'The repository is empty.';
    return [...shown.map((p) => (p in this.state.pending ? `${p}  [staged]` : p)), ...notes].join('\n');
  }

  private async currentText(path: string): Promise<string | null> {
    if (path in this.state.pending) return this.state.pending[path];
    return await this.source.readFile(path, this.readRef);
  }

  private async readFile(rawPath: string, start?: number, end?: number): Promise<string> {
    const path = safePath(rawPath);
    const text = await this.currentText(path);
    if (text === null) throw new Error(`File not found: ${path}`);
    if (text.includes('\u0000')) return `${path} looks like a binary file; it can't be shown as text.`;

    const lines = text.split('\n');
    const from = Math.max(1, start ?? 1);
    const to = Math.min(lines.length, end ?? lines.length);
    let out = '';
    for (let i = from; i <= to; i++) {
      const line = `${String(i).padStart(5)}  ${lines[i - 1]}\n`;
      if (out.length + line.length > MAX_READ_CHARS) {
        out += `… (stopped at line ${i - 1} of ${lines.length}; read again with start_line=${i})\n`;
        break;
      }
      out += line;
    }
    return `${path} (${lines.length} lines)\n${out}`;
  }

  private async searchCode(query: string): Promise<string> {
    if (!this.source.searchCode) throw new Error(`Code search isn't available on this host. Use grep or find_files instead.`);
    const hits = await this.source.searchCode(query);
    if (hits.length === 0) return 'No matches. Try another query, or use list_files and read_file.';
    return hits
      .map((h) => [h.path, ...h.fragments.slice(0, 2).map((f) => `    ${f.replace(/\n/g, '\n    ')}`)].join('\n'))
      .join('\n\n');
  }

  /** In GitHub mode, CI and secret files can't be changed (refused before they are staged). */
  private ciGuard(path: string): void {
    if (this.state.ci && CI_BLOCKED_PATH.test(path)) {
      throw new Error(`ARO on GitHub doesn't change CI or secret files (${path}). Leave it out and tell the user to change it from the ARO app.`);
    }
  }

  private stage(rawPath: string, content: string): string {
    const path = safePath(rawPath);
    this.ciGuard(path);
    this.state.pending[path] = content;
    return `Staged ${path} (${content.split('\n').length} lines). Remember to commit_and_push when the change is complete.`;
  }

  private async editFile(rawPath: string, oldText: string, newText: string): Promise<string> {
    const path = safePath(rawPath);
    this.ciGuard(path);
    if (!oldText) throw new Error('old_text must not be empty');
    const text = await this.currentText(path);
    if (text === null) throw new Error(`File not found: ${path}`);
    const count = text.split(oldText).length - 1;
    if (count === 0) throw new Error(`old_text was not found in ${path}. Read the file again and copy the text exactly.`);
    if (count > 1) throw new Error(`old_text appears ${count} times in ${path}. Include more surrounding lines so it is unique.`);
    this.state.pending[path] = text.replace(oldText, () => newText);
    return `Edited ${path} (staged).`;
  }

  private async deleteFile(rawPath: string): Promise<string> {
    const path = safePath(rawPath);
    this.ciGuard(path);
    const exists = path in this.state.pending ? this.state.pending[path] !== null : (await this.source.readFile(path, this.readRef)) !== null;
    if (!exists) throw new Error(`File not found: ${path}`);
    this.state.pending[path] = null;
    return `Deleted ${path} (staged).`;
  }

  private async commitAndPush(message: string): Promise<string> {
    const changes: FileChanges = { ...this.state.pending };
    const paths = Object.keys(changes);
    if (paths.length === 0) throw new Error('Nothing to commit — no staged changes.');
    if (this.state.workBranch === this.state.baseBranch && this.state.pushMode !== 'direct') {
      throw new Error('Pushing directly to the base branch is turned off for this repo.');
    }

    const leaks = findSecrets(changes);
    if (leaks.length) {
      throw new Error(
        `Refusing to commit: ${leaks.join(', ')} look like they contain secrets (keys, tokens or passwords). Remove them and use environment variables instead.`,
      );
    }

    if (!this.state.branchCreated) {
      const existing = await this.source.branchHead(this.state.workBranch);
      if (!existing) {
        const baseSha = await this.source.branchHead(this.state.baseBranch);
        if (!baseSha) throw new Error(`Base branch ${this.state.baseBranch} not found.`);
        await this.source.createBranch(this.state.workBranch, baseSha);
      }
      this.state.branchCreated = true;
    }

    const modes: Record<string, string> = {};
    for (const entry of await this.loadTree()) {
      if (entry.path in changes && entry.mode !== '100644') modes[entry.path] = entry.mode;
    }

    const commit = await this.source.commit(this.state.workBranch, message, changes, modes);
    this.state.pending = {};
    this.snapshot = null; // the branch moved: download again next time
    this.state.reviewRejections = 0;
    this.state.testFailures = 0;
    this.state.verified = undefined;
    this.tree = null;
    this.state.commits.push({ sha: commit.sha, url: commit.url, message, files: paths });
    this.emit({ type: 'commit', ...commit, branch: this.state.workBranch, message, files: paths });
    return `Pushed commit ${commit.sha.slice(0, 7)} to ${this.state.workBranch} (${paths.length} file(s)): ${commit.url}`;
  }

  private async createPullRequest(title: string, body: string): Promise<string> {
    if (this.state.pullRequest) return `A pull request already exists: ${this.state.pullRequest.url}`;
    if (this.state.workBranch === this.state.baseBranch) {
      throw new Error('Changes were pushed straight to the base branch, so there is nothing to open a pull request for.');
    }
    if (this.state.commits.length === 0) throw new Error('Commit and push changes before opening a pull request.');
    const closes = this.state.ci?.source === 'issue' && !new RegExp(`#${this.state.ci.number}\\b`).test(body) ? `\n\nCloses #${this.state.ci.number}` : '';
    const footer = `${closes}\n\n---\n_Opened by ARO AI_`;
    const pr = await this.source.openChangeRequest(this.state.workBranch, this.state.baseBranch, title, body + footer);
    this.state.pullRequest = pr;
    this.emit({ type: 'pull_request', ...pr });
    return `Opened pull request #${pr.number}: ${pr.url}`;
  }

  private async ciStatus(): Promise<string> {
    const last = this.state.commits.at(-1);
    if (!last) return 'No commits pushed yet in this session.';
    const runs = await this.source.ciRuns(last.sha);
    if (runs.length === 0) return `No checks reported yet for ${last.sha.slice(0, 7)} (the repo may have no CI, or it has not started).`;
    const lines = runs.map((r) => `${r.name}: ${r.status}${r.conclusion ? ` / ${r.conclusion}` : ''}`);
    // Where the host has logs, the end of up to two failed jobs' logs: enough to see why.
    if (this.source.ciLog) {
      for (const r of runs.filter((r) => r.conclusion === 'failure' && r.id).slice(0, 2)) {
        const log = await this.source.ciLog(r.id!).catch(() => '');
        if (log) lines.push(`\n--- end of the log of ${r.name} ---\n${log.slice(-3_000)}`);
      }
    }
    return lines.join('\n');
  }

  /** Merges this session's own pull/merge request, after the user approved it, and only when no check failed or is running. */
  /**
   * Checked before the user is asked (no approval for something that would be refused) and again after they approve
   * (checks can fail in between). Returns why the action can't run now, or null.
   */
  async precheck(call: ToolCall): Promise<string | null> {
    if (this.services?.has(call.name)) return await this.services.precheck(call);
    if (call.name !== 'merge_pull_request') return null;
    return (await this.mergeProblem()).problem;
  }

  private async mergeProblem(): Promise<{ problem: string | null; checks: number }> {
    const word = changeRequestWord(this.source.provider);
    const pr = this.state.pullRequest;
    const no = (problem: string) => ({ problem, checks: 0 });
    if (this.state.ci) return no('ARO never merges from a comment.');
    if (!pr || this.state.commits.length === 0) return no(`ARO only merges the ${word} it opened in this session. Open one first.`);
    if (!this.source.mergeChangeRequest) return no(`Merging isn't available on this host.`);
    if (Object.keys(this.state.pending).length) return no('There are staged changes that are not committed. Commit them, or leave them out, first.');
    const runs = await this.source.ciRuns(this.state.commits.at(-1)!.sha);
    const failed = runs.filter((r) => r.status === 'completed' && ['failure', 'cancelled', 'timed_out', 'action_required'].includes(r.conclusion ?? ''));
    if (failed.length) return no(`Not merged: checks failed (${failed.map((r) => r.name).slice(0, 5).join(', ')}). Fix them first.`);
    const running = runs.filter((r) => r.status !== 'completed');
    if (running.length) return no(`Not merged yet: checks are still running (${running.map((r) => r.name).slice(0, 5).join(', ')}). Check again with get_ci_status.`);
    return { problem: null, checks: runs.length };
  }

  private async mergePullRequest(): Promise<string> {
    const word = changeRequestWord(this.source.provider);
    const { problem, checks } = await this.mergeProblem();
    if (problem) throw new Error(problem);
    const pr = this.state.pullRequest!;
    const out = await this.source.mergeChangeRequest!(pr.number);
    this.emit({ type: 'merged', number: pr.number, url: out.url, sha: out.sha });
    return `Merged ${word} #${pr.number} into ${this.state.baseBranch}${out.sha ? ` (${out.sha.slice(0, 7)})` : ''}: ${out.url}` +
      (checks ? '' : '. The repository reported no checks for it.');
  }
}

/** Several commands as one script: each is echoed, run in a subshell, and followed by its exit code. */
export function batchScript(commands: string[]): string {
  const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return commands.map((c) => `printf '\\n$ %s\\n' ${quote(c)}; ( ${c}\n) 2>&1; echo "[exit $?]"`).join('\n');
}

// ------------------------------------------------------------- validation

export function safePath(raw: string): string {
  const path = raw.trim().replace(/^\.\/+/, '');
  if (!path || path.length > 400) throw new Error('Invalid path');
  if (path.startsWith('/') || path.includes('\\')) throw new Error(`Invalid path: ${raw}`);
  const segments = path.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) throw new Error(`Invalid path: ${raw}`);
  if (segments[0] === '.git') throw new Error('The .git directory cannot be edited');
  return path;
}

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN (RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/, // AWS access key id
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/, // GitHub tokens
  /\bgithub_pat_[A-Za-z0-9_]{40,}\b/,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/, // GitLab personal access tokens
  /\bsk-(ant-|proj-)?[A-Za-z0-9_-]{32,}\b/, // OpenAI / Anthropic keys
  /\bAIza[0-9A-Za-z_-]{35}\b/, // Google API keys
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/, // Slack tokens
];

const SECRET_FILES = /(^|\/)(\.env(\..+)?|.*\.(jks|keystore|p12|pem)|id_rsa|key\.properties|service-account.*\.json)$/;

export function findSecrets(changes: FileChanges): string[] {
  const flagged: string[] = [];
  for (const [path, content] of Object.entries(changes)) {
    if (content === null) continue;
    if (/(^|\/)\.env\.(example|sample|template)$/.test(path)) continue;
    if (SECRET_FILES.test(path) || SECRET_PATTERNS.some((re) => re.test(content))) flagged.push(path);
  }
  return flagged;
}

function requireString(args: Record<string, unknown>, key: string, allowEmpty = false): string {
  const value = args[key];
  if (typeof value !== 'string' || (!allowEmpty && !value.trim())) throw new Error(`Missing argument: ${key}`);
  return value;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function optionalInt(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : value;
  return typeof n === 'number' && Number.isInteger(n) && n > 0 ? n : undefined;
}

export { GitHubError, ProviderError };
