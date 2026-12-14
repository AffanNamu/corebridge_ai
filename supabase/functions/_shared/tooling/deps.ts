// Package installs in sandbox commands, checked before the command runs (docs/ARO_ENVIRONMENTS.md, 2.4 and 2.5).
//
// The command is read, not run: every install it contains (npm/yarn/pnpm/bun, pip/uv/poetry/pipx, cargo, go, dart and
// flutter pub) is compared with the project's own manifests, and each package the project doesn't already declare is
// looked up in its registry: does it exist, how old is it, how many people download it, is its name one or two
// letters away from a popular package, is it deprecated. The result is one of:
//   allow  - nothing new, or only well-known packages (or the user lets low-risk packages install without asking);
//   ask    - the user approves first, with the reasons shown (in GitHub mode, where nobody can approve, it's refused);
//   refuse - never run (a script piped from the web into a shell, system packages, a package that doesn't exist).
// Lookups are best effort with short timeouts: a registry that doesn't answer makes the package ask, never allow.

import { POPULAR } from './popular.ts';

export type Ecosystem = 'npm' | 'pypi' | 'crates' | 'pub' | 'go';

export interface PackageRef {
  ecosystem: Ecosystem;
  name: string;
  /** The version or range asked for, as written ("^1.2", "==2.0", "v1.4.0"). */
  spec?: string;
  /** registry: a name from the registry; url/git/path: not from the registry at all. */
  source: 'registry' | 'url' | 'git' | 'path';
  /** The command that fetches it (npm install, pip install, npx ...). */
  via: string;
  /** npx, uvx, pipx run, dlx: fetched and run at once. */
  runs?: boolean;
}

export interface InstallIntent {
  tool: string;
  ecosystem: Ecosystem;
  packages: PackageRef[];
  /** Installs what the project declares or locked (npm ci, pip install -r requirements.txt, go mod download ...). */
  locked: boolean;
  /** A registry or index other than the official one (--registry, --index-url, --hosted-url ...). */
  registry?: string;
  /** Extra indexes added next to the official one (pip --extra-index-url): the dependency-confusion pattern. */
  extraIndex: string[];
  /** Requirement files named with -r. */
  requirementFiles: string[];
  /** The folder the command runs in, relative to the repository (after cd). */
  cwd: string;
  /** Settings that weaken checksum checks (GONOSUMDB, GOFLAGS=-insecure, --trusted-host ...). */
  weakened: string[];
}

export interface ShellFinding {
  kind: 'pipe_to_shell' | 'system_packages';
  text: string;
}

export interface Flag {
  code: 'not_found' | 'lookalike' | 'new' | 'few_downloads' | 'deprecated' | 'install_script' | 'not_registry' |
    'unchecked';
  text: string;
}

export interface PackageFinding {
  ref: PackageRef;
  /** The project's manifests already name it. */
  declared: boolean;
  /** On the reviewed list of very widely used packages (popular.ts). */
  wellKnown: boolean;
  /** Comes from a registry the project configured (an .npmrc scope, a pip index): not looked up publicly. */
  projectRegistry?: boolean;
  flags: Flag[];
  downloads?: { count: number; period: string };
  created?: string;
  latest?: string;
}

export interface PackageReview {
  verdict: 'allow' | 'ask' | 'refuse';
  /** Why it asks, or why it's refused: shown on the approval card and to the model. */
  reasons: string[];
  findings: PackageFinding[];
  intents: InstallIntent[];
  /** Installs in the command at all (so the result can mention that install scripts were off). */
  installs: boolean;
}

export interface ProjectFiles {
  paths: string[];
  read(path: string): Promise<string | null>;
}

export interface ReviewOptions {
  fetch?: typeof fetch;
  now?: Date;
  /** The user lets packages with no warning signs install without asking (off by default). */
  auto?: boolean;
  /** The call asked to run install scripts (always asks). */
  allowScripts?: boolean;
  /** The sandbox has no GPU (PyTorch must come from its CPU index). */
  gpu?: { cuda?: string | null } | null;
  /** Milliseconds for each registry request. */
  timeoutMs?: number;
}

const NEW_DAYS = 30;
const FEW: Record<Ecosystem, { min: number; period: string } | null> = {
  npm: { min: 1_000, period: 'last week' },
  pypi: { min: 1_000, period: 'last week' },
  crates: { min: 3_000, period: 'last 90 days' },
  pub: { min: 300, period: 'last 30 days' },
  go: null,
};
/** Downloads above this make a similar name a real package of its own, not a look-alike. */
const ESTABLISHED: Record<Ecosystem, number> = { npm: 50_000, pypi: 50_000, crates: 100_000, pub: 10_000, go: Infinity };
const MAX_LOOKUPS = 10;
const REGISTRY_NAMES: Record<Ecosystem, string> = { npm: 'npm', pypi: 'PyPI', crates: 'crates.io', pub: 'pub.dev', go: 'the Go module proxy' };
const UA = 'aro-ai-package-check';

// ------------------------------------------------------------------ reading the command

/** A shell command split into simple commands (words), with the operator that follows each. */
export function splitShell(script: string): { words: string[]; op: string; raw: string }[] {
  const out: { words: string[]; op: string; raw: string }[] = [];
  let words: string[] = [];
  let word = '';
  let has = false;
  let start = 0;
  const end = (op: string, at: number) => {
    if (has) words.push(word);
    word = '';
    has = false;
    if (words.length) out.push({ words, op, raw: script.slice(start, at).trim() });
    words = [];
    start = at + op.length;
  };
  for (let i = 0; i < script.length; i++) {
    const c = script[i];
    if (c === "'") {
      const j = script.indexOf("'", i + 1);
      word += script.slice(i + 1, j < 0 ? undefined : j);
      has = true;
      i = j < 0 ? script.length : j;
    } else if (c === '"') {
      let j = i + 1;
      for (; j < script.length && script[j] !== '"'; j++) {
        if (script[j] === '\\' && j + 1 < script.length) j++;
        word += script[j];
      }
      has = true;
      i = j;
    } else if (c === '\\' && i + 1 < script.length) {
      if (script[i + 1] !== '\n') word += script[i + 1];
      has = has || script[i + 1] !== '\n';
      i++;
    } else if (c === '#' && !has && (i === 0 || /\s/.test(script[i - 1]))) {
      const j = script.indexOf('\n', i);
      i = (j < 0 ? script.length : j) - 1;
    } else if (/\s/.test(c) && c !== '\n') {
      if (has) words.push(word);
      word = '';
      has = false;
    } else if (c === '\n' || c === ';') {
      end(c, i);
    } else if (c === '&' || c === '|') {
      const two = script.slice(i, i + 2);
      if (two === '&&' || two === '||') {
        end(two, i);
        i++;
      } else if (c === '&' && script[i + 1] === '>') {
        word += c;
        has = true;
      } else if (c === '|' && script[i - 1] === '>') {
        word += c;
      } else {
        end(c, i);
      }
    } else {
      word += c;
      has = true;
    }
  }
  end('', script.length);
  return out;
}

