// The Skills Registry manifest (docs/ARO_SKILLS_PLATFORM.md section 3). One shape for both kinds of entry:
// method skills (instructions, the SKILL.md files) and capability skills (something that runs: a tool, a job engine,
// or a connector operation). Built-in entries live in code and ship with each deploy.

import type { OpClass } from '../connect/classes.ts';

export type SkillKind = 'method' | 'capability';

export type SkillCategory =
  | 'research' | 'documents' | 'data' | 'presentation' | 'code' | 'image' | 'video' | '3d' | 'audio' | 'business'
  | 'computer' | 'science' | 'planning' | 'connections';

/** Where an entry runs. */
export type SkillEnvironment = 'none' | 'sandbox' | 'browser' | 'bridge' | 'gpu' | 'service';

/** The places that may use an entry: chat, ARO Code, Workspace (aro-studio), background jobs, ARO Vision (aro-visual). */
export type SkillSurface = 'chat' | 'code' | 'studio' | 'jobs' | 'visual';
export const SURFACES: SkillSurface[] = ['chat', 'code', 'studio', 'jobs', 'visual'];

/**
 * live: its tests and one real run have passed, so it may be shown as available.
 * preview: built, waiting for a real run (shown only as "coming"). off: switched off.
 */
export type SkillStatus = 'live' | 'preview' | 'off';

export type SkillSource = 'builtin' | 'official' | 'third-party-reviewed' | 'private' | 'workspace';

export interface SkillManifest {
  /** Unique id: the tool, engine or skill name. */
  name: string;
  title: string;
  /** One line for the catalogue. */
  description: string;
  kind: SkillKind;
  category: SkillCategory;
  /** The strictest ARO Connect operation class the entry can perform. */
  permission: OpClass;
  environment: SkillEnvironment;
  surfaces: SkillSurface[];
  status: SkillStatus;
  source: SkillSource;
  version: string;
  /** Tools a method skill may call (empty for capabilities: they are the tool). */
  tools?: string[];
  license?: string;
  /** What it works from, e.g. "photo", "measurement". */
  inputs?: string[];
  /** What does the work: ARO's own code, a model that sees, or a text model. */
  needs?: string;
  /** Other entries it builds on. */
  dependsOn?: string[];
  /** What it may use on the user's device or account. */
  access?: string[];
  safety?: string;
  /** How its result is checked. */
  verify?: string;
}
