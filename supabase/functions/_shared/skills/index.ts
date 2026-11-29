// Skills for ARO Code: short, proven working methods (debugging, test first,
// verification, planning, security...) written as SKILL.md files in the open
// Agent Skills format (name + description + body). The skills that fit a
// request are put into the agent's instructions; the rest are listed and can be
// opened with the read_skill tool. A small model gains most from a clear method.

import { SKILL_FILES } from './bundle.ts';

export interface Skill {
  name: string;
  /** Shown to the user ("Systematic debugging"). */
  title: string;
  /** When to use it (for the model). */
  description: string;
  /** Words and phrases that make it relevant. */
  triggers: string[];
  /** Always included (e.g. verification before saying done). */
  always: boolean;
  /** Multiplies the match score: risky areas (security) win ties. */
  weight: number;
  license: string;
  body: string;
}

/** Parses a SKILL.md: YAML-style front matter (name, description, license, metadata.*) and the Markdown body. */
export function parseSkill(text: string): Skill {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) throw new Error('A skill needs front matter between --- lines.');
  const fields: Record<string, string> = {};
  let section = '';
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^(\s*)([A-Za-z_-]+):\s*(.*)$/);
    if (!kv) continue;
    if (!kv[1] && kv[3] === '') {
      section = kv[2];
      continue;
    }
    fields[kv[1] ? `${section}.${kv[2]}` : kv[2]] = kv[3].trim();
    if (!kv[1]) section = '';
  }
  const name = fields.name ?? '';
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(name) || name.length > 64) throw new Error(`Invalid skill name "${name}".`);
  if (!fields.description || fields.description.length > 1024) throw new Error(`Skill ${name} needs a description of at most 1024 characters.`);
  return {
    name,
    title: fields['metadata.title'] || name.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()),
    description: fields.description,
    triggers: (fields['metadata.triggers'] ?? '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean),
    always: fields['metadata.always'] === 'true',
    weight: Math.min(Math.max(Number(fields['metadata.weight']) || 1, 1), 5),
    license: fields.license ?? '',
    body: m[2].trim(),
  };
}

export const SKILLS: Skill[] = Object.values(SKILL_FILES).map(parseSkill);
export const skillByName = (name: string) => SKILLS.find((s) => s.name === name);

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** How well a request matches a skill: one point per trigger found as whole words. */
export function skillScore(skill: Skill, text: string): number {
  const t = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, ' ')} `;
  return skill.weight * skill.triggers.filter((trigger) => new RegExp(`\\s${escape(trigger).replace(/\s+/g, '\\s+')}\\s`).test(t)).length;
}

/** The skills for a request: the best matches (at most `max`), then the always-on ones. */
export function matchSkills(text: string, max = 2, skills = SKILLS): Skill[] {
  const ranked = skills
    .filter((s) => !s.always)
    .map((s) => ({ s, score: skillScore(s, text) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.s.name.localeCompare(b.s.name))
    .slice(0, max)
    .map((x) => x.s);
  return [...ranked, ...skills.filter((s) => s.always)];
}

/** The instruction block: the chosen skills in full, and a one-line index of the others. */
export function skillsBlock(active: Skill[], all = SKILLS): string {
  if (!all.length) return '';
  const others = all.filter((s) => !active.includes(s));
  return [
    'Skills: proven working methods. Follow the ones below for this task.',
    ...active.map((s) => `\n=== Skill: ${s.title} (${s.name}) ===\n${s.body}`),
    ...(others.length
      ? ['', 'Other skills you can open with read_skill when they fit:', ...others.map((s) => `- ${s.name}: ${s.description}`)]
      : []),
  ].join('\n');
}
