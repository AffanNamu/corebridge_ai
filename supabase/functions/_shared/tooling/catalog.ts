// ARO's managed tool catalogue (docs/ARO_ENVIRONMENTS.md 2.2): the vetted
// versions of each tool, where they come from and the SHA-256 the vendor
// publishes. The agent can only ask the sandbox for an entry from here; the
// sandbox (infra/sandbox/handler.py) checks the host, the size and the
// checksum again before it installs anything.

import data from './catalog.json' with { type: 'json' };

export interface ToolVersion {
  version: string;
  default?: boolean;
  /** Where the image already keeps this version (legacy folders such as /opt/node). */
  path?: string;
  url: string;
  sha256: string;
  size: number;
}

export interface CatalogTool {
  id: string;
  name: string;
  licence: string;
  homepage: string;
  checksum_from: string;
  kind: 'tar' | 'wheel';
  strip?: number;
  bin: string[];
  env?: Record<string, string>;
  owner?: 'sandbox';
  verify: { args: string[]; expect: string };
  versions: ToolVersion[];
}

/** One version flattened for a sandbox job's `provision` list ({root} is filled in by the sandbox). */
export interface ProvisionEntry {
  id: string;
  name: string;
  version: string;
  url: string;
  sha256: string;
  size: number;
  kind: 'tar' | 'wheel';
  strip?: number;
  bin: string[];
  env?: Record<string, string>;
  verify: { args: string[]; expect: string };
  path?: string;
  owner?: 'sandbox';
}

/** What the sandbox reports for each tool a job provisioned. */
export interface InstallRecord {
  id: string;
  version: string;
  name?: string;
  source?: string;
  sha256?: string;
  path?: string;
  signature?: boolean;
  status: 'installed' | 'present' | 'failed';
  verified?: boolean;
  check?: string;
  error?: string;
  bytes?: number;
  seconds?: number;
}

export const CATALOG_UPDATED: string = data.updated;
export const TOOLS: readonly CatalogTool[] = data.tools as CatalogTool[];

/** Other names people and project files use for the same tool. */
const ALIASES: Record<string, string> = {
  nodejs: 'node', 'node.js': 'node', npm: 'node', golang: 'go', dart: 'flutter', jdk: 'java', openjdk: 'java',
  temurin: 'java', maven: 'java', gradle: 'java',
};

export function findTool(name: string): CatalogTool | undefined {
  const key = name.trim().toLowerCase();
  const id = ALIASES[key] ?? key;
  return TOOLS.find((t) => t.id === id);
}

function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = b.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

/**
 * The catalogue version for a request: the default when none is asked for, an exact match, or the newest version
 * starting with what was asked ("20" or "20.x" → the newest 20.*, "1.27" → the newest 1.27.*). Ranges like ">=18"
 * take the newest version that satisfies the lower bound. Undefined when the catalogue has nothing that fits.
 */
export function pickVersion(tool: CatalogTool, wanted?: string): ToolVersion | undefined {
  const w = (wanted ?? '').trim().replace(/^v(?=\d)/i, '').replace(/^go(?=\d)/, '');
  if (!w || w === 'latest' || w === 'lts' || w === 'default' || w === 'stable') {
    return tool.versions.find((v) => v.default) ?? tool.versions[0];
  }
  const exact = tool.versions.find((v) => v.version === w);
  if (exact) return exact;
  const newest = (list: ToolVersion[]) => [...list].sort((a, b) => compareVersions(b.version, a.version))[0];
  const min = w.match(/^>=?\s*(\d+(?:\.\d+)*)/);
  if (min) {
    const ok = tool.versions.filter((v) => compareVersions(v.version, min[1]) >= 0);
    return ok.find((v) => v.default) ?? newest(ok);
  }
  const prefix = w.replace(/^[~^=]\s*/, '').replace(/(\.[x*])+$/i, '');
  if (!/^\d+(\.\d+)*$/.test(prefix)) return undefined;
  if (/^\^/.test(w)) {
    // ^20.1 → any 20.* at or above 20.1.
    const major = prefix.split('.')[0];
    return newest(tool.versions.filter((v) => v.version.split('.')[0] === major && compareVersions(v.version, prefix) >= 0));
  }
  return newest(tool.versions.filter((v) => v.version === prefix || v.version.startsWith(`${prefix}.`)));
}

/** A version flattened for the sandbox, with {version} filled in. */
export function provisionEntry(tool: CatalogTool, v: ToolVersion): ProvisionEntry {
  const fill = (s: string) => s.replaceAll('{version}', v.version);
  return {
    id: tool.id,
    name: tool.name,
    version: v.version,
    url: v.url,
    sha256: v.sha256,
    size: v.size,
    kind: tool.kind,
    ...(tool.strip ? { strip: tool.strip } : {}),
    bin: tool.bin,
    ...(tool.env ? { env: tool.env } : {}),
    verify: { args: tool.verify.args.map(fill), expect: fill(tool.verify.expect) },
    ...(v.path ? { path: v.path } : {}),
    ...(tool.owner ? { owner: tool.owner } : {}),
  };
}

/** The entry for `tool` at `version` (or why there is none). */
export function resolveTool(name: string, version?: string): { entry: ProvisionEntry } | { error: string } {
  const tool = findTool(name);
  if (!tool) {
    return { error: `${name} isn't in ARO's tool catalogue. Available: ${TOOLS.map((t) => t.id).join(', ')}.` };
  }
  const v = pickVersion(tool, version);
  if (!v) {
    return { error: `${tool.name} ${version} isn't in the catalogue. Available: ${tool.versions.map((x) => x.version).join(', ')}.` };
  }
  return { entry: provisionEntry(tool, v) };
}

/** One line per tool for the model: id, name and versions (default first). */
export function catalogLines(): string {
  return TOOLS.map((t) => {
    const vs = [...t.versions].sort((a, b) => Number(!!b.default) - Number(!!a.default)).map((v) => v.version + (v.default ? ' (default)' : ''));
    return `- ${t.id}: ${t.name}, ${vs.join(', ')}`;
  }).join('\n');
}
