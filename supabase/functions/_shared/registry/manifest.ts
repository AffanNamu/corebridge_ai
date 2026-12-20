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

/** The places that may use an entry: chat, ARO Code, Workspace (aro-studio), background jobs. */
export type SkillSurface = 'chat' | 'code' | 'studio' | 'jobs';
export const SURFACES: SkillSurface[] = ['chat', 'code', 'studio', 'jobs'];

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
}