const PIPE_TO_SHELL = [
  /\b(curl|wget|fetch|iwr|irm|Invoke-WebRequest)\b[^\n;&]*\|\s*(sudo\s+(-\S+\s+)*)?(env\s+\S+=\S+\s+)*(ba|z|da|k|fi)?sh\b/i,
  /\b(curl|wget)\b[^\n;&]*\|\s*(sudo\s+)?(python3?|node|perl|ruby|php|bun|deno)\b/i,
  /\b(ba|z|da)?sh\s+(-\w+\s+)*(-c\s+)?["']?\$\(\s*(curl|wget)\b/i,
  /<\(\s*(curl|wget)\b/i,
  /\b(source|\.)\s+<\(\s*(curl|wget)\b/i,
  /\b(curl|wget)\b[^\n;&|]*&&\s*(ba|z)?sh\s+\S*(install|setup|get)[\w.-]*\.sh\b/i,
];

/** Things in the command that are never run, whatever else it does. */
export function shellFindings(script: string): ShellFinding[] {
  const found: ShellFinding[] = [];
  const line = script.split('\n').find((l) => PIPE_TO_SHELL.some((re) => re.test(l)));
  if (line) found.push({ kind: 'pipe_to_shell', text: line.trim().slice(0, 160) });
  for (const seg of splitShell(script)) {
    const w = commandWords(seg.words);
    if (/^(apt|apt-get|aptitude|yum|dnf|apk|pacman|zypper|snap|brew|port|choco|winget)$/.test(w[0] ?? '') &&
      w.slice(1).some((x) => /^(install|add|reinstall|upgrade|dist-upgrade|full-upgrade|-S|-Sy|-Syu)$/.test(x)) &&
      !w.some((x) => /^(--simulate|-s|--dry-run|--just-print|--no-act|--recon)$/.test(x))) {
      found.push({ kind: 'system_packages', text: seg.raw.slice(0, 160) });
    }
    if (w[0] === 'dpkg' && w.some((x) => x === '-i' || x === '--install')) found.push({ kind: 'system_packages', text: seg.raw.slice(0, 160) });
  }
  return found;
}

/** The words of a simple command without what goes before the program (FOO=1, sudo, env, time, command, exec, nice). */
function commandWords(words: string[]): string[] {
  let i = 0;
  for (; i < words.length; i++) {
    const w = words[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w)) continue;
    if (/^(sudo|env|time|command|exec|nice|nohup|xargs|then|do|else|!|\{|\()$/.test(w)) continue;
    if (/^-/.test(w) && i > 0 && /^(sudo|env|nice|xargs)$/.test(words[i - 1])) continue;
    break;
  }
  return words.slice(i).map((w) => w.replace(/^\(+/, ''));
}

/** Variable assignments in front of a command (GOFLAGS=-insecure go get ...). */
function assignments(words: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const w of words) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(w);
    if (m) out[m[1]] = m[2];
    else if (!/^(sudo|env|time|command|exec)$/.test(w)) break;
  }
  return out;
}

/** Options that take a value, per tool family (so the value isn't read as a package name). */
const VALUE_OPTS: Record<string, Set<string>> = {
  npm: new Set(['--registry', '--prefix', '-w', '--workspace', '--tag', '--cache', '--userconfig', '--omit', '--include',
    '--save-prefix', '-C', '--dir', '--filter', '-F', '--cwd', '--modules-folder', '--network-concurrency', '--loglevel',
    '-p', '--package', '-c', '--call', '--scope', '--otp', '--before']),
  pip: new Set(['-r', '--requirement', '-c', '--constraint', '-i', '--index-url', '--extra-index-url', '-f',
    '--find-links', '--trusted-host', '-t', '--target', '--prefix', '--root', '--python-version', '--platform',
    '--only-binary', '--no-binary', '--progress-bar', '--src', '--upgrade-strategy', '--cache-dir', '--log', '--timeout',
    '--retries', '--proxy', '--cert', '--client-cert', '--python', '-p', '--index', '--default-index', '--group',
    '--extra', '--optional', '--dev-group', '--source', '--with', '-w', '--from', '--report', '--config-settings',
    '-C', '--torch-backend', '--index-strategy', '--keyring-provider', '--resolution', '--prerelease', '--exclude-newer',
    '-G', '-E', '--editable', '-e']),
  cargo: new Set(['--git', '--branch', '--tag', '--rev', '--path', '--registry', '--index', '--features', '-F',
    '--package', '-p', '--rename', '--target', '--manifest-path', '--version', '--vers', '--root', '-j', '--jobs',
    '--profile', '--bin', '--example', '--target-dir', '--config']),
  pub: new Set(['--git-url', '--git-ref', '--git-path', '--hosted-url', '--path', '--sdk', '--directory', '-C']),
  go: new Set(['-C', '-modfile', '-tags', '-o', '-ldflags', '-gcflags', '-asmflags', '-mod', '-p', '-pkgdir',
    '-toolexec', '-overlay', '-buildmode', '-compiler', '-installsuffix']),
};

function args(words: string[], family: string): { positional: string[]; opts: Record<string, string[]>; flags: Set<string> } {
  const positional: string[] = [];
  const opts: Record<string, string[]> = {};
  const flags = new Set<string>();
  const takes = VALUE_OPTS[family] ?? new Set<string>();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === '--') {
      positional.push(...words.slice(i + 1));
      break;
    }
    if (/^-/.test(w)) {
      const eq = w.indexOf('=');
      if (eq > 0 && w.startsWith('--')) {
        (opts[w.slice(0, eq)] ??= []).push(w.slice(eq + 1));
      } else if (takes.has(w) && i + 1 < words.length) {
        (opts[w] ??= []).push(words[++i]);
      } else if (/^-[a-zA-Z]$/.test(w.slice(0, 2)) && w.length > 2 && takes.has(w.slice(0, 2)) && !w.startsWith('--')) {
        (opts[w.slice(0, 2)] ??= []).push(w.slice(2));
      } else {
        flags.add(w);
      }
    } else if (/^[<>]|^\d?>/.test(w)) {
      i++; // a redirect and its target
    } else {
      positional.push(w);
    }
  }
  return { positional, opts, flags };
}

const NPM_INSTALL = new Set(['install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'isntall',
  'add', 'ci', 'clean-install', 'ic', 'install-clean', 'isntall-clean', 'install-test', 'it', 'install-ci-test', 'cit',
  'update', 'up', 'upgrade', 'udpate']);

/** npm-style package spec → name and range. */
export function npmSpec(raw: string, via: string, runs = false): PackageRef {
  const ref = (name: string, source: PackageRef['source'], spec?: string): PackageRef =>
    ({ ecosystem: 'npm', name, source, via, ...(spec ? { spec } : {}), ...(runs ? { runs } : {}) });
  if (/^https?:\/\//.test(raw)) return ref(raw, 'url');
  if (/^(file:|\.{1,2}\/|\/|~\/)/.test(raw) || /\.(tgz|tar\.gz)$/.test(raw)) return ref(raw, 'path');
  if (/^(git\+|git:|github:|gitlab:|bitbucket:|gist:)/.test(raw) || /^[\w.-]+\/[\w.-]+(#.*)?$/.test(raw) && !raw.startsWith('@')) {
    return ref(raw, 'git');
  }
  const alias = /^[^@]+@npm:(.+)$/.exec(raw) ?? /^(@[^/]+\/[^@]+)@npm:(.+)$/.exec(raw);
  if (alias) return npmSpec(alias[alias.length - 1], via, runs);
  const m = /^(@[^/@\s]+\/[^@\s]+|[^@\s]+)(?:@(.*))?$/.exec(raw);
  return ref((m?.[1] ?? raw).toLowerCase(), 'registry', m?.[2] || undefined);
}

/** A requirement as pip reads it → name and specifier. */
export function pipSpec(raw: string, via: string, runs = false): PackageRef {
  const ref = (name: string, source: PackageRef['source'], spec?: string): PackageRef =>
    ({ ecosystem: 'pypi', name, source, via, ...(spec ? { spec } : {}), ...(runs ? { runs } : {}) });
  const at = /^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*@\s*(\S+)$/.exec(raw);
  if (at) return ref(normalizePypi(at[1]), /^git\+/.test(at[3]) ? 'git' : /^file:/.test(at[3]) ? 'path' : 'url', at[3]);
  if (/^git\+/.test(raw)) return ref(raw, 'git');
  if (/^https?:\/\//.test(raw)) return ref(raw, 'url');
  if (/^(file:|\.{1,2}(\/|$)|\/|~\/)/.test(raw) || /\.(whl|tar\.gz|zip)$/.test(raw)) return ref(raw, 'path');
  const m = /^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?\s*(.*)$/.exec(raw);
  if (!m) return ref(raw, 'registry');
  return ref(normalizePypi(m[1]), 'registry', m[3].replace(/;.*$/, '').trim() || undefined);
}

/** PEP 503 name normalization. */
export function normalizePypi(name: string): string {
  return name.toLowerCase().replace(/[-_.]+/g, '-');
}

function joinPath(base: string, rel: string): string {
  if (rel.startsWith('/') || rel.startsWith('~')) return '';
  const parts = base ? base.split('/') : [];
  for (const p of rel.split('/')) {
    if (!p || p === '.') continue;
    if (p === '..') parts.pop();
    else parts.push(p);
  }
  return parts.join('/');
}

/** Every package install in the command. */
export function installIntents(script: string): InstallIntent[] {
  const out: InstallIntent[] = [];
  let cwd = '';
  for (const seg of splitShell(script)) {
    const env = assignments(seg.words);
    const w = commandWords(seg.words);
    if (!w.length) continue;
    if (w[0] === 'cd' || w[0] === 'pushd') {
      cwd = w[1] && w[1] !== '-' ? joinPath(cwd, w[1]) : '';
      continue;
    }
    const intent = readIntent(w, env, cwd);
    if (intent) out.push(intent);
  }
  return out;
}

function base(tool: string, ecosystem: Ecosystem, cwd: string): InstallIntent {
  return { tool, ecosystem, packages: [], locked: false, extraIndex: [], requirementFiles: [], cwd, weakened: [] };
}

function readIntent(w: string[], env: Record<string, string>, cwd: string): InstallIntent | null {
  let [prog, ...rest] = w;
  prog = prog.replace(/^.*\//, '');
  // python -m pip / python3 -m pip / py -m pip
  if (/^(python[\d.]*|py)$/.test(prog)) {
    const m = rest.indexOf('-m');
    if (m < 0 || !/^(pip[\d.]*|uv)$/.test(rest[m + 1] ?? '')) return null;
    prog = rest[m + 1];
    rest = rest.slice(m + 2);
  }
  switch (true) {
    case prog === 'npm' || prog === 'pnpm' || prog === 'yarn' || prog === 'bun':
      return nodeIntent(prog, rest, cwd);
    case prog === 'npx' || prog === 'pnpx' || prog === 'bunx':
      return runIntent(prog, rest, cwd);
    case /^pip[\d.]*$/.test(prog):
      return pipIntent(prog, rest, cwd);
    case prog === 'uv':
      if (rest[0] === 'pip') return pipIntent('uv pip', rest.slice(1), cwd);
      if (rest[0] === 'add') return pipIntent('uv add', ['install', ...rest.slice(1)], cwd);
      if (rest[0] === 'sync' || rest[0] === 'lock') return { ...base('uv', 'pypi', cwd), locked: true, ...indexOpts(args(rest.slice(1), 'pip').opts) };
      if (rest[0] === 'tool' && /^(install|run)$/.test(rest[1] ?? '')) return pipxIntent(`uv tool ${rest[1]}`, rest.slice(2), cwd);
      if (rest[0] === 'run' && args(rest.slice(1), 'pip').opts['--with']) {
        const it = base('uv run --with', 'pypi', cwd);
        for (const p of args(rest.slice(1), 'pip').opts['--with']) for (const s of p.split(',')) it.packages.push(pipSpec(s.trim(), 'uv run --with'));
        return it;
      }
      return null;
    case prog === 'uvx':
      return pipxIntent('uvx', rest, cwd);
    case prog === 'pipx':
      return /^(install|run|inject)$/.test(rest[0] ?? '') ? pipxIntent(`pipx ${rest[0]}`, rest.slice(1), cwd) : null;
    case prog === 'poetry':
      if (rest[0] === 'add') return pipIntent('poetry add', ['install', ...rest.slice(1)], cwd);
      if (rest[0] === 'install' || rest[0] === 'sync') return { ...base('poetry', 'pypi', cwd), locked: true };
      return null;
    case prog === 'pipenv':
      if (rest[0] === 'install' && rest.slice(1).some((x) => !x.startsWith('-'))) return pipIntent('pipenv install', rest, cwd);
      if (rest[0] === 'install' || rest[0] === 'sync') return { ...base('pipenv', 'pypi', cwd), locked: true };
      return null;
    case prog === 'cargo':
      return cargoIntent(rest, cwd);
    case prog === 'go':
      return goIntent(rest, env, cwd);
    case prog === 'dart' || prog === 'flutter':
      return rest[0] === 'pub' ? pubIntent(`${prog} pub`, rest.slice(1), cwd) : null;
    default:
      return null;
  }
}

function nodeIntent(prog: string, rest: string[], cwd: string): InstallIntent | null {
  const a = args(rest, 'npm');
  const [sub, ...pkgs] = a.positional;
  const it = base(prog, 'npm', cwd);
  const reg = a.opts['--registry']?.[0];
  if (reg) it.registry = reg;
  for (const k of ['--prefix', '-C', '--dir', '--cwd']) if (a.opts[k]?.[0]) it.cwd = joinPath(cwd, a.opts[k][0]);
  if (prog === 'yarn' && sub === undefined) return { ...it, locked: true };
  if ((prog === 'yarn' || prog === 'pnpm') && sub === 'dlx' || prog === 'npm' && sub === 'exec' || prog === 'bun' && sub === 'x') {
    return runIntent(`${prog} ${sub}`, rest.slice(rest.indexOf(sub) + 1), cwd);
  }
  if (prog === 'yarn' && sub === 'global' && pkgs[0] === 'add') pkgs.shift();
  const installs = prog === 'npm' ? NPM_INSTALL.has(sub ?? '')
    : prog === 'yarn' ? /^(add|install|upgrade|up)$/.test(sub ?? '')
    : /^(add|install|i|update|up|upgrade)$/.test(sub ?? '');
  if (!installs) return null;
  if (!pkgs.length || /^(ci|clean-install|ic|install-clean|install-test|it|install-ci-test|cit)$/.test(sub)) return { ...it, locked: true };
  it.packages = pkgs.map((p) => npmSpec(p, `${prog} ${sub}`));
  return it;
}

function runIntent(via: string, rest: string[], cwd: string): InstallIntent | null {
  const a = args(rest, 'npm');
  const it = base(via.split(' ')[0], 'npm', cwd);
  const named = [...(a.opts['-p'] ?? []), ...(a.opts['--package'] ?? [])];
  if (a.opts['--registry']?.[0]) it.registry = a.opts['--registry'][0];
  const first = a.positional[0];
  const specs = named.length ? named : first ? [first] : [];
  if (!specs.length) return null;
  it.packages = specs.map((s) => npmSpec(s, via, true));
  return it;
}

function indexOpts(opts: Record<string, string[]>): Partial<InstallIntent> {
  const out: Partial<InstallIntent> = {};
  const index = opts['-i']?.[0] ?? opts['--index-url']?.[0] ?? opts['--default-index']?.[0];
  if (index) out.registry = index;
  const extra = [...(opts['--extra-index-url'] ?? []), ...(opts['--index'] ?? [])];
  if (extra.length) out.extraIndex = extra;
  const weakened = [...(opts['--trusted-host'] ?? []).map((h) => `--trusted-host ${h}`),
    ...(opts['-f'] ?? opts['--find-links'] ?? []).map((u) => `--find-links ${u}`)];
  if (weakened.length) out.weakened = weakened;
  return out;
}

function pipIntent(via: string, rest: string[], cwd: string): InstallIntent | null {
  const a = args(rest, 'pip');
  const [sub, ...pkgs] = a.positional;
  if (sub !== 'install') return null;
  const it: InstallIntent = { ...base(via.split(' ')[0] === 'uv' ? 'uv' : via.split(' ')[0], 'pypi', cwd), ...indexOpts(a.opts) };
  it.extraIndex ??= [];
  it.weakened ??= [];
  it.requirementFiles = [...(a.opts['-r'] ?? []), ...(a.opts['--requirement'] ?? [])].map((f) => joinPath(cwd, f));
  const editable = [...(a.opts['-e'] ?? []), ...(a.opts['--editable'] ?? [])];
  it.packages = [...pkgs, ...editable].map((p) => pipSpec(p, via));
  if (a.flags.has('--dry-run') || a.opts['--report']) return null;
  if (!it.packages.some((p) => p.source === 'registry') && !it.packages.some((p) => p.source !== 'path')) {
    it.locked = true;
    it.packages = it.packages.filter((p) => p.source !== 'path');
  }
  if (it.requirementFiles.length && !pkgs.length) it.locked = true;
  return it;
}

function pipxIntent(via: string, rest: string[], cwd: string): InstallIntent | null {
  const a = args(rest, 'pip');
  const it: InstallIntent = { ...base(via.split(' ')[0], 'pypi', cwd), ...indexOpts(a.opts) };
  it.extraIndex ??= [];
  it.weakened ??= [];
  const from = a.opts['--from']?.[0] ?? a.opts['--spec']?.[0];
  const name = from ?? a.positional[0];
  if (!name) return null;
  it.packages = [pipSpec(name, via, true), ...(a.opts['--with'] ?? []).map((s) => pipSpec(s, via))];
  return it;
}

function cargoIntent(rest: string[], cwd: string): InstallIntent | null {
  const a = args(rest, 'cargo');
  const [sub, ...pkgs] = a.positional;
  const it = base('cargo', 'crates', cwd);
  if (a.opts['--registry']?.[0] || a.opts['--index']?.[0]) it.registry = a.opts['--registry']?.[0] ?? a.opts['--index'][0];
  if (sub === 'fetch' || (sub === 'build' || sub === 'test') && (a.flags.has('--locked') || a.flags.has('--frozen'))) {
    return { ...it, locked: true };
  }
  if (sub !== 'add' && sub !== 'install') return null;
  const git = a.opts['--git']?.[0];
  const path = a.opts['--path']?.[0];
  if (git) it.packages = [{ ecosystem: 'crates', name: git, source: 'git', via: `cargo ${sub}` }];
  else if (path) return sub === 'install' ? { ...it, locked: true } : null;
  else {
    it.packages = pkgs.map((p) => {
      const m = /^([A-Za-z0-9_-]+)(?:@(.+))?$/.exec(p);
      return { ecosystem: 'crates' as const, name: (m?.[1] ?? p).toLowerCase(), spec: m?.[2] ?? a.opts['--version']?.[0], source: 'registry' as const, via: `cargo ${sub}`, ...(sub === 'install' ? { runs: true } : {}) };
    });
  }
  if (!it.packages.length) return sub === 'install' ? { ...it, locked: true } : null;
  return it;
}

function goIntent(rest: string[], env: Record<string, string>, cwd: string): InstallIntent | null {
  const a = args(rest, 'go');
  const [sub, ...pkgs] = a.positional;
  const it = base('go', 'go', cwd);
  for (const [k, v] of Object.entries(env)) {
    if (k === 'GONOSUMDB' || k === 'GONOSUMCHECK' || k === 'GOINSECURE' || k === 'GOPRIVATE' && v ||
      k === 'GOSUMDB' && v === 'off' || k === 'GOFLAGS' && /-insecure/.test(v)) it.weakened.push(`${k}=${v}`);
    if (k === 'GOPROXY' && !/^(https:\/\/proxy\.golang\.org(,direct)?|off)$/.test(v)) it.registry = v;
  }
  if (a.flags.has('-insecure')) it.weakened.push('-insecure');
  if (sub === 'mod' && /^(download|tidy|vendor|verify)$/.test(pkgs[0] ?? '')) return { ...it, locked: true };
  if (sub !== 'get' && sub !== 'install') return null;
  const mods = pkgs.filter((p) => !/^\.{1,2}(\/|$)/.test(p) && p !== 'all');
  if (!mods.length) return { ...it, locked: true };
  it.packages = mods.map((p) => {
    const [path, ver] = p.split('@');
    return { ecosystem: 'go' as const, name: path.replace(/\/\.\.\.$/, ''), spec: ver, source: 'registry' as const, via: `go ${sub}`, ...(sub === 'install' ? { runs: true } : {}) };
  });
  return it;
}

function pubIntent(via: string, rest: string[], cwd: string): InstallIntent | null {
  const a = args(rest, 'pub');
  const [sub, ...pkgs] = a.positional;
  const it = base(via.split(' ')[0], 'pub', cwd);
  if (a.opts['--directory']?.[0] || a.opts['-C']?.[0]) it.cwd = joinPath(cwd, a.opts['--directory']?.[0] ?? a.opts['-C'][0]);
  if (/^(get|upgrade|downgrade)$/.test(sub ?? '') && !pkgs.length) return { ...it, locked: true };
  if (sub !== 'add' && !(sub === 'global' && pkgs[0] === 'activate')) return null;
  const names = sub === 'global' ? pkgs.slice(1, 2) : pkgs;
  if (a.opts['--hosted-url']?.[0]) it.registry = a.opts['--hosted-url'][0];
  const git = a.opts['--git-url']?.[0];
  if (git) {
    it.packages = names.map((n) => ({ ecosystem: 'pub' as const, name: n.replace(/^(dev|override):/, '').split(':')[0], spec: git, source: 'git' as const, via: `${via} ${sub}` }));
    return it;
  }
  if (a.opts['--path']?.[0]) return null;
  it.packages = names.map((n) => {
    const m = /^(?:dev:|override:)?([a-z0-9_]+)(?::(.+))?$/.exec(n);
    const spec = m?.[2];
    if (spec && /^\s*\{/.test(spec)) return { ecosystem: 'pub' as const, name: m![1], spec, source: /git/.test(spec) ? 'git' as const : 'path' as const, via: `${via} ${sub}` };
    return { ecosystem: 'pub' as const, name: m?.[1] ?? n, spec, source: 'registry' as const, via: `${via} ${sub}`, ...(sub === 'global' ? { runs: true } : {}) };
  });
  return it;
}

// ------------------------------------------------------------------ the project's own declarations

/** Names each ecosystem's manifests already declare, read from the project's files. */
export async function declaredNames(project: ProjectFiles): Promise<{ names: Record<Ecosystem, Set<string>>; npmScopes: Map<string, string>; npmRegistry?: string; pipIndex?: string }> {
  const names: Record<Ecosystem, Set<string>> = { npm: new Set(), pypi: new Set(), crates: new Set(), pub: new Set(), go: new Set() };
  const npmScopes = new Map<string, string>();
  let npmRegistry: string | undefined;
  let pipIndex: string | undefined;
  const skip = /(^|\/)(node_modules|vendor|\.git|build|dist|\.dart_tool|target|\.venv|venv)\//;
  const want = (p: string) => {
    const file = p.split('/').pop()!;
    return p.split('/').length <= 4 && !skip.test(p) &&
      (/^(package\.json|\.npmrc|Cargo\.toml|pubspec\.yaml|go\.mod|pyproject\.toml|setup\.cfg|setup\.py|Pipfile|pip\.conf|uv\.toml)$/.test(file) ||
        /^requirements[\w.-]*\.(txt|in)$/.test(file) || /(^|\/)requirements\/[\w.-]+\.(txt|in)$/.test(p));
  };
  const files = project.paths.filter(want).sort((a, b) => a.split('/').length - b.split('/').length).slice(0, 30);
  for (const path of files) {
    const text = (await project.read(path).catch(() => null)) ?? '';
    if (!text) continue;
    const file = path.split('/').pop()!;
    if (file === 'package.json') {
      try {
        const pkg = JSON.parse(text);
        for (const k of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
          for (const n of Object.keys(pkg?.[k] ?? {})) names.npm.add(n.toLowerCase());
        }
        if (typeof pkg?.name === 'string') names.npm.add(pkg.name.toLowerCase());
      } catch { /* not JSON: nothing declared */ }
    } else if (file === '.npmrc') {
      for (const line of text.split('\n')) {
        const scope = /^\s*(@[\w.-]+):registry\s*=\s*(\S+)/.exec(line);
        if (scope) npmScopes.set(scope[1].toLowerCase(), scope[2]);
        const reg = /^\s*registry\s*=\s*(\S+)/.exec(line);
        if (reg && !/registry\.npmjs\.org/.test(reg[1])) npmRegistry = reg[1];
      }
    } else if (file === 'Cargo.toml') {
      for (const m of text.matchAll(/^\s*([A-Za-z0-9_-]+)\s*(?:=|\.workspace\s*=|\.version\s*=)/gm)) names.crates.add(m[1].toLowerCase());
      for (const m of text.matchAll(/^\s*\[(?:dev-|build-)?dependencies\.([A-Za-z0-9_-]+)\]/gm)) names.crates.add(m[1].toLowerCase());
    } else if (file === 'pubspec.yaml') {
      for (const m of text.matchAll(/^ {2}([a-z0-9_]+):/gm)) names.pub.add(m[1]);
    } else if (file === 'go.mod') {
      for (const m of text.matchAll(/^\s*(?:require\s+)?([a-z0-9.-]+\.[a-z]+\/[^\s]+)\s+v[0-9]/gmi)) names.go.add(m[1]);
      for (const m of text.matchAll(/^module\s+(\S+)/gm)) names.go.add(m[1]);
    } else if (file === 'pip.conf' || file === 'uv.toml') {
      const idx = /^\s*(?:index-url|index_url|url)\s*=\s*["']?([^\s"']+)/m.exec(text);
      if (idx && !/pypi\.org/.test(idx[1])) pipIndex = idx[1];
    } else {
      // Python: requirement lines, quoted requirements (pyproject, setup.py) and Poetry/Pipenv table keys.
      for (const m of text.matchAll(/^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(?:[<>=!~;@]|$)/gm)) names.pypi.add(normalizePypi(m[1]));
      for (const m of text.matchAll(/["']([A-Za-z0-9][A-Za-z0-9._-]*)\s*(?:\[[^\]]*\])?\s*(?:[<>=!~;@ ][^"']*)?["']/g)) names.pypi.add(normalizePypi(m[1]));
      for (const m of text.matchAll(/^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*=\s*["'{*]/gm)) names.pypi.add(normalizePypi(m[1]));
      if (file === 'pyproject.toml') {
        const idx = /\[\[tool\.(?:uv\.index|poetry\.source)\]\][^[]*?url\s*=\s*["']([^"']+)/s.exec(text);
        if (idx && !/pypi\.org/.test(idx[1])) pipIndex = idx[1];
      }
      for (const m of text.matchAll(/^\s*(?:-i|--index-url)\s+(\S+)/gm)) if (!/pypi\.org/.test(m[1])) pipIndex = m[1];
    }
  }
  return { names, npmScopes, npmRegistry, pipIndex };
}

// ------------------------------------------------------------------ names

/** Damerau-Levenshtein (optimal string alignment) distance, stopping early above `max`. */
export function editDistance(a: string, b: string, max = 3): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let best = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      best = Math.min(best, d[i][j]);
    }
    if (best > max) return max + 1;
  }
  return d[a.length][b.length];
}

const popularSets = Object.fromEntries(Object.entries(POPULAR).map(([k, v]) => [k, new Set(v.map((n) => key(k as Ecosystem, n)))])) as Record<Ecosystem, Set<string>>;

function key(eco: Ecosystem, name: string): string {
  return eco === 'pypi' ? normalizePypi(name) : eco === 'go' ? name : name.toLowerCase();
}

export function isWellKnown(eco: Ecosystem, name: string): boolean {
  return popularSets[eco].has(key(eco, name));
}

/** The popular package this name imitates, if any (one or two letters off, separators swapped, scope dropped). */
export function lookalikeOf(eco: Ecosystem, name: string): string | null {
  const n = key(eco, name);
  if (popularSets[eco].has(n)) return null;
  const bare = (s: string) => s.replace(/[-_.]/g, '');
  const tail = (s: string) => eco === 'go' ? s.split('/').slice(-2).join('/') : s;
  for (const p of POPULAR[eco]) {
    const pk = key(eco, p);
    if (bare(pk) === bare(n)) return p;
    if (eco === 'npm' && pk.startsWith('@') && !n.startsWith('@') && (pk.slice(1).replace('/', '-') === n || pk.split('/')[1] === n && pk.split('/')[1].length > 5)) return p;
    const [x, y] = [tail(n), tail(pk)];
    const limit = y.length <= 4 ? 0 : y.length <= 6 ? 1 : 2;
    if (limit && editDistance(x, y, limit) <= limit) return p;
  }
  return null;
}

// ------------------------------------------------------------------ registries

interface Lookup {
  found: boolean | null;
  downloads?: number;
  created?: string;
  latest?: string;
  deprecated?: string;
  installScript?: boolean;
}

async function getJson(f: typeof fetch, url: string, timeoutMs: number): Promise<{ status: number; body: unknown }> {
  const res = await f(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    return { status: res.status, body: null };
  }
  return { status: res.status, body: await res.json() };
}

function earliest(dates: (string | undefined)[]): string | undefined {
  const ok = dates.filter((d): d is string => !!d && !Number.isNaN(Date.parse(d)));
  return ok.length ? ok.reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b)) : undefined;
}

// deno-lint-ignore no-explicit-any
type J = any;

export async function lookup(ref: PackageRef, f: typeof fetch, timeoutMs: number): Promise<Lookup> {
  switch (ref.ecosystem) {
    case 'npm': {
      const dl = await getJson(f, `https://api.npmjs.org/downloads/point/last-week/${ref.name}`, timeoutMs);
      const downloads = dl.status === 200 ? Number((dl.body as J)?.downloads ?? 0) : undefined;
      if (downloads !== undefined && downloads >= ESTABLISHED.npm) return { found: true, downloads };
      const doc = await getJson(f, `https://registry.npmjs.org/${ref.name.replace('/', '%2f')}`, timeoutMs);
      if (doc.status === 404) return { found: false };
      if (doc.status !== 200) return { found: null, downloads };
      const b = doc.body as J;
      const latest = b?.['dist-tags']?.latest;
      const v = latest ? b?.versions?.[latest] : undefined;
      const scripts = v?.scripts ?? {};
      return {
        found: true, downloads, latest, created: b?.time?.created,
        deprecated: typeof v?.deprecated === 'string' ? v.deprecated : undefined,
        installScript: !!(scripts.preinstall || scripts.install || scripts.postinstall),
      };
    }
    case 'pypi': {
      const st = await getJson(f, `https://pypistats.org/api/packages/${ref.name}/recent`, timeoutMs).catch(() => ({ status: 0, body: null }));
      const downloads = st.status === 200 ? Number((st.body as J)?.data?.last_week ?? 0) : undefined;
      if (downloads !== undefined && downloads >= ESTABLISHED.pypi) return { found: true, downloads };
      const doc = await getJson(f, `https://pypi.org/pypi/${ref.name}/json`, timeoutMs);
      if (doc.status === 404) return { found: false };
      if (doc.status !== 200) return { found: null, downloads };
      const b = doc.body as J;
      const files = Object.values(b?.releases ?? {}).flat() as J[];
      const created = earliest(files.map((x) => x?.upload_time_iso_8601));
      const yanked = (b?.urls ?? []).length && (b.urls as J[]).every((x) => x?.yanked) ? (b.urls[0].yanked_reason || 'yanked') : undefined;
      return { found: true, downloads, latest: b?.info?.version, created, deprecated: yanked };
    }
    case 'crates': {
      const doc = await getJson(f, `https://crates.io/api/v1/crates/${ref.name}`, timeoutMs);
      if (doc.status === 404) return { found: false };
      if (doc.status !== 200) return { found: null };
      const c = (doc.body as J)?.crate ?? {};
      return { found: true, downloads: Number(c.recent_downloads ?? c.downloads ?? 0), created: c.created_at, latest: c.max_stable_version ?? c.max_version };
    }
    case 'pub': {
      const doc = await getJson(f, `https://pub.dev/api/packages/${ref.name}`, timeoutMs);
      if (doc.status === 404) return { found: false };
      if (doc.status !== 200) return { found: null };
      const b = doc.body as J;
      const score = await getJson(f, `https://pub.dev/api/packages/${ref.name}/score`, timeoutMs).catch(() => ({ status: 0, body: null }));
      const downloads = score.status === 200 ? Number((score.body as J)?.downloadCount30Days ?? 0) : undefined;
      return {
        found: true, downloads, latest: b?.latest?.version,
        created: earliest(((b?.versions ?? []) as J[]).map((v) => v?.published)),
        deprecated: b?.isDiscontinued ? 'discontinued' : undefined,
      };
    }
    case 'go': {
      const esc = ref.name.replace(/[A-Z]/g, (c) => `!${c.toLowerCase()}`);
      // The version list is plain text, one version per line.
      const res = await f(`https://proxy.golang.org/${esc}/@v/list`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 404 || res.status === 410) {
        await res.body?.cancel().catch(() => {});
        return { found: false };
      }
      if (!res.ok) return { found: null };
      const versions = (await res.text()).split('\n').map((s) => s.trim()).filter(Boolean);
      const latest = await getJson(f, `https://proxy.golang.org/${esc}/@latest`, timeoutMs).catch(() => ({ status: 0, body: null }));
      let created: string | undefined;
      if (versions.length) {
        const first = [...versions].sort(compareSemver)[0];
        const info = await getJson(f, `https://proxy.golang.org/${esc}/@v/${first}.info`, timeoutMs).catch(() => ({ status: 0, body: null }));
        created = (info.body as J)?.Time;
      } else {
        created = (latest.body as J)?.Time;
      }
      return { found: true, created, latest: (latest.body as J)?.Version };
    }
  }
}

function compareSemver(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split(/[.-]/).map((x) => Number.parseInt(x, 10));
  const pb = b.replace(/^v/, '').split(/[.-]/).map((x) => Number.parseInt(x, 10));
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

// ------------------------------------------------------------------ PyTorch

const TORCH = new Set(['torch', 'torchvision', 'torchaudio']);
/** PyTorch's own wheel indexes by CUDA version (download.pytorch.org/whl/<tag>), newest first. */
const TORCH_CUDA = [['13.0', 'cu130'], ['12.8', 'cu128'], ['12.6', 'cu126'], ['12.4', 'cu124'], ['12.1', 'cu121'], ['11.8', 'cu118']];

/** The PyTorch index for this machine: the CPU build without a GPU, else the newest CUDA build the driver supports. */
export function torchIndexUrl(gpu?: { cuda?: string | null } | null): string {
  const cuda = gpu?.cuda ? Number.parseFloat(gpu.cuda) : NaN;
  const tag = Number.isFinite(cuda) ? TORCH_CUDA.find(([v]) => Number.parseFloat(v) <= cuda)?.[1] : undefined;
  return `https://download.pytorch.org/whl/${tag ?? 'cpu'}`;
}

function isTorchIndex(url: string | undefined): boolean {
  return !!url && /^https:\/\/download\.pytorch\.org\/whl\//.test(url);
}

// ------------------------------------------------------------------ the review

const OFFICIAL: Record<Ecosystem, RegExp> = {
  npm: /^https:\/\/registry\.(npmjs\.org|yarnpkg\.com)\/?$/,
  pypi: /^https:\/\/pypi\.org\/simple\/?$/,
  crates: /^(crates-io|https:\/\/github\.com\/rust-lang\/crates\.io-index)$/,
  pub: /^https:\/\/pub\.dev\/?$/,
  go: /^https:\/\/proxy\.golang\.org/,
};

function days(from: string | undefined, now: Date): number | null {
  const t = from ? Date.parse(from) : NaN;
  return Number.isFinite(t) ? (now.getTime() - t) / 86_400_000 : null;
}

function label(ref: PackageRef): string {
  return `${ref.name}${ref.spec && ref.source === 'registry' ? ` ${ref.spec}` : ''} (${REGISTRY_NAMES[ref.ecosystem]})`;
}

/** Checks every install in a sandbox command (see the top of this file). */
export async function reviewInstalls(script: string, project: ProjectFiles, opts: ReviewOptions = {}): Promise<PackageReview> {
  const f = opts.fetch ?? fetch;
  const now = opts.now ?? new Date();
  const timeoutMs = opts.timeoutMs ?? 5_000;
  const intents = installIntents(script);
  const reasons: string[] = [];
  const refusals: string[] = [];
  for (const s of shellFindings(script)) {
    refusals.push(s.kind === 'pipe_to_shell'
      ? `It runs a script downloaded from the web (${s.text}). ARO never pipes downloads into a shell: install the tool with provision_tool, or from the project's package manager.`
      : `It installs system packages (${s.text}). Commands run as an unprivileged user without system installs: tools come from provision_tool (the vetted catalogue); tell the user if something else is needed.`);
  }
  const installs = intents.length > 0;
  if (!installs && !refusals.length) return { verdict: 'allow', reasons: [], findings: [], intents, installs };

  const declared = installs ? await declaredNames(project) : null;
  const findings: PackageFinding[] = [];
  const toLookUp: PackageFinding[] = [];
  let torchFromIndex = false;
  for (const it of intents) {
    const official = OFFICIAL[it.ecosystem];
    const torchOnly = it.packages.length > 0 && it.packages.every((p) => TORCH.has(p.name));
    if (it.registry && !official.test(it.registry) && !(isTorchIndex(it.registry) && (torchOnly || !it.packages.length))) {
      reasons.push(`It installs from ${it.registry} instead of ${REGISTRY_NAMES[it.ecosystem]} (${it.tool}).`);
    }
    for (const x of it.extraIndex) {
      reasons.push(`It adds ${x} next to PyPI: a package with the same name on either index could be installed (dependency confusion). Use --index-url for one index instead.`);
    }
    for (const w of it.weakened) reasons.push(`It weakens download checks (${w}).`);
    if (it.ecosystem === 'pypi' && !opts.gpu && it.tool !== 'uv') {
      const torchHere = it.packages.filter((p) => TORCH.has(p.name));
      if (isTorchIndex(it.registry)) torchFromIndex = true;
      else if (torchHere.length && !torchFromIndex) {
        refusals.push(`It installs ${torchHere.map((p) => p.name).join(', ')} from PyPI, which is the large CUDA build; the sandbox has no GPU. ` +
          `Use: pip install ${torchHere.map((p) => p.name).join(' ')} --index-url ${torchIndexUrl(opts.gpu)}`);
      } else if (!torchFromIndex && it.requirementFiles.length) {
        for (const file of it.requirementFiles) {
          const text = (await project.read(file).catch(() => null)) ?? '';
          if (/^\s*torch\b/m.test(text) && !/^\s*(--index-url|-i|--extra-index-url)\s/m.test(text)) {
            refusals.push(`${file} lists torch, and from PyPI that is the large CUDA build; the sandbox has no GPU. ` +
              `Install it first from PyTorch's CPU index in the same command: pip install torch --index-url ${torchIndexUrl(opts.gpu)} && pip install -r ${file}`);
            break;
          }
        }
      }
    }
    for (const ref of it.packages) {
      const finding: PackageFinding = { ref, declared: false, wellKnown: false, flags: [] };
      findings.push(finding);
      if (ref.source !== 'registry') {
        finding.flags.push({ code: 'not_registry', text: `${ref.name} comes from ${ref.source === 'path' ? 'a file' : `a ${ref.source === 'git' ? 'git repository' : 'web address'}`}, not ${REGISTRY_NAMES[ref.ecosystem]}, so it can't be checked.` });
        continue;
      }
      const names = declared!.names[ref.ecosystem];
      finding.declared = names.has(ref.ecosystem === 'pypi' ? normalizePypi(ref.name) : ref.name) ||
        ref.ecosystem === 'go' && [...names].some((n) => ref.name === n || ref.name.startsWith(`${n}/`));
      finding.wellKnown = isWellKnown(ref.ecosystem, ref.name);
      const scope = ref.ecosystem === 'npm' && ref.name.startsWith('@') ? ref.name.split('/')[0] : '';
      if (ref.ecosystem === 'npm' && (scope && declared!.npmScopes.has(scope) || declared!.npmRegistry && !it.registry) ||
        ref.ecosystem === 'pypi' && declared!.pipIndex && !it.registry || it.registry && !official.test(it.registry)) {
        finding.projectRegistry = true;
      }
      if (finding.declared || finding.wellKnown) continue;
      if (it.extraIndex.length) {
        finding.flags.push({ code: 'unchecked', text: `${ref.name} can come from ${it.extraIndex[0]} or from PyPI, so ARO can't tell which one it gets.` });
        continue;
      }
      if (finding.projectRegistry) {
        finding.flags.push({ code: 'unchecked', text: `${ref.name} comes from the project's own registry, which ARO can't check.` });
        continue;
      }
      toLookUp.push(finding);
    }
  }
  if (toLookUp.length > MAX_LOOKUPS) {
    reasons.push(`It adds ${toLookUp.length} new packages at once; ARO checks at most ${MAX_LOOKUPS} per command.`);
  }
  await Promise.all(toLookUp.slice(0, MAX_LOOKUPS).map(async (finding) => {
    const ref = finding.ref;
    const like = lookalikeOf(ref.ecosystem, ref.name);
    let info: Lookup;
    try {
      info = await lookup(ref, f, timeoutMs);
    } catch {
      info = { found: null };
    }
    finding.created = info.created;
    finding.latest = info.latest;
    const few = FEW[ref.ecosystem];
    if (info.downloads !== undefined && few) finding.downloads = { count: info.downloads, period: few.period };
    if (info.found === false) {
      finding.flags.push({ code: 'not_found', text: `${label(ref)} doesn't exist.${like ? ` Did you mean ${like}?` : ''} Made-up package names are a known attack: someone can publish one later.` });
      return;
    }
    if (info.found === null) {
      finding.flags.push({ code: 'unchecked', text: `${label(ref)} couldn't be checked (${REGISTRY_NAMES[ref.ecosystem]} didn't answer).` });
    }
    if (like && !(info.downloads !== undefined && info.downloads >= ESTABLISHED[ref.ecosystem])) {
      finding.flags.push({ code: 'lookalike', text: `${label(ref)} has a name close to the popular ${like}.` });
    }
    const age = days(info.created, now);
    if (age !== null && age < NEW_DAYS) {
      finding.flags.push({ code: 'new', text: `${label(ref)} was first published ${Math.max(0, Math.floor(age))} day(s) ago.` });
    }
    if (few && info.downloads !== undefined && info.downloads < few.min) {
      finding.flags.push({ code: 'few_downloads', text: `${label(ref)} has few downloads (${info.downloads} in the ${few.period}).` });
    }
    if (info.deprecated) finding.flags.push({ code: 'deprecated', text: `${label(ref)} is marked ${/yank|discontinu/.test(info.deprecated) ? info.deprecated : `deprecated: ${info.deprecated.slice(0, 160)}`}.` });
    if (info.installScript) finding.flags.push({ code: 'install_script', text: `${label(ref)} has an install script (it stays off unless you allow scripts).` });
  }));

  for (const finding of findings) {
    const nf = finding.flags.find((x) => x.code === 'not_found');
    if (nf) {
      if (finding.ref.ecosystem === 'go') reasons.push(nf.text);
      else refusals.push(nf.text);
      continue;
    }
    const serious = finding.flags.filter((x) => x.code !== 'install_script');
    for (const flag of serious) reasons.push(flag.text);
    if (!serious.length && !finding.declared && !finding.wellKnown && !opts.auto) {
      const ref = finding.ref;
      const facts = [finding.downloads ? `${finding.downloads.count.toLocaleString('en-US')} downloads in the ${finding.downloads.period}` : '',
        finding.created ? `first published ${finding.created.slice(0, 10)}` : ''].filter(Boolean).join(', ');
      reasons.push(`${ref.runs ? 'It downloads and runs' : 'It adds'} ${label(ref)}, which the project doesn't use yet${facts ? ` (${facts})` : ''}.`);
    }
  }
  if (opts.allowScripts && installs) reasons.push('It runs the packages\' install scripts (they are off by default): scripts can run any code during the install.');

  const unique = (xs: string[]) => [...new Set(xs)];
  if (refusals.length) return { verdict: 'refuse', reasons: unique(refusals), findings, intents, installs };
  if (reasons.length) return { verdict: 'ask', reasons: unique(reasons), findings, intents, installs };
  return { verdict: 'allow', reasons: [], findings, intents, installs };
}
