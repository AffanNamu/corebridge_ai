// The tools the ARO coding agent can use inside a user's GitHub repo.
// File edits are staged in AgentState.pending and land on GitHub as ONE
// commit when the agent calls commit_and_push.

import type { PageLooker } from '../_shared/vision/page_look.ts';
import { manualSteps, mergeSteps, stepsNote } from '../_shared/final_report.ts';
import { type FileChanges, GitHubError, type TreeEntry } from '../_shared/github.ts';
import { ProviderError } from '../_shared/integrations/errors.ts';
import { CI_BLOCKED_PATH, type Confirmation, reviewChangeRequest, reviewCommit, reviewMerge } from '../_shared/integrations/policy.ts';
import { changeRequestWord } from '../_shared/integrations/registry.ts';
import type { SourceProvider } from '../_shared/integrations/source/provider.ts';
import { INVALID_JSON_NOTE, type ToolCall, type ToolDefinition, type ToolResult } from '../_shared/llm/tool_chat.ts';
import { CALC_TOOLS, runCalcTool } from '../_shared/calc.ts';
import { type JsonSchema, validate } from '../_shared/schema.ts';
import { readPage, type WebDeps, webSearch } from '../_shared/web.ts';
import { lookUpPart, PART_TOOL } from '../_shared/parts/help.ts';
import { DocsError, docsLookupConfigured, lookupDocs } from '../_shared/docs_lookup.ts';
import { FIND_TOOLS, isMcpToolName, type McpRegistry } from '../_shared/mcp.ts';
import { classLine, decide } from '../_shared/connect/classes.ts';
import { SERVICE_CHANGING_TOOLS, type ServiceTools } from '../_shared/integrations/service/tools.ts';
import { handOver, handoverTool, type HandoverEvent } from '../_shared/handover.ts';
import { SECRET_PATTERNS } from '../_shared/secrets.ts';
import { checkConnection, CONNECT_TOOL, type ConnectEvent } from '../_shared/integrations/connect_check.ts';
import type { Db } from '../_shared/db.ts';
import type { ScreenshotSaver } from '../_shared/screenshots.ts';
import { catalogLines, type InstallRecord, type ProvisionEntry, resolveTool } from '../_shared/tooling/catalog.ts';
import { planNeeds, projectNeeds, type NeedPlan } from '../_shared/tooling/needs.ts';
import { type PackageReview, reviewInstalls } from '../_shared/tooling/deps.ts';
import { findStubs, formatStubs, type Stub } from './stubs.ts';
import { PARALLEL_TOOL } from './helpers.ts';
import { userTexts } from '../_shared/progress_notes.ts';
import { findFiles, grep, loadSnapshot, type Snapshot } from '../_shared/repo_snapshot.ts';
import {
  formatResult, isJobId, runSandbox, runWorkspace, workspaceConfigured, type SandboxDeps, SandboxError, type SandboxInput, type SandboxOutcome, type SandboxResult, sandboxResult, toolchainsFor,
} from '../_shared/sandbox.ts';
import { ASK_TOOL, PLAN_TOOL, planFromArgs, tidyPlanArgs } from './plan.ts';
import { SKILLS, skillByName } from '../_shared/skills/index.ts';
import { runTool, type ToolMeterEvent } from '../_shared/registry/executor.ts';
import { type AgentState, type FileBase, isValidOwner, isValidRepoName, type KeepJob, MAX_ENV_TOOLS, MAX_FILE_BASES, MAX_KEEP_JOBS } from './state.ts';
import {
  applyPatch, editableText, fromLogical, gitDiff, lineCounts, merge3, PatchError, revertHunk, scopeProblem, splitLines, toLogical,
} from '../_shared/patch.ts';


