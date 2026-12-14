// What a project needs to build and run, read from its own files (version
// files, manifests, lockfiles), and how ARO can meet each need: a catalogue
// version the sandbox installs, something the sandbox image already has, or
// nothing (said plainly, never guessed).

import { findTool, pickVersion, provisionEntry, type ProvisionEntry } from './catalog.ts';

export interface ProjectNeed {
  /** Catalogue id where there is one (node, go, java, ...), else a plain name (python, rust, docker). */
  tool: string;
  /** As the project wrote it ("20", ">=18", "1.22", "lts/iron"); absent when it doesn't say. */
  version?: string;
  /** The file it came from. */
  from: string;
}

export interface NeedPlan extends ProjectNeed {
  /** provision: a catalogue version fits; image: the sandbox already has it; missing: ARO can't provide it. */
  status: 'provision' | 'image' | 'missing';
  entry?: ProvisionEntry;
  message: string;
}

/** Files read for needs, by name (at the root, or up to two folders down for monorepos). */
const MANIFESTS = new Set([
  '.nvmrc', '.node-version', 'package.json', 'pnpm-lock.yaml', 'yarn.lock', '.python-version', 'runtime.txt',
  'pyproject.toml', 'uv.lock', 'requirements.txt', 'Pipfile', 'go.mod', 'pubspec.yaml', 'Cargo.toml', 'rust-toolchain',
  'rust-toolchain.toml', 'CMakeLists.txt', 'pom.xml', 'build.gradle', 'build.gradle.kts', '.java-version', '.sdkmanrc',
  '.tool-versions', 'Dockerfile', 'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml',
]);
/** Files whose presence is enough (their text isn't needed). */
const PRESENCE_ONLY = new Set(['pnpm-lock.yaml', 'yarn.lock', 'uv.lock', 'requirements.txt', 'Pipfile', 'Dockerfile',
  'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml']);
const MAX_READS = 24;
const SKIP_DIRS = /(^|\/)(node_modules|vendor|\.git|build|dist|third_party|examples?|test|tests|fixtures)\//;

/** Node's LTS code names (in .nvmrc as lts/<name>). */
const NODE_LTS: Record<string, string> = { hydrogen: '18', iron: '20', jod: '22', krypton: '24' };

/** The sandbox image's own tools (always there, no install): docs/ARO_ENVIRONMENTS.md 1. */
const IMAGE_TOOLS: Record<string, string> = {
  python: 'Python 3.12 with pip and venv', git: 'git', gcc: 'gcc and make', make: 'make',
};

function add(out: ProjectNeed[], need: ProjectNeed) {
  const v = need.version?.trim();
  const existing = out.find((n) => n.tool === need.tool);
  if (existing) {
    // The more specific statement wins (a version file over a bare "this is a Node project").
    if (!existing.version && v) Object.assign(existing, { version: v, from: need.from });
    return;
  }
  out.push(v ? { tool: need.tool, version: v, from: need.from } : { tool: need.tool, from: need.from });
}

function depth(path: string): number {
  return path.split('/').length - 1;
}

/**
 * Reads the project's needs. `paths`: every file in the repository (as staged); `read`: a file's text (null if
 * gone). Only manifest files are read, at most MAX_READS of them, root first.
 */
export async function projectNeeds(paths: string[], read: (path: string) => Promise<string | null>): Promise<ProjectNeed[]> {
  const candidates = paths
    .filter((p) => MANIFESTS.has(p.split('/').pop()!) && depth(p) <= 2 && !SKIP_DIRS.test(p))
    .sort((a, b) => depth(a) - depth(b) || a.localeCompare(b));
  const out: ProjectNeed[] = [];
  let reads = 0;
  for (const path of candidates) {
    const name = path.split('/').pop()!;
    if (PRESENCE_ONLY.has(name)) {
      if (name === 'pnpm-lock.yaml' || name === 'yarn.lock') add(out, { tool: 'node', from: path });
      else if (name === 'uv.lock') add(out, { tool: 'uv', from: path });
      else if (name === 'requirements.txt' || name === 'Pipfile') add(out, { tool: 'python', from: path });
      else add(out, { tool: 'docker', from: path });
      continue;
    }
    if (reads >= MAX_READS) break;
    reads++;
    const text = (await read(path).catch(() => null)) ?? '';
    if (!text) continue;
    readManifest(name, path, text.slice(0, 200_000), out);
  }
  return out;
}

