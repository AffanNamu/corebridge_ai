// The Skills Registry (docs/ARO_SKILLS_PLATFORM.md section 3): one place that describes every skill, tool and job
// engine, so each surface can list what it may use and the executor knows what a call may do. Entries for connected
// tools (MCP servers, APIs) are made on the fly from their names, with the same classifier ARO Connect uses.

import { classifyTool, type OpClass } from '../connect/classes.ts';
import { builtinEntries } from './builtin.ts';
import type { SkillManifest, SkillSurface } from './manifest.ts';

export * from './manifest.ts';

let cache: Map<string, SkillManifest> | null = null;

function entries(): Map<string, SkillManifest> {
  cache ??= new Map(builtinEntries().map((e) => [e.name, e]));
  return cache;
}

/** Every built-in entry. */
export const allSkills = (): SkillManifest[] => [...entries().values()];

export const skillEntry = (name: string): SkillManifest | undefined => entries().get(name);

/**
 * The entry for a tool call. A connected tool (MCP server, API, the user's computer) never uses a built-in entry, even
 * when it shares a name with one: its entry is made from the class ARO Connect gave it, or from its name with the same
 * classifier, and it is usable from every surface that can see the tool.
 */
export function manifestForTool(name: string, connectedClass?: OpClass, connected = connectedClass !== undefined): SkillManifest {
  const known = connected ? undefined : skillEntry(name);
  if (known) return known;
  const cls = connectedClass;
  return {
    name, title: name, description: 'A connected tool.', kind: 'capability', category: 'connections',
    permission: cls ?? classifyTool(name).cls, environment: 'service', surfaces: ['chat', 'code', 'studio', 'jobs'],
    status: 'live', source: 'private', version: '0',
  };
}

/** May this surface use the entry now? Only live entries are offered as available. */
export const availableOn = (e: SkillManifest, surface: SkillSurface) => e.status === 'live' && e.surfaces.includes(surface);

/**
 * Catalogue lines for a surface: one short line per available entry (about 15 tokens each), so a request carries
 * the list and the full instructions load only when an entry is chosen.
 */
export function catalogueLines(surface: SkillSurface, opts: { kind?: SkillManifest['kind']; max?: number } = {}): string[] {
  const lines = allSkills()
    .filter((e) => availableOn(e, surface) && (!opts.kind || e.kind === opts.kind))
    .map((e) => `- ${e.name}: ${short(e.description)}`);
  return opts.max ? lines.slice(0, opts.max) : lines;
}

/** The first sentence, at most about 120 characters (whole words). */
function short(text: string): string {
  const first = text.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? text;
  if (first.length <= 120) return first;
  const cut = first.slice(0, 119);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), 60)).replace(/[,;:\s]+$/, '')}…`;
}