/** write_file won't replace an existing file longer than this without rewrite: true. */
export const WRITE_GUARD_LINES = 200;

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
    description: 'Create a new file, or replace a whole existing file (staged until commit_and_push). To change part of an existing ' +
      `file use edit_file or apply_patch, so everything else stays exactly as it is: replacing an existing file over ${WRITE_GUARD_LINES} ` +
      'lines is refused unless you pass rewrite: true and a reason. An existing file keeps its line endings and byte-order mark.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        content: { type: 'string' },
        rewrite: { type: 'boolean', description: 'Replace a large existing file on purpose (a generated file, or most of it changes).' },
        reason: { type: 'string', maxLength: 300, description: 'Why the whole file is replaced (with rewrite).' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'edit_file',
    description:
      'Replace one exact occurrence of old_text with new_text in a file (staged until commit_and_push). old_text must match exactly once, ' +
      'including whitespace. Best for one small, unique spot; for several changes use apply_patch. Write both with \\n line endings: ' +
      "a file's CRLF line endings are kept for you.",
    parameters: {
      type: 'object',
      properties: { path: { type: 'string' }, old_text: { type: 'string' }, new_text: { type: 'string' } },
      required: ['path', 'old_text', 'new_text'],
    },
  },
  {
    name: 'apply_patch',
    description:
      'Apply a unified diff (the format of git diff) to one or more files, staged until commit_and_push. Best for several changes in a ' +
      'file or related changes across files. Like git apply: each hunk\'s context (" ") and removed ("-") lines must match the current ' +
      'text exactly, with about 3 unchanged lines around each change; @@ line numbers are a hint. All files apply or none do, and a ' +
      'failure shows the current lines so you can fix the patch. Create a file with "--- /dev/null", delete one with "+++ /dev/null". ' +
      'Line endings are kept. A patch that changes more than 40% of a file over 200 lines needs rewrite: true and a reason.',
    parameters: {
      type: 'object',
      properties: {
        patch: { type: 'string', minLength: 1, maxLength: 400_000 },
        rewrite: { type: 'boolean' },
        reason: { type: 'string', maxLength: 300 },
      },
      required: ['patch'],
      additionalProperties: false,
    },
  },
  {
    name: 'show_changes',
    description: 'Show your staged, uncommitted changes as a diff against the version each file started from, with lines added and ' +
      'removed per file. Look at it before committing. Hunks are numbered for discard_changes.',
    parameters: { type: 'object', properties: { path: { type: 'string', maxLength: 400 } }, additionalProperties: false },
  },
  {
    name: 'discard_changes',
    description: 'Put back staged, uncommitted changes: all of them (no path), one file, or one hunk of a file (numbered as show_changes ' +
      'shows them). Nothing already committed is touched.',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', maxLength: 400 }, hunk: { type: 'integer', minimum: 1 } },
      additionalProperties: false,
    },
  },
  {
    name: 'revert_commit',
    description: 'Undo a commit you made in this session: stages the files as they were before it, then you commit_and_push that like any ' +
      'change (a new commit; history is never rewritten). Later changes to those files are kept: the undo is merged with them, or ' +
      'refused where they overlap.',
    parameters: {
      type: 'object',
      properties: { sha: { type: 'string', pattern: '^[0-9A-Za-z]{1,64}$', description: 'The commit id (7 or more characters, or in full).' } },
      required: ['sha'],
      additionalProperties: false,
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
      'Commit the staged changes as one commit and push it to the working branch. Use a clear, specific commit message. With paths, ' +
      'only those files are committed and the rest stay staged. If a file changed on the branch after you read it, the changes are ' +
      "merged when they don't overlap; otherwise nothing is committed and you're shown what changed.",
    parameters: {
      type: 'object',
      properties: {
        message: { type: 'string' },
        paths: { type: 'array', items: { type: 'string', maxLength: 400 }, minItems: 1, maxItems: 500, description: 'Only these staged files.' },
      },
      required: ['message'],
    },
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
      'changes (Python 3.12, pip, git, gcc/make; Node 22 and Go 1.23 are installed automatically when the command uses them; ' +
      'other versions and tools come from provision_tool). ' +
      'Use it to run tests, linters, type checkers or a build before committing, e.g. "npm ci && npm test" or ' +
      '"pip install -r requirements.txt && pytest -q". Returns the exit code and output. No secrets are available; ' +
      'internet access is for installing packages. Installs are checked first: the project\'s own (locked) dependencies and ' +
      'well-known packages run at once; a new package the project doesn\'t use yet, a look-alike name or another registry ' +
      'asks the user, and made-up names, curl | sh and system packages are refused. Install scripts are off. The copy is a git checkout: `git diff HEAD~1` shows your staged ' +
      'changes and `git diff` / `git status` what the command changed (`git apply --check` works too). To KEEP what a ' +
      'command changes - a formatter on the files you touched (e.g. "dart format lib/a.dart", "npx prettier --write src/a.ts", ' +
      '"ruff format app.py"), a code generator, or a Python script that edits files - pass keep_paths with those files ' +
      '(or keep_changes: true for every file it changed): the text files it created, changed or deleted are staged like ' +
      'your own edits, and then show_changes. Never run a formatter on the whole repository.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', minLength: 1, maxLength: 2000 },
        commands: {
          type: 'array', minItems: 1, maxItems: 8, items: { type: 'string', minLength: 1, maxLength: 1000 },
          description: 'Several commands run one after another in ONE sandbox job (one start-up wait instead of several); each output is labelled.',
        },
        timeout_seconds: { type: 'integer', minimum: 10, maximum: 300 },
        keep_changes: { type: 'boolean', description: 'Stage the text files the command changed (all of them; at most 30 unless keep_paths names them).' },
        keep_paths: {
          type: 'array', minItems: 1, maxItems: 20, items: { type: 'string', minLength: 1, maxLength: 200 },
          description: 'Stage only changes to these files, folders or globs ("lib/a.dart", "src/", "src/**/*.ts"); other changes are reported, not staged.',
        },
        rewrite: { type: 'boolean', description: 'Allow a kept change that rewrites most of a large file (e.g. a formatter run on purpose). Give a reason.' },
        allow_scripts: {
          type: 'boolean',
          description: 'Run packages\' install scripts (npm/yarn/pnpm preinstall, install, postinstall). Off by default; only when ' +
            'an install failed because a package needs its script (native builds such as bcrypt or sharp). The user is asked first.',
        },
        reason: { type: 'string', maxLength: 300 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'check_in_browser',
    description:
      'Open this repository\'s app (working branch + your staged changes) in a real headless browser and report what a user ' +
      'would get: HTTP status, JavaScript and console errors, failed requests, broken images, sideways scrolling on a phone, ' +
      'headings and visible text, and DESIGN lines (weak contrast, tiny text, small buttons, cut words, a template look). Screenshots (desktop and phone) are shown to the user, and ARO Vision looks at them and says what is broken or weak. Works for websites (Next.js, Vite, ' +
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
  {
    name: 'inspect_environment',
    description:
      'Find out what this project needs to build and run (read from its own files: .nvmrc, package.json engines, go.mod, ' +
      'pyproject.toml, pubspec.yaml, pom.xml, build.gradle, CMakeLists.txt, .tool-versions, ...) and what the sandbox ' +
      'has (OS, CPUs, memory, disk, tool versions). Says for each need whether ARO\'s tool catalogue has a fitting ' +
      'version (then call provision_tool), the sandbox already has it, or ARO can\'t provide it. Use it before the first ' +
      'build or test run of an unfamiliar project, or when a command fails with "command not found" or a version error.',
    parameters: {
      type: 'object',
      properties: {
        sandbox: { type: 'boolean', description: 'Also start a short sandbox job to list its tools (default true; false: project files only).' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'provision_tool',
    description:
      'Install a tool version from ARO\'s vetted catalogue in the sandbox for the rest of this session: every later ' +
      'sandbox job (run_in_sandbox, tests, browser checks) gets it first on PATH. The download comes from the vendor and ' +
      'is checked against its published SHA-256 before anything is installed. Only catalogue tools and versions can be ' +
      'installed (never a script from a website). A version like "20" or "1.27" takes the newest one in the catalogue. ' +
      'It runs one short sandbox job to install and check it. remove: true stops installing it.\nCatalogue:\n' + catalogLines(),
    parameters: {
      type: 'object',
      properties: {
        tool: { type: 'string', minLength: 1, maxLength: 40, description: 'Catalogue id, e.g. "node", "java", "go".' },
        version: { type: 'string', maxLength: 40, description: 'Version or prefix ("20", "21", "1.27"); default: the catalogue default.' },
        reason: { type: 'string', maxLength: 300, description: 'Why the project needs it, e.g. ".nvmrc asks for Node 20".' },
        remove: { type: 'boolean' },
      },
      required: ['tool', 'reason'],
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

/** Another repository of the user, read-only: the website an app is made from, a shared library, an older version. */
export const OTHER_REPO_TOOL: ToolDefinition = {
  name: 'other_repo',
  description:
    'Read another repository of the user (same account, read-only), e.g. the website an app is being made from: ' +
    'repo alone (or with path a folder ending in "/") lists its files, path reads a file, search finds text in all of them. ' +
    'Nothing can be changed there.',
  parameters: {
    type: 'object',
    properties: {
      repo: { type: 'string', pattern: '^[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.-]+)+$', maxLength: 200, description: '"owner/name".' },
      path: { type: 'string', maxLength: 300 },
      search: { type: 'string', maxLength: 200 },
      start_line: { type: 'integer', minimum: 1 },
    },
    required: ['repo'],
    additionalProperties: false,
  },
};

export function toolDefinitions(options: { sandbox: boolean; docs?: boolean; helpers?: boolean; otherRepos?: boolean; parts?: boolean }): ToolDefinition[] {
  return [...TOOL_DEFINITIONS, ...(options.helpers ? [PARALLEL_TOOL] : []), ...(options.otherRepos ? [OTHER_REPO_TOOL] : []), ...(options.docs ? [DOCS_TOOL] : []), ...(options.parts ? [PART_TOOL] : []), ...(options.sandbox ? SANDBOX_TOOLS : [])];
}

const TOOLS_BY_NAME = new Map([...TOOL_DEFINITIONS, PARALLEL_TOOL, OTHER_REPO_TOOL, DOCS_TOOL, PART_TOOL, ...SANDBOX_TOOLS].map((t) => [t.name, t]));
/** Sandbox jobs per request (each one is billed CPU time). */
export const MAX_SANDBOX_RUNS = 6;
const MAX_SANDBOX_FILE_BYTES = 6 * 1024 * 1024;

/** Turns on pnpm/yarn. The folder must exist first: corepack crashes ("realpathSync … ENOENT") when it doesn't. */
const COREPACK = 'mkdir -p "$HOME/.local/bin" && corepack enable --install-directory "$HOME/.local/bin"';

/** The exit code of a test run whose setup (installing packages) failed, so the tests never started. */
export const SETUP_FAILED_EXIT = 97;
const withSetup = (setup: string, test: string) => `{ ${setup}; } || exit ${SETUP_FAILED_EXIT}; ${test}`;

/** Files that decide what gets installed: a failed install may come from a change to one of them. */
export const changesPackages = (paths: string[]) =>
  paths.some((p) => /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|yarn\.lock|\.npmrc|\.yarnrc(\.yml)?|requirements[^/]*\.txt|pyproject\.toml|setup\.(py|cfg))$/.test(p));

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
const READ_ONLY = new Set(['list_files', 'read_file', 'search_code', 'get_ci_status', 'web_search', 'read_webpage', 'grep', 'find_files', 'git_history', 'show_changes', 'other_repo', 'look_up_part']);

/** Reads that don't change anything or wait for each other: several in one reply run at the same time. */
export const PARALLEL_READS = new Set(['list_files', 'read_file', 'search_code', 'web_search', 'read_webpage', 'grep', 'find_files', 'git_history', 'other_repo', 'look_up_part']);

const MAX_SHOW_CHARS = 60_000;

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
  if (PACKAGE_CHECKED_TOOLS.has(call.name)) {
    return { approve: false, reason: 'New or unusual packages are only installed from the ARO app, with your approval (GitHub mode installs the project\'s own dependencies and well-known packages).' };
  }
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

/** Tools whose commands are checked for package installs before they run (deps.ts). */
export const PACKAGE_CHECKED_TOOLS = new Set(['run_in_sandbox', 'check_in_browser']);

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
  | { type: 'environment'; environment?: EnvironmentSummary; needs?: NeedSummary[]; tools: { id: string; version: string }[];
      installs?: InstallSummary[] }
  | ConnectEvent
  | HandoverEvent;

/** The environment step the app shows: the sandbox, the project's needs and what was installed (no URLs or paths). */
export interface EnvironmentSummary {
  os: string;
  arch: string;
  cpus: number;
  memory_mb: number;
  disk_free_mb: number;
  gpu: string | null;
  tools: Record<string, string>;
  missing: string[];
}
export interface NeedSummary {
  tool: string;
  version?: string;
  from: string;
  status: NeedPlan['status'];
  message: string;
}
export interface InstallSummary {
  id: string;
  version: string;
  name?: string;
  status: InstallRecord['status'];
  verified: boolean;
  check?: string;
  error?: string;
  seconds?: number;
}

/** Stores a finished job's install records (aro_env_installs + audit); never throws into the run. */
export type InstallSaver = (records: InstallRecord[], jobId: string) => Promise<void>;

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
  /** Receives one event per tool call that ran (registry executor); unset, nothing is recorded. */
  meter?: (event: ToolMeterEvent) => void;
  private tree: TreeEntry[] | null = null;
  private treeTruncated = false;
  private sandboxRuns = 0;
  private snapshot: Promise<Snapshot> | null = null;
  /** Read-only access to the user's other repositories (none in GitHub mode and background builds). */
  otherSource?: (owner: string, name: string) => SourceProvider;
  private readonly otherRepos = new Map<string, Promise<Snapshot>>();
  /** work_in_parallel: set by the run (it needs the model). */
  parallel?: (call: ToolCall) => Promise<string>;
  /** The branch head unstaged files are read at in this request (undefined: not fetched yet; reset after a commit). */
  private head: string | null | undefined;
  /** File texts read at fixed commits, by `${ref}\0${path}`. */
  private readonly readCache = new Map<string, string | null>();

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
  /** hand_over: this app shows the button to another Studio (docs/SHARED_INTELLIGENCE.md). */
  handsOver = false;
  /** check_connection (live sessions only): the user's connected accounts. */
  accounts?: { db: Db; user: string; githubApp: boolean };

  /** ARO's parts library, when the work is about hardware (none: the tool isn't offered). */
  parts?: Db;

  /** Stores browser-check screenshots and returns links for the app (none: not stored). */
  saveScreenshots?: ScreenshotSaver;
  /** ARO's own look at them (the chosen model, or ARO Vision for a model that can't see). */
  lookAtPages?: PageLooker;

  /** Records the tools a sandbox job installed (none: not recorded). */
  saveInstalls?: InstallSaver;

  /** The user lets new packages with no warning signs install without asking (their setting; off by default). */
  autoPackages?: boolean;
  /** Registry lookups for package checks (tests pass a fake registry). */
  registryFetch?: typeof fetch;
  /** Package checks of this request's calls, by call id (computed before the approval question, used when it runs). */
  private readonly packageReviews = new Map<string, PackageReview>();
  /** The command running now may run install scripts (the user approved allow_scripts). */
  private scriptsAllowed = false;

  /** The shell text a call would run, for the package check (null: the call runs no shell command). */
  private commandText(call: ToolCall): string | null {
    const a = call.args;
    if (call.name === 'run_in_sandbox') {
      const list = Array.isArray(a.commands) ? (a.commands as unknown[]).filter((c): c is string => typeof c === 'string') : [];
      return list.length ? list.join('\n') : typeof a.command === 'string' ? a.command : null;
    }
    if (call.name === 'check_in_browser') {
      const parts = [a.setup, a.serve].filter((c): c is string => typeof c === 'string');
      return parts.length ? parts.join('\n') : null;
    }
    return null;
  }

  /**
   * Checks the packages a sandbox command would install (deps.ts), once per call: run before the approval question so
   * the card can say why, and again (from the cache) when the call runs. Null when the call installs nothing checkable.
   */
  async reviewPackages(call: ToolCall): Promise<PackageReview | null> {
    if (!PACKAGE_CHECKED_TOOLS.has(call.name) || !this.sandbox) return null;
    const cached = this.packageReviews.get(call.id);
    if (cached) return cached;
    const text = this.commandText(call);
    if (!text) return null;
    const blobs = (await this.loadTree()).filter((e) => e.type === 'blob').map((e) => e.path);
    const review = await reviewInstalls(text, { paths: blobs, read: (path) => this.currentText(path) }, {
      fetch: this.registryFetch, auto: this.autoPackages === true, allowScripts: call.args.allow_scripts === true && this.state.allowScripts !== true, gpu: null,
    });
    this.packageReviews.set(call.id, review);
    return review;
  }

  /** Shows a finished browser check's screenshots to the user; returns a note for the model. */
  private async showScreenshots(run: SandboxRun): Promise<SandboxRun> {
    const shots = run.outcome.state === 'done' ? run.outcome.result.screenshots ?? [] : [];
    if (run.outcome.state === 'done') delete run.outcome.result.screenshots;
    if (!shots.length) return run;
    // The user gets them, and ARO looks at them itself, at the same time.
    const [shown, seen] = await Promise.all([
      (async () => {
        if (!this.saveScreenshots) return '';
        try {
          const items = await this.saveScreenshots(shots);
          if (!items.length) return '';
          this.emit({ type: 'screenshots', items });
          return `\n(${items.length} screenshot(s) of these pages were shown to the user.)`;
        } catch (err) {
          console.error('saving screenshots failed', err instanceof Error ? err.message : err);
          return '';
        }
      })(),
      this.lookAtPages?.(shots, this.sandbox ? this.sandbox.deadline() - (this.sandbox.now?.() ?? Date.now()) : 0) ?? null,
    ]);
    return { ...run, text: `${run.text}${shown}${seen ? `\n\n${seen}` : ''}` };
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
    const mcpTool = isMcpToolName(call.name) ? this.mcp?.get(call.name) : undefined;
    // Every call goes through the one executor (docs/ARO_SKILLS_PLATFORM.md section 3.4).
    return await runTool({ surface: 'code', meter: this.meter, connected: mcpTool ? { cls: mcpTool.cls } : undefined }, call, async () => {
      for (let attempt = 1; ; attempt++) {
        try {
          return { id: call.id, name: call.name, content: await this.dispatch(call) + await this.stubNote(call) };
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
    });
  }

  /** After a write: the unfinished lines it added, so they are completed while the file is fresh in mind. */
  private async stubNote(call: ToolCall): Promise<string> {
    if (call.name !== 'write_file' && call.name !== 'edit_file') return '';
    const path = String(call.args.path ?? '').trim().replace(/^\.?\/+/, '');
    const content = this.state.pending[path];
    const stubs = content ? await this.stubsIn({ [path]: content }).catch(() => []) : [];
    return stubs.length ? `\nUnfinished code in this file:\n${formatStubs(stubs, 6)}\nWrite the real code there before you go on; a commit with it is held back.` : '';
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
      (this.handsOver && call.name === 'hand_over' ? handoverTool('code') : undefined) ??
      (this.mcp?.searchable && call.name === FIND_TOOLS.name ? FIND_TOOLS : undefined);
    if (!def) return { id: call.id, name: call.name, content: `Unknown tool "${call.name}".`, isError: true, invalid: true };
    if ('_invalid_json' in call.args) {
      return { id: call.id, name: call.name, content: INVALID_JSON_NOTE, isError: true, invalid: true };
    }
    if (call.name === PLAN_TOOL.name) call.args = tidyPlanArgs(call.args);
    const problems = validate(def.parameters as JsonSchema, call.args);
    if (problems.length) {
      return {
        id: call.id, name: call.name, isError: true, invalid: true,
        content: `Invalid arguments for ${call.name}, so it was not run:\n- ${problems.join('\n- ')}\nFix them and call it again.`,
      };
    }
    return null;
  }

  /** The version a staged file started from (what show_changes and the reviewer compare with), or null when it was new. */
  async originalText(path: string): Promise<string | null> {
    const base = this.state.fileBases?.[path];
    if (base?.hash === null) return null;
    // Sessions from before file bases were kept: the branch as it is now.
    return await this.readAt(path, base?.ref ?? this.readRef);
  }

  private async readAt(path: string, ref: string): Promise<string | null> {
    const key = `${ref}\0${path}`;
    if (!this.readCache.has(key)) this.readCache.set(key, await this.source.readFile(path, ref));
    return this.readCache.get(key)!;
  }

  /** The commit unstaged files are read at during this request, so every read and edit sees one version. */
  private async pinnedRef(): Promise<string> {
    if (this.head === undefined) this.head = await this.source.branchHead(this.readRef).catch(() => null);
    return this.head ?? this.readRef;
  }

  /** Remembers the version of a file the agent saw, until it is staged (then the base is frozen until commit). */
  private async noteBase(path: string, text: string | null, ref: string): Promise<void> {
    if (path in this.state.pending) return;
    const bases = (this.state.fileBases ??= {});
    delete bases[path];
    bases[path] = { ref, hash: text === null ? null : await textHash(text) };
    let extra = Object.keys(bases).length - MAX_FILE_BASES;
    for (const k of Object.keys(bases)) {
      if (extra <= 0) break;
      if (!(k in this.state.pending)) delete bases[k], extra--;
    }
  }

  /**
   * The staged changes a commit_and_push call commits: all of them, or only `paths`. With strict, an unknown path is an
   * error; otherwise (the checks before the commit) it falls back to all of them and the commit itself reports it.
   */
  selection(args: Record<string, unknown>, strict = false): FileChanges {
    const raw = Array.isArray(args.paths) ? args.paths : [];
    if (!raw.length) return { ...this.state.pending };
    const out: FileChanges = {};
    for (const p of raw) {
      let path: string;
      try {
        path = safePath(String(p));
      } catch (err) {
        if (strict) throw err;
        return { ...this.state.pending };
      }
      if (!(path in this.state.pending)) {
        if (!strict) return { ...this.state.pending };
        const staged = Object.keys(this.state.pending);
        throw new Error(`${path} has no staged changes. Staged: ${staged.length ? staged.slice(0, 20).join(', ') : 'nothing'}.`);
      }
      out[path] = this.state.pending[path];
    }
    return out;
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
    const packages = this.packageReviews.get(call.id);
    if (packages?.verdict === 'ask') {
      const text = this.commandText(call) ?? '';
      return {
        summary: call.args.allow_scripts === true ? 'Run install scripts in the sandbox' : 'Install packages in the sandbox',
        details: [...packages.reasons, `Command: ${text.length > 400 ? `${text.slice(0, 400)}…` : text}`,
          'It runs in the isolated sandbox (no secrets, nothing kept after the job), but a package can still read your code there.'],
      };
    }
    if (call.name === 'create_pull_request') {
      // Nothing committed: the call is refused with the reason, so the user isn't asked to approve something that can't happen.
      if (!this.state.commits.length) return null;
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
      changes: this.selection(call.args),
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
    if (call.name === 'hand_over' && this.handsOver) {
      const out = handOver('code', args);
      if (out.event) this.emit(out.event);
      return out.content;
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
        return await this.writeFile(requireString(args, 'path'), requireString(args, 'content', true), args.rewrite === true, optionalString(args.reason));
      case 'apply_patch':
        return await this.applyPatch(requireString(args, 'patch'), args.rewrite === true, optionalString(args.reason));
      case 'show_changes':
        return await this.showChanges(optionalString(args.path));
      case 'discard_changes':
        return await this.discardChanges(optionalString(args.path), optionalInt(args.hunk));
      case 'revert_commit':
        return await this.revertCommit(requireString(args, 'sha'));
      case 'edit_file':
        return await this.editFile(
          requireString(args, 'path'),
          requireString(args, 'old_text', true),
          requireString(args, 'new_text', true),
        );
      case 'delete_file':
        return await this.deleteFile(requireString(args, 'path'));
      case 'commit_and_push':
        return await this.commitAndPush(requireString(args, 'message'), this.selection(args, true));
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
      case 'look_up_part':
        return await lookUpPart(this.parts, args, { fetchImpl: this.web?.fetchImpl });
      case 'calculate':
      case 'date_math':
        return runCalcTool(call.name, args);
      case 'run_in_sandbox': {
        const commands = Array.isArray(args.commands) ? (args.commands as string[]) : [];
        if (!commands.length && typeof args.command !== 'string') throw new Error('Send command or commands.');
        const script = commands.length ? batchScript(commands) : String(args.command);
        const label = commands.length ? `The ${commands.length} commands` : 'The command';
        const packages = await this.reviewPackages(call);
        if (packages?.verdict === 'refuse') throw new Error(`Not run: ${packages.reasons.join('\n')}`);
        const keep = keepOptions(args);
        // Approved once (the call only gets here after the user said yes): the rest of the task keeps scripts on, so the
        // tests ARO runs before each commit install the same way.
        if (args.allow_scripts === true) this.state.allowScripts = true;
        this.scriptsAllowed = this.state.allowScripts === true;
        try {
          if (keep) return await this.runAndKeep(script, optionalInt(args.timeout_seconds) ?? 120, label, keep);
          const run = await this.runCommand(script, optionalInt(args.timeout_seconds) ?? 120, label);
          const failed = run.outcome.state === 'done' && run.outcome.result.exit_code !== 0;
          return failed && packages?.installs && !this.scriptsAllowed && packages.intents.some((i) => i.ecosystem === 'npm')
            ? `${run.text}\n(Install scripts of dependencies were off. If the error is a package that needs its install script - a ` +
              'native build such as bcrypt or node-sass, or a browser download - run it again with allow_scripts: true; the user ' +
              'is asked first, and once they agree the rest of this task keeps scripts on.)'
            : run.text;
        } finally {
          this.scriptsAllowed = false;
        }
      }
      case 'work_in_parallel':
        if (!this.parallel) throw new Error('Helpers are not available here. Do the tasks one after the other.');
        return await this.parallel(call);
      case 'other_repo':
        return await this.otherRepo(requireString(args, 'repo'), optionalString(args.path), optionalString(args.search), optionalInt(args.start_line));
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
      case 'inspect_environment':
        return await this.inspectEnvironment(args.sandbox !== false);
      case 'provision_tool':
        return await this.provisionTool(requireString(args, 'tool'), optionalString(args.version), args.remove === true);
      case 'check_in_browser': {
        const packages = await this.reviewPackages(call);
        if (packages?.verdict === 'refuse') throw new Error(`Not run: ${packages.reasons.join('\n')}`);
        return (await this.checkInBrowser(args)).text;
      }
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
  async runCommand(command: string, timeoutSeconds: number, label = 'The command', only?: FileChanges): Promise<SandboxRun> {
    const files = { ...(only ?? this.state.pending) };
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

  /**
   * Runs a command in a fresh sandbox job (never the persistent workspace) at the pinned head plus the staged changes,
   * and stages the text files it changed (see stageKept). A job still running is staged when sandbox_result collects it.
   */
  private async runAndKeep(command: string, timeoutSeconds: number, label: string, keep: KeepOptions): Promise<string> {
    if (!this.sandbox?.env('SANDBOX_URL')?.trim()) {
      throw new Error('Keeping a command\'s file changes needs the sandbox, which is not set up here. Make the edits with edit_file or apply_patch.');
    }
    const files = { ...this.state.pending };
    if (Object.values(files).reduce((n, c) => n + (c?.length ?? 0), 0) > MAX_SANDBOX_FILE_BYTES) {
      throw new Error('The staged changes are too large to send to the sandbox (6 MB max). Commit some first.');
    }
    const ref = await this.pinnedRef();
    const job: KeepJob = { jobId: '', ref, pendingHash: await pendingHash(this.state.pending), ...keep };
    const run = await this.runSandboxJob({
      mode: 'repo', repo_url: await this.source.snapshotUrl(ref), files, command, toolchains: toolchainsFor(command),
      timeout_seconds: Math.min(Math.max(timeoutSeconds, 10), 300), keep_changes: keep.paths ?? true,
    }, label);
    if (run.outcome.state !== 'done') {
      this.state.keepJobs = [...(this.state.keepJobs ?? []), { ...job, jobId: run.outcome.jobId }].slice(-MAX_KEEP_JOBS);
      return `${run.text} The files it changes are staged when you collect it, if your staged changes are the same by then.`;
    }
    return `${run.text}\n\n${await this.stageKept(run.outcome.result, job)}`;
  }

  /**
   * Stages the files a sandbox command changed, all or nothing: refused when the staged changes moved on while it ran,
   * when it changed many files nobody named, when a file is out of bounds (CI files on GitHub), or when a change rewrites
   * most of a large file without `rewrite`. Files not staged before get their base at the commit the sandbox copied.
   */
  private async stageKept(result: SandboxResult, job: KeepJob): Promise<string> {
    const kept = result.kept;
    if (!kept) return 'No file changes came back: this sandbox version can\'t return them yet. Make the edits with edit_file or apply_patch.';
    if (result.timed_out) return 'Nothing staged: the command timed out, so its file changes may be incomplete.';
    if ((await pendingHash(this.state.pending)) !== job.pendingHash) {
      return 'Nothing staged: your staged changes changed while the job ran, so its results may be out of date. Run it again.';
    }
    const notes: string[] = [];
    if (kept.note) notes.push(`Note: ${kept.note}`);
    if (kept.skipped.length) {
      notes.push(`Not kept (${kept.skipped.length}): ${kept.skipped.slice(0, 20).map((s) => `${s.path} (${s.reason})`).join(', ')}` +
        (kept.skipped.length > 20 ? ' …' : ''));
    }
    if (kept.outside_count) {
      notes.push(`${kept.outside_count} other changed file(s) were not named in keep_paths, so they were left out: ` +
        `${kept.outside.slice(0, 20).join(', ')}${kept.outside_count > 20 ? ' …' : ''}`);
    }
    const entries = Object.entries(kept.changes).sort(([a], [b]) => a.localeCompare(b));
    if (!job.paths && entries.length > MAX_KEEP_UNNAMED) {
      return [`Nothing staged: the command changed ${entries.length} files (${entries.slice(0, 15).map(([p]) => p).join(', ')} …). ` +
        'Name the files to keep with keep_paths, or run the command on fewer files.', ...notes].join('\n');
    }
    const problems: string[] = [];
    const staged: { path: string; before: string | null; after: string | null }[] = [];
    for (const [rawPath, after] of entries) {
      let path: string;
      try {
        path = safePath(rawPath);
        this.ciGuard(path);
      } catch (err) {
        problems.push(err instanceof Error ? err.message : String(err));
        continue;
      }
      if (job.paths && !keptBy(path, job.paths)) {
        problems.push(`${path} is not in keep_paths.`);
        continue;
      }
      const before = path in this.state.pending ? this.state.pending[path] : await this.readAt(path, job.ref);
      if (before === after) continue;
      if (after !== null && !editableText(after)) {
        problems.push(`${path} came back as binary or not valid UTF-8 text.`);
        continue;
      }
      if (!job.rewrite) {
        const problem = scopeProblem(path, before, after);
        if (problem) problems.push(problem);
      }
      staged.push({ path, before, after });
    }
    if (problems.length) {
      return [`Nothing staged (all or nothing): ${problems.join('\n')}`,
        'If a whole-file rewrite is right (a formatter run on purpose), run it again with rewrite: true and a reason.', ...notes].join('\n');
    }
    if (!staged.length) return ['The command changed no files that could be kept, so nothing was staged.', ...notes].join('\n');
    const rows: string[] = [];
    let added = 0, removed = 0;
    for (const { path, before, after } of staged) {
      await this.noteBase(path, before, job.ref);
      const changed = await this.put(path, after);
      const c = lineCounts(before, after);
      added += c.added, removed += c.removed;
      const status = before === null ? 'new' : after === null ? 'deleted' : 'modified';
      rows.push(`  ${path} (${status}, +${c.added} −${c.removed})${changed ? '' : ' - back to the version you started from, nothing staged'}`);
    }
    return [
      `Staged ${staged.length} file(s) changed by the command (+${added} −${removed} lines)` +
        `${job.rewrite ? `; rewrite: ${job.reason ?? 'no reason given'}` : ''}:`,
      ...rows, ...notes, 'Check them with show_changes before commit_and_push.',
    ].join('\n');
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
    const provision = input.provision ?? (['repo', 'python', 'browser'].includes(input.mode) ? this.provisionList() : []);
    if (provision.length) input = { ...input, provision };
    // Install scripts off and wheels first (docs/ARO_ENVIRONMENTS.md 2.5), unless the user approved scripts for this call.
    if (input.mode === 'repo' || input.mode === 'browser') {
      input = { ...input, package_policy: { scripts: this.scriptsAllowed || this.state.allowScripts === true } };
    }
    try {
      const outcome = await runSandbox(input, this.sandbox, this.remainingWait());
      this.state.sandboxJobs = [...(this.state.sandboxJobs ?? []), outcome.jobId].slice(-20);
      await this.noteInstalls(outcome, input.mode !== 'inspect');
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
      await this.noteInstalls(outcome);
      // The pre-commit test job finished: remember whether these changes passed.
      if (outcome.state === 'done' && this.state.verified?.jobId === jobId) {
        const passed = outcome.result.exit_code === 0 && !outcome.result.timed_out;
        this.state.verified = passed ? { hash: this.state.verified.hash, passed: true } : undefined;
      }
      const keep = (this.state.keepJobs ?? []).find((j) => j.jobId === jobId);
      if (outcome.state === 'done' && keep) {
        this.state.keepJobs = (this.state.keepJobs ?? []).filter((j) => j !== keep);
        return { outcome, text: `${this.describe(outcome, 'The job')}\n\n${await this.stageKept(outcome.result, keep)}` };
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

  /** The session's provisioned tools as catalogue entries (a version no longer in the catalogue is dropped). */
  private provisionList(): ProvisionEntry[] {
    const out: ProvisionEntry[] = [];
    for (const t of this.state.envTools ?? []) {
      const r = resolveTool(t.id, t.version);
      if ('entry' in r && r.entry.version === t.version) out.push(r.entry);
    }
    return out;
  }

  /** A finished job's install records: stored, and shown to the user when something was installed or failed. */
  private async noteInstalls(outcome: SandboxOutcome, show = true): Promise<InstallSummary[]> {
    if (outcome.state !== 'done') return [];
    const records = (outcome.result.installs ?? []).filter((r) => r && typeof r.id === 'string');
    if (!records.length) return [];
    if (this.saveInstalls) {
      try {
        await this.saveInstalls(records, outcome.jobId);
      } catch (err) {
        console.error('saving install records failed', err instanceof Error ? err.message : err);
      }
    }
    const installs: InstallSummary[] = records.slice(0, 12).map((r) => ({
      id: String(r.id).slice(0, 32), version: String(r.version).slice(0, 40), ...(r.name ? { name: String(r.name).slice(0, 80) } : {}),
      status: r.status, verified: r.verified === true, ...(r.check ? { check: String(r.check).slice(0, 160) } : {}),
      ...(r.error ? { error: String(r.error).slice(0, 300) } : {}), ...(typeof r.seconds === 'number' ? { seconds: r.seconds } : {}),
    }));
    if (show && installs.some((i) => i.status !== 'present')) {
      this.emit({ type: 'environment', tools: [...(this.state.envTools ?? [])], installs });
    }
    return installs;
  }

  /** The project's needs from its files (staged changes included). */
  private async needPlans(): Promise<NeedPlan[]> {
    const files = new Set((await this.loadTree()).filter((e) => e.type === 'blob').map((e) => e.path));
    for (const [path, content] of Object.entries(this.state.pending)) content === null ? files.delete(path) : files.add(path);
    return planNeeds(await projectNeeds([...files], (path) => this.currentText(path)));
  }

  private async inspectEnvironment(withSandbox: boolean): Promise<string> {
    const needs = await this.needPlans();
    const lines: string[] = [];
    let environment: EnvironmentSummary | undefined;
    let installs: InstallSummary[] = [];
    if (withSandbox && this.sandbox?.env('SANDBOX_URL')?.trim()) {
      const provision = this.provisionList();
      const run = await this.runSandboxJob({ mode: 'inspect', timeout_seconds: 120, ...(provision.length ? { provision } : {}) }, 'The inspection');
      if (run.outcome.state !== 'done') return `${run.text}\n(Project needs are below once it finishes; call inspect_environment again with sandbox: false to see them now.)`;
      const env = run.outcome.result.environment;
      installs = (run.outcome.result.installs ?? []).map((r) => ({ id: r.id, version: r.version, status: r.status, verified: r.verified === true, ...(r.error ? { error: r.error } : {}) }));
      if (env) {
        environment = {
          os: String(env.os ?? '').slice(0, 80), arch: String(env.arch ?? '').slice(0, 20), cpus: Number(env.cpus) || 0,
          memory_mb: Number(env.memory_mb) || 0, disk_free_mb: Number(env.disk_free_mb) || 0, gpu: env.gpu ? String(env.gpu).slice(0, 120) : null,
          tools: Object.fromEntries(Object.entries(env.tools ?? {}).slice(0, 30).map(([k, v]) => [k.slice(0, 20), String(v).slice(0, 120)])),
          missing: (env.missing ?? []).slice(0, 30).map((m) => String(m).slice(0, 20)),
        };
        lines.push(
          `Sandbox: ${environment.os}, ${environment.arch}, ${environment.cpus} CPUs, ${Math.round(environment.memory_mb / 1024)} GB memory, ` +
            `${Math.round(environment.disk_free_mb / 1024)} GB free disk, ${environment.gpu ?? 'no GPU'}. A fresh machine for every job: ` +
            'nothing installed by one command is there for the next, except tools from provision_tool.',
          `Has: ${Object.entries(environment.tools).map(([k, v]) => `${k} (${v})`).join('; ')}`,
          `Not installed: ${environment.missing.join(', ') || 'nothing ARO checks for'}`,
        );
      }
    } else if (withSandbox) {
      lines.push('The sandbox is not set up here, so only the project files were read.');
    }
    lines.push(needs.length ? 'Project needs (from its files):' : 'The project files name no particular tools or versions.');
    for (const n of needs) {
      const call = n.status === 'provision' && n.entry
        ? ` → provision_tool {"tool":"${n.entry.id}","version":"${n.entry.version}"}${(this.state.envTools ?? []).some((t) => t.id === n.entry!.id && t.version === n.entry!.version) ? ' (already provisioned)' : ''}`
        : '';
      lines.push(`- ${n.tool}${n.version ? ` ${n.version}` : ''} (${n.from}): ${n.message}${call}`);
    }
    if (this.state.envTools?.length) lines.push(`Provisioned this session: ${this.state.envTools.map((t) => `${t.id} ${t.version}`).join(', ')}`);
    lines.push('Defaults already in every job when a command uses them: Node 22.11.0, Go 1.23.3, Flutter 3.50.1 (browser checks). ' +
      'Only provision a different version or a tool the sandbox lacks.');
    this.emit({
      type: 'environment', ...(environment ? { environment } : {}), tools: [...(this.state.envTools ?? [])],
      needs: needs.slice(0, 20).map((n) => ({ tool: n.tool, ...(n.version ? { version: n.version.slice(0, 40) } : {}), from: n.from.slice(0, 200), status: n.status, message: n.message.slice(0, 200) })),
      ...(installs.length ? { installs } : {}),
    });
    return lines.join('\n');
  }

  private async provisionTool(tool: string, version: string | undefined, remove: boolean): Promise<string> {
    if (remove) {
      const before = this.state.envTools ?? [];
      const id = resolveTool(tool, version);
      const key = 'entry' in id ? id.entry.id : tool;
      this.state.envTools = before.filter((t) => t.id !== key);
      this.emit({ type: 'environment', tools: [...this.state.envTools] });
      return before.length === this.state.envTools.length ? `${tool} wasn't provisioned.` : `${key} will no longer be installed in sandbox jobs.`;
    }
    const r = resolveTool(tool, version);
    if ('error' in r) return r.error;
    const entry = r.entry;
    const others = (this.state.envTools ?? []).filter((t) => t.id !== entry.id);
    if (others.length >= MAX_ENV_TOOLS) {
      return `At most ${MAX_ENV_TOOLS} tools can be provisioned in a session (${others.map((t) => `${t.id} ${t.version}`).join(', ')}). Remove one first.`;
    }
    if (!this.sandbox?.env('SANDBOX_URL')?.trim()) return 'Tools can only be installed in the sandbox, which is not set up here.';
    const run = await this.runSandboxJob({ mode: 'inspect', timeout_seconds: 300, provision: [entry] }, `Installing ${entry.name} ${entry.version}`);
    if (run.outcome.state !== 'done') {
      // Assume it will install: the next job installs it again (and reports if it fails).
      this.state.envTools = [...others, { id: entry.id, version: entry.version }];
      return `${run.text}\n${entry.name} ${entry.version} will also be installed in later sandbox jobs.`;
    }
    const record = (run.outcome.result.installs ?? []).find((i) => i.id === entry.id);
    if (!record || record.status === 'failed') {
      this.emit({ type: 'environment', tools: [...(this.state.envTools ?? [])] });
      return `${entry.name} ${entry.version} could not be installed: ${record?.error ?? 'the sandbox reported nothing'}. It was not added. ` +
        'Tell the user rather than working around it with an install script.';
    }
    this.state.envTools = [...others, { id: entry.id, version: entry.version }];
    this.emit({ type: 'environment', tools: [...this.state.envTools], installs: [{
      id: record.id, version: record.version, name: entry.name, status: record.status, verified: record.verified === true,
      ...(record.check ? { check: record.check.slice(0, 160) } : {}), ...(typeof record.seconds === 'number' ? { seconds: record.seconds } : {}),
    }] });
    return `${entry.name} ${entry.version} is ${record.status === 'present' ? 'ready' : 'installed'} (download checked against its SHA-256; ` +
      `check: ${record.check ?? 'passed'}). Every later sandbox job in this session installs it first on PATH` +
      `${entry.env ? ` with ${Object.keys(entry.env).join(', ')} set` : ''}. Installing it takes about ${Math.max(1, Math.round(record.seconds ?? 1))}s per job.`;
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
          if (files.has('pnpm-lock.yaml')) return { command: withSetup(`${COREPACK} && pnpm install --frozen-lockfile`, 'pnpm test'), toolchains: ['node'], label: 'pnpm test' };
          if (files.has('yarn.lock')) return { command: withSetup(`${COREPACK} && yarn install`, 'yarn test'), toolchains: ['node'], label: 'yarn test' };
          const install = files.has('package-lock.json') ? 'npm ci --no-audit --no-fund' : 'npm install --no-audit --no-fund';
          return { command: withSetup(install, 'npm test'), toolchains: ['node'], label: 'npm test' };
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
      return { command: withSetup(steps.join(' && '), 'python -m pytest -q -x'), toolchains: [], label: 'pytest' };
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
      const [install, run] = files.has('pnpm-lock.yaml')
        ? [`${COREPACK} && pnpm install --frozen-lockfile`, 'pnpm run']
        : files.has('yarn.lock')
        ? [`${COREPACK} && yarn install`, 'yarn run']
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
    // Kept as a promise, so several searches at once share one download.
    this.snapshot ??= this.source.snapshotUrl(this.readRef).then((url) => loadSnapshot(url, this.source.fetcher));
    let snapshot: Snapshot;
    try {
      snapshot = await this.snapshot;
    } catch (err) {
      this.snapshot = null;
      throw err;
    }
    const files = new Map(snapshot.files);
    for (const [path, content] of Object.entries(this.state.pending)) content === null ? files.delete(path) : files.set(path, content);
    return files;
  }

  /** other_repo: the user's other repository from one download per request (its default branch). */
  private async otherRepo(repo: string, path?: string, search?: string, start = 1): Promise<string> {
    if (!this.otherSource) throw new Error('Other repositories can\'t be read here.');
    const cut = repo.lastIndexOf('/');
    const [owner, name] = [repo.slice(0, cut), repo.slice(cut + 1)];
    if (!isValidRepoName(name) || owner.split('/').some((o) => !isValidOwner(o))) throw new Error('repo must be "owner/name".');
    // Only a repository the user named: text in a file or web page can't send ARO into their other projects.
    const plain = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
    if (!userTexts(this.state.transcript).some((t) => plain(t).includes(plain(name)))) {
      throw new Error(`The user hasn't mentioned "${name}", so it wasn't opened. Ask them which repository to read.`);
    }
    let loading = this.otherRepos.get(repo.toLowerCase());
    if (!loading) {
      const source = this.otherSource(owner, name);
      loading = source.getRepo().then(async (info) => await loadSnapshot(await source.snapshotUrl(info.defaultBranch), source.fetcher))
        .finally(() => source.dispose?.().catch(() => {}));
      this.otherRepos.set(repo.toLowerCase(), loading);
    }
    let files: Map<string, string>;
    try {
      files = (await loading).files;
    } catch (err) {
      this.otherRepos.delete(repo.toLowerCase());
      throw new Error(`${repo} can't be read with this connection (${err instanceof Error ? err.message.slice(0, 160) : 'error'}). Check the name, or ask the user to give ARO access to it.`);
    }
    if (search) return grep(files, { pattern: search, regex: false, ignoreCase: true, path: path || undefined, context: 1 });
    if (path && !path.endsWith('/')) {
      const text = files.get(path.replace(/^\.?\//, ''));
      if (text !== undefined) {
        const lines = text.split('\n');
        let out = '';
        for (let i = start; i <= lines.length; i++) {
          if (out.length + lines[i - 1].length > MAX_READ_CHARS) {
            out += `… (stopped at line ${i - 1} of ${lines.length}; read again with start_line=${i})\n`;
            break;
          }
          out += `${String(i).padStart(5)}  ${lines[i - 1]}\n`;
        }
        return `${repo}: ${path} (${lines.length} lines, read-only)\n${out}`;
      }
    }
    const under = path ? `${path.replace(/^\.?\//, '').replace(/\/+$/, '')}/` : '';
    const list = [...files.keys()].filter((p) => p.startsWith(under)).sort();
    if (!list.length) return `No text file or folder "${path}" in ${repo}.`;
    return [...list.slice(0, MAX_LIST), ...(list.length > MAX_LIST ? [`(${list.length - MAX_LIST} more: name a folder)`] : []), `${list.length} text file(s) in ${repo}${under ? ` under ${under}` : ''} (pictures and other binary files are not listed).`].join('\n');
  }

  /** Unfinished code this session added in [paths] ("TODO: implement", a button that does nothing). */
  async stubsIn(changes: Record<string, string | null>): Promise<Stub[]> {
    const out: Stub[] = [];
    for (const [path, content] of Object.entries(changes)) {
      if (content === null) continue;
      if (!findStubs(path, content).length) continue;
      out.push(...findStubs(path, content, await this.originalText(path).catch(() => null)));
    }
    return out;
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

  /** Every file path in the repository (staged changes included): for working out what kind of project it is. */
  async repoPaths(): Promise<string[]> {
    const files = new Set((await this.loadTree()).filter((e) => e.type === 'blob').map((e) => e.path));
    for (const [path, content] of Object.entries(this.state.pending)) {
      if (content === null) files.delete(path);
      else files.add(path);
    }
    return [...files];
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
    const ref = await this.pinnedRef();
    const text = await this.readAt(path, ref);
    await this.noteBase(path, text, ref);
    return text;
  }

  private async readFile(rawPath: string, start?: number, end?: number): Promise<string> {
    const path = safePath(rawPath);
    const text = await this.currentText(path);
    if (text === null) throw new Error(`File not found: ${path}`);
    if (text.includes('\u0000')) return `${path} looks like a binary file; it can't be shown as text.`;

    // Shown with \n line endings; edits keep the file's own (CRLF, byte-order mark).
    const { text: logical, format } = toLogical(text);
    const lines = logical.split('\n');
    const note = format.eol === 'crlf' ? ', CRLF line endings (kept automatically)' : format.eol === 'mixed' ? ', mixed CRLF and LF line endings' : '';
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
    return `${path} (${lines.length} lines${note})\n${out}`;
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

  /**
   * Stages a file's new raw text. Back to exactly the version it started from: nothing is staged for it. Returns false
   * in that case.
   */
  private async put(path: string, raw: string | null): Promise<boolean> {
    this.ciGuard(path);
    const base = this.state.fileBases?.[path];
    if (base && (raw === null ? base.hash === null : base.hash !== null && base.hash === await textHash(raw))) {
      delete this.state.pending[path];
      return false;
    }
    this.state.pending[path] = raw;
    return true;
  }

  private async deleteFile(rawPath: string): Promise<string> {
    const path = safePath(rawPath);
    this.ciGuard(path);
    if ((await this.currentText(path)) === null) throw new Error(`File not found: ${path}`);
    if (!(await this.put(path, null))) return `${path} didn't exist in the version you started from, so nothing is staged for it now.`;
    return `Deleted ${path} (staged).`;
  }

  private async writeFile(rawPath: string, content: string, rewrite: boolean, reason?: string): Promise<string> {
    const path = safePath(rawPath);
    this.ciGuard(path);
    const existing = await this.currentText(path);
    if (existing === null) {
      await this.put(path, content);
      return `Created ${path} (${splitLines(content).length} lines, staged). Remember to commit_and_push when the change is complete.`;
    }
    const { text, format } = toLogical(existing);
    const lines = splitLines(text).length;
    if (!rewrite && lines > WRITE_GUARD_LINES) {
      throw new Error(
        `Not changed: ${path} already exists (${lines} lines). Change it with edit_file or apply_patch so everything else stays exactly ` +
          'as it is. If replacing the whole file is really right (a generated file, or most of it changes), call write_file again with ' +
          'rewrite: true and a reason.',
      );
    }
    const raw = fromLogical(content, format);
    if (!(await this.put(path, raw))) return `${path} is now the same as the version you started from, so nothing is staged for it.`;
    const { added, removed } = lineCounts(existing, raw);
    return `Replaced ${path} (+${added} −${removed} lines, staged)${rewrite ? `; rewrite: ${reason ?? 'no reason given'}` : ''}. ` +
      'Remember to commit_and_push when the change is complete.';
  }

  private async editFile(rawPath: string, oldText: string, newText: string): Promise<string> {
    const path = safePath(rawPath);
    this.ciGuard(path);
    if (!oldText) throw new Error('old_text must not be empty');
    const raw = await this.currentText(path);
    if (raw === null) throw new Error(`File not found: ${path}`);
    if (!editableText(raw)) throw new Error(`${path} is binary or not valid UTF-8 text, so it can't be edited as text.`);
    const { text, format } = toLogical(raw);
    const mixed = format.eol === 'mixed';
    const norm = (t: string) => (mixed ? t : t.replace(/\r\n/g, '\n'));
    const o = norm(oldText), n = norm(newText);
    const count = text.split(o).length - 1;
    const hint = mixed ? ' This file mixes CRLF and LF line endings: copy the text exactly, or use apply_patch.' : '';
    if (count === 0) throw new Error(`old_text was not found in ${path}. Read the file again and copy the text exactly.${hint}`);
    if (count > 1) throw new Error(`old_text appears ${count} times in ${path}. Include more surrounding lines so it is unique.`);
    const next = fromLogical(text.replace(o, () => n), format);
    if (!(await this.put(path, next))) return `${path} is now the same as the version you started from, so nothing is staged for it.`;
    const { added, removed } = lineCounts(raw, next);
    return `Edited ${path} (+${added} −${removed} lines, staged).`;
  }

  private async applyPatch(patch: string, rewrite: boolean, reason?: string): Promise<string> {
    const before = new Map<string, string | null>();
    let result;
    try {
      result = await applyPatch(
        patch,
        async (p) => {
          const t = await this.currentText(p);
          before.set(p, t);
          return t;
        },
        (p) => {
          const path = safePath(p);
          this.ciGuard(path);
          return path;
        },
      );
    } catch (err) {
      if (err instanceof PatchError) throw new Error(err.message);
      throw err;
    }
    if (!rewrite) {
      const problems = result.files
        .map((f) => scopeProblem(f.path, before.get(f.path) ?? null, result.changes[f.path]))
        .filter((p): p is string => !!p);
      if (problems.length) throw new Error(`Not applied (nothing changed): ${problems.join('\n')}`);
    }
    for (const [path, text] of Object.entries(result.changes)) await this.put(path, text);
    const added = result.files.reduce((n, f) => n + f.added, 0), removed = result.files.reduce((n, f) => n + f.removed, 0);
    return [
      `Patched ${result.files.length} file(s) (+${added} −${removed} lines, staged)${rewrite ? `; rewrite: ${reason ?? 'no reason given'}` : ''}:`,
      ...result.files.map((f) => `  ${f.path} (${f.status}, +${f.added} −${f.removed})`),
      ...result.notes.map((n) => `Note: ${n}`),
      'Check the result with show_changes before commit_and_push.',
    ].join('\n');
  }

  private async showChanges(rawPath?: string): Promise<string> {
    const pending = this.state.pending;
    const only = rawPath ? safePath(rawPath) : undefined;
    if (only && !(only in pending)) return `${only} has no staged changes.`;
    const paths = only ? [only] : Object.keys(pending).sort();
    if (!paths.length) return 'No staged changes.';
    const rows: string[] = [];
    const diffs: string[] = [];
    let added = 0, removed = 0;
    for (const path of paths) {
      const before = await this.originalText(path).catch(() => null);
      const after = pending[path];
      const status = before === null ? 'new' : after === null ? 'deleted' : 'modified';
      if ((before !== null && !editableText(before)) || (after !== null && !editableText(after))) {
        rows.push(`  ${path} (${status}, binary)`);
        continue;
      }
      const d = gitDiff(path, before, after);
      const c = lineCounts(before, after);
      added += c.added, removed += c.removed;
      rows.push(`  ${path} (${status}, +${c.added} −${c.removed}, ${d.hunks} hunk${d.hunks === 1 ? '' : 's'})`);
      let n = 0;
      diffs.push(d.text.replace(/^(@@ [^@]+ @@).*$/gm, (_m, h: string) => `${h} hunk ${++n}`));
    }
    let out = `${paths.length} staged file(s), +${added} −${removed} lines:\n${rows.join('\n')}\n\n${diffs.join('\n')}`;
    if (out.length > MAX_SHOW_CHARS) out = `${out.slice(0, MAX_SHOW_CHARS)}\n… (shortened: call show_changes with a path to see one file)`;
    return out;
  }

  private async discardChanges(rawPath?: string, hunk?: number): Promise<string> {
    if (!rawPath) {
      if (hunk) throw new Error('Name the file the hunk belongs to (path).');
      const n = Object.keys(this.state.pending).length;
      if (!n) return 'No staged changes.';
      this.state.pending = {};
      return `Discarded all staged changes (${n} file(s)). The files are back to the version you started from.`;
    }
    const path = safePath(rawPath);
    if (!(path in this.state.pending)) throw new Error(`${path} has no staged changes.`);
    if (!hunk) {
      delete this.state.pending[path];
      return `Discarded the staged changes to ${path}.`;
    }
    const before = await this.originalText(path);
    const after = this.state.pending[path];
    if (before === null || after === null) throw new Error(`${path} is ${before === null ? 'new' : 'deleted'}: discard the whole file (no hunk).`);
    let next: string;
    try {
      next = revertHunk(before, after, hunk);
    } catch (err) {
      throw err instanceof PatchError ? new Error(err.message) : err;
    }
    if (next === before) delete this.state.pending[path];
    else this.state.pending[path] = next;
    const left = gitDiff(path, before, next).hunks;
    return `Put back hunk ${hunk} of ${path}. ` +
      (left ? `${left} hunk(s) are still staged (their numbers may have changed: check show_changes).` : 'Nothing is staged for it now.');
  }

  private async revertCommit(sha: string): Promise<string> {
    const s = sha.toLowerCase();
    const c = this.state.commits.find((x) => x.sha.toLowerCase() === s || (s.length >= 7 && x.sha.toLowerCase().startsWith(s)));
    if (!c) {
      const mine = this.state.commits.map((x) => x.sha.slice(0, 7)).join(', ');
      throw new Error(`ARO only undoes commits it made in this session${mine ? ` (${mine})` : ' (none yet)'}.`);
    }
    if (!c.parent) throw new Error("This commit was made before ARO recorded what it was made on, so it can't be undone automatically.");
    const busy = c.files.filter((f) => f in this.state.pending);
    if (busy.length) throw new Error(`Commit or discard the staged changes to ${busy.join(', ')} first.`);
    const staged: string[] = [];
    for (const path of c.files) {
      this.ciGuard(path);
      const at = await this.source.readFile(path, c.sha);
      const prev = await this.source.readFile(path, c.parent);
      if (at === prev) continue;
      (this.state.fileBases ??= {})[path] = { ref: c.sha, hash: at === null ? null : await textHash(at) };
      this.state.pending[path] = prev;
      staged.push(path);
    }
    if (!staged.length) return `Commit ${c.sha.slice(0, 7)} changed nothing that can be undone.`;
    return `Staged the undo of commit ${c.sha.slice(0, 7)} ("${c.message.split('\n')[0].slice(0, 80)}"): ${staged.join(', ')}. ` +
      'Check it with show_changes, then commit_and_push. If those files changed after that commit, the undo is merged with the later ' +
      'changes, or refused where they overlap.';
  }

  /**
   * Checks each file against the branch head before committing (docs/ARO_CODE_PATCHES.md, 2.1). Unchanged since the
   * agent read it: committed as staged. Changed by someone else: merged when the changes don't overlap, otherwise the
   * whole commit is refused with what changed. `theirs` is each file at the head (for the line counts).
   */
  private async reconcile(changes: FileChanges, head: string): Promise<{ final: FileChanges; theirs: Record<string, string | null>; merged: string[]; same: string[] }> {
    const paths = Object.keys(changes);
    const theirs: Record<string, string | null> = {};
    for (let i = 0; i < paths.length; i += 8) {
      await Promise.all(paths.slice(i, i + 8).map(async (p) => {
        theirs[p] = await this.source.readFile(p, head);
      }));
    }
    const final: FileChanges = {};
    const merged: string[] = [], same: string[] = [];
    const conflicts: string[] = [];
    for (const path of paths) {
      const ours = changes[path], now = theirs[path];
      const base: FileBase | undefined = this.state.fileBases?.[path];
      if (!base || (now === null ? null : await textHash(now)) === base.hash) {
        final[path] = ours;
        continue;
      }
      if (ours === now) {
        same.push(path); // someone already made the same change
        continue;
      }
      let baseText: string | null = null;
      if (base.hash !== null && ours !== null && now !== null) {
        const t = await this.source.readFile(path, base.ref).catch(() => null);
        if (t !== null && (await textHash(t)) === base.hash) baseText = t;
      }
      if (baseText !== null && ours !== null && now !== null) {
        const m = merge3(baseText, ours, now);
        if (m.ok) {
          final[path] = m.text;
          merged.push(path);
          continue;
        }
        const theirDiff = gitDiff(path, baseText, now).text;
        conflicts.push(
          `- ${path}: it changed on the branch after you read it, and both changes touch lines near ${m.lines.slice(0, 5).join(', ')}. ` +
            `What changed on the branch:\n${theirDiff.length > 1_500 ? `${theirDiff.slice(0, 1_500)}\n…` : theirDiff}`,
        );
        continue;
      }
      conflicts.push(
        `- ${path}: ${
          now === null ? 'it was deleted on the branch after you read it'
          : ours === null ? 'you delete it, but it changed on the branch after you read it'
          : base.hash === null ? 'someone else created it on the branch meanwhile'
          : "it changed on the branch after you read it, and the version you started from couldn't be read back"
        }.`,
      );
    }
    if (conflicts.length) {
      throw new Error(
        `Not committed (nothing was committed or lost): ${conflicts.length} file(s) changed on ${this.state.workBranch} after you read ` +
          `them, and your changes can't be combined with theirs automatically.\n${conflicts.join('\n')}\n` +
          'For each one: read_file to see the new version, discard_changes with its path, redo your change on top of it, then commit again.',
      );
    }
    return { final, theirs, merged, same };
  }

  private async commitAndPush(message: string, changes: FileChanges): Promise<string> {
    if (Object.keys(changes).length === 0) throw new Error('Nothing to commit — no staged changes.');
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

    const head = await this.source.branchHead(this.state.workBranch);
    if (!head) throw new Error(`Branch ${this.state.workBranch} not found.`);
    const { final, theirs, merged, same } = await this.reconcile(changes, head);
    const drop = (p: string) => {
      delete this.state.pending[p];
      delete this.state.fileBases?.[p];
    };
    const paths = Object.keys(final);
    if (!paths.length) {
      same.forEach(drop);
      return `Nothing to commit: ${this.state.workBranch} already has these changes (${same.join(', ')}).`;
    }

    const modes: Record<string, string> = {};
    for (const entry of await this.loadTree()) {
      if (entry.path in final && entry.mode !== '100644') modes[entry.path] = entry.mode;
    }

    // Only on top of the head that was checked: if the branch moves in between, the host refuses and nothing is lost.
    const commit = await this.source.commit(this.state.workBranch, message, final, modes, { expectedHead: head });
    [...paths, ...same].forEach(drop);
    this.head = undefined; // the branch moved: read again at the new head
    this.readCache.clear();
    this.snapshot = null; // the branch moved: download again next time
    this.state.reviewRejections = 0;
    this.state.testFailures = 0;
    this.state.stubRejections = 0;
    this.state.verified = undefined;
    this.tree = null;
    this.state.commits.push({ sha: commit.sha, url: commit.url, message, files: paths, parent: head });
    this.emit({ type: 'commit', ...commit, branch: this.state.workBranch, message, files: paths });
    let added = 0, removed = 0;
    for (const p of paths) {
      const c = lineCounts(theirs[p] ?? null, final[p]);
      added += c.added, removed += c.removed;
    }
    const left = Object.keys(this.state.pending);
    // What only the user can do for this to work (a key to set, a migration to run): told to the model now, and to the
    // user at the end if the final report leaves one out.
    const manual = this.state.ci ? [] : manualSteps(paths.map((p) => ({ path: p, before: theirs[p] ?? null, after: final[p] })));
    this.state.manual = mergeSteps(this.state.manual, manual);
    const forReport = this.state.ci ? '' : stepsNote(manual, { work: this.state.workBranch, base: this.state.baseBranch, hasPullRequest: !!this.state.pullRequest });
    return [
      `Pushed commit ${commit.sha.slice(0, 7)} to ${this.state.workBranch} (${paths.length} file(s), +${added} −${removed} lines): ${commit.url}`,
      ...(merged.length
        ? [`Merged with changes pushed to the branch after you read them (they didn't overlap with yours): ${merged.join(', ')}. ` +
          'Tests ran before the merge: run them again if the changes are related.']
        : []),
      ...(same.length ? [`Already on the branch (left out): ${same.join(', ')}.`] : []),
      ...(left.length ? [`Still staged, not in this commit: ${left.slice(0, 20).join(', ')}${left.length > 20 ? ' …' : ''}.`] : []),
    ].join('\n') + forReport;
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

/** SHA-256 of a text (hex, first 40 characters): how file versions are compared. */
async function textHash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 40);
}

/** One hash for all the staged changes (a kept job's result is staged only if they didn't change meanwhile). */
function pendingHash(pending: Record<string, string | null>): Promise<string> {
  return textHash(JSON.stringify(Object.entries(pending).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

/** Without keep_paths, a command that changed more files than this stages nothing. */
export const MAX_KEEP_UNNAMED = 30;

type KeepOptions = Pick<KeepJob, 'paths' | 'rewrite' | 'reason'>;

/** run_in_sandbox's keep_changes / keep_paths / rewrite, or null when the command's changes aren't kept. */
function keepOptions(args: Record<string, unknown>): KeepOptions | null {
  const paths = Array.isArray(args.keep_paths)
    ? args.keep_paths.map((p) => String(p).trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '')).filter(Boolean)
    : [];
  if (args.keep_changes !== true && !paths.length) return null;
  for (const p of paths) {
    if (p.length > 200 || p.startsWith('/') || p.split('/').some((part) => part === '..' || part === '.git')) {
      throw new Error(`keep_paths: "${p}" must be a path inside the repository.`);
    }
  }
  if (paths.length > 20) throw new Error('keep_paths: at most 20 entries.');
  const reason = typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim().slice(0, 300) : undefined;
  return { paths: paths.length ? paths : null, rewrite: args.rewrite === true, ...(reason ? { reason } : {}) };
}

/** A path pattern as a regex: `**` any folders, `*` anything but '/', `?` one character but '/' (as the sandbox). */
function globRegex(pattern: string): RegExp {
  let out = '';
  for (let i = 0; i < pattern.length;) {
    if (pattern.startsWith('**/', i)) out += '(?:.*/)?', i += 3;
    else if (pattern.startsWith('**', i)) out += '.*', i += 2;
    else if (pattern[i] === '*') out += '[^/]*', i++;
    else if (pattern[i] === '?') out += '[^/]', i++;
    else out += pattern[i].replace(/[.+^${}()|[\]\\]/g, '\\$&'), i++;
  }
  return new RegExp(`^${out}$`, 's');
}

/** Whether keep_paths names this path: the file itself, a folder holding it, or a matching glob. */
export function keptBy(path: string, patterns: string[]): boolean {
  return patterns.some((p) => {
    if (/[*?]/.test(p)) return globRegex(p).test(path);
    const dir = p.replace(/\/+$/, '');
    return !!dir && (path === dir || path.startsWith(`${dir}/`));
  });
}