function readManifest(name: string, path: string, text: string, out: ProjectNeed[]) {
  const firstLine = text.split('\n').map((l) => l.trim()).find((l) => l && !l.startsWith('#')) ?? '';
  switch (name) {
    case '.nvmrc':
    case '.node-version': {
      const lts = firstLine.match(/^lts\/(\w+)/i);
      const v = lts ? (NODE_LTS[lts[1].toLowerCase()] ?? 'lts') : firstLine;
      add(out, { tool: 'node', version: v, from: path });
      break;
    }
    case 'package.json': {
      let pkg: any = {};
      try { pkg = JSON.parse(text); } catch { /* not JSON */ }
      const v = typeof pkg?.volta?.node === 'string' ? pkg.volta.node : typeof pkg?.engines?.node === 'string' ? pkg.engines.node : undefined;
      add(out, { tool: 'node', version: v, from: path });
      break;
    }
    case '.python-version':
      add(out, { tool: 'python', version: firstLine, from: path });
      break;
    case 'runtime.txt': {
      const m = firstLine.match(/^python-(\d+(?:\.\d+)*)/);
      if (m) add(out, { tool: 'python', version: m[1], from: path });
      break;
    }
    case 'pyproject.toml': {
      const m = text.match(/^\s*requires-python\s*=\s*["']([^"']+)["']/m);
      add(out, { tool: 'python', version: m?.[1], from: path });
      if (/^\s*\[tool\.uv\b/m.test(text)) add(out, { tool: 'uv', from: path });
      break;
    }
    case 'go.mod': {
      const tc = text.match(/^\s*toolchain\s+go(\d+(?:\.\d+)*)/m);
      const go = text.match(/^\s*go\s+(\d+(?:\.\d+)*)/m);
      // `go 1.22` is the oldest Go that builds the module; `toolchain go1.23.3` the one it wants.
      add(out, { tool: 'go', version: tc ? tc[1] : go ? `>=${go[1]}` : undefined, from: path });
      break;
    }
    case 'pubspec.yaml': {
      if (/^\s{2,}flutter:\s*\n\s+sdk:\s*flutter/m.test(text) || /^\s{2,}sdk:\s*flutter/m.test(text)) {
        const m = text.match(/^environment:\s*\n(?:\s{2,}.*\n)*?\s{2,}flutter:\s*["']?([^"'\n]+)/m);
        add(out, { tool: 'flutter', version: m?.[1]?.trim(), from: path });
      } else {
        add(out, { tool: 'dart', from: path });
      }
      break;
    }
    case 'Cargo.toml':
      add(out, { tool: 'rust', from: path });
      break;
    case 'rust-toolchain':
    case 'rust-toolchain.toml': {
      const m = text.match(/channel\s*=\s*["']([^"']+)["']/) ?? [null, firstLine];
      add(out, { tool: 'rust', version: m[1] ?? undefined, from: path });
      break;
    }
    case 'CMakeLists.txt': {
      const m = text.match(/cmake_minimum_required\s*\(\s*VERSION\s+(\d+(?:\.\d+)*)/i);
      add(out, { tool: 'cmake', version: m ? `>=${m[1]}` : undefined, from: path });
      break;
    }
    case 'pom.xml': {
      const m = text.match(/<(?:maven\.compiler\.release|maven\.compiler\.source|java\.version|release)>\s*(?:1\.)?(\d+)\s*</);
      add(out, { tool: 'java', version: m?.[1], from: path });
      break;
    }
    case 'build.gradle':
    case 'build.gradle.kts': {
      const m = text.match(/JavaLanguageVersion\.of\(\s*(\d+)\s*\)/) ??
        text.match(/(?:sourceCompatibility|targetCompatibility|jvmTarget)\s*=?\s*(?:JavaVersion\.VERSION_)?["']?(?:1[._])?(\d+)/);
      add(out, { tool: 'java', version: m?.[1], from: path });
      break;
    }
    case '.java-version':
      add(out, { tool: 'java', version: firstLine.replace(/^(?:temurin|openjdk|corretto|zulu)-?/i, ''), from: path });
      break;
    case '.sdkmanrc': {
      const m = text.match(/^\s*java\s*=\s*([\d.]+)/m);
      if (m) add(out, { tool: 'java', version: m[1], from: path });
      break;
    }
    case '.tool-versions':
      for (const line of text.split('\n')) {
        const [name, version] = line.trim().split(/\s+/);
        if (!name || name.startsWith('#') || !version) continue;
        const id = { nodejs: 'node', golang: 'go', python: 'python', java: 'java', rust: 'rust', flutter: 'flutter', cmake: 'cmake', uv: 'uv' }[name.toLowerCase()];
        if (id) add(out, { tool: id, version: id === 'java' ? version.replace(/^[a-z]+-/i, '') : version, from: path });
      }
      break;
  }
}

/** How ARO meets each need. */
export function planNeeds(needs: ProjectNeed[]): NeedPlan[] {
  return needs.map((need): NeedPlan => {
    const tool = findTool(need.tool);
    if (tool) {
      const v = pickVersion(tool, need.version);
      if (v) {
        return { ...need, status: 'provision', entry: provisionEntry(tool, v),
          message: `${tool.name} ${v.version}${need.version ? ` (the project asks for ${need.version})` : ''}: in the catalogue` };
      }
      return { ...need, status: 'missing',
        message: `${tool.name} ${need.version} isn't in ARO's catalogue (it has ${tool.versions.map((x) => x.version).join(', ')})` };
    }
    if (need.tool in IMAGE_TOOLS) {
      return { ...need, status: 'image', message: `${IMAGE_TOOLS[need.tool]}: already in the sandbox${need.version ? ` (the project asks for ${need.version})` : ''}` };
    }
    const label = { rust: 'Rust', docker: 'Docker', dart: 'Dart (without Flutter)' }[need.tool] ?? need.tool;
    const why = need.tool === 'docker'
      ? 'containers can\'t be started inside the sandbox'
      : 'it isn\'t in ARO\'s catalogue yet';
    return { ...need, status: 'missing', message: `${label}${need.version ? ` ${need.version}` : ''}: ${why}` };
  });
}
