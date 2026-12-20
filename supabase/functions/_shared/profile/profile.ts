// The user's profile (platform stage 9, docs/ARO_SKILLS_PLATFORM.md section 9.6; table aro_profile).
//
// What ARO may use to fill in forms for the user. Code checks its shape here, both when the user saves it and when a
// task reads it. A browser task shows which parts it will use and asks once per task; the model sees only the parts
// the user agreed to. ARO never adds to the profile and never invents what is missing: it asks.
//
// No secrets: passwords, card and bank numbers are refused (they are typed by the user, never stored by ARO).

export interface ProfileName { full?: string; given?: string; family?: string }
export interface ProfileLocation { city?: string; region?: string; country?: string; postcode?: string }
export interface ProfileEducation { school: string; qualification?: string; field?: string; start?: string; end?: string; grade?: string }
export interface ProfileWork { organisation: string; title: string; start?: string; end?: string; summary?: string }
export interface ProfileAnswer { question: string; answer: string }
export interface ProfileDocument { asset_id: string; label: string }
export interface ProfileLanguage { language: string; level?: string }

export interface Profile {
  name?: ProfileName;
  email?: string;
  phone?: string;
  location?: ProfileLocation;
  headline?: string;
  links?: string[];
  education?: ProfileEducation[];
  work?: ProfileWork[];
  skills?: string[];
  languages?: ProfileLanguage[];
  answers?: ProfileAnswer[];
  documents?: ProfileDocument[];
}

/** The parts of a profile a task can be allowed to use. */
export type ProfilePart = 'name' | 'contact' | 'location' | 'headline' | 'links' | 'education' | 'work' | 'skills' | 'languages' | 'answers' | 'documents';
export const PROFILE_PARTS: ProfilePart[] = ['name', 'contact', 'location', 'headline', 'links', 'education', 'work', 'skills', 'languages', 'answers', 'documents'];

export const LIMITS = { education: 12, work: 20, skills: 60, languages: 12, links: 10, answers: 40, documents: 10 };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;
const PHONE = /^\+?[0-9 ()./-]{5,25}$/;
/** A date as the user wrote it: 2021, 2021-09, 2021-09-01, or "now". */
const WHEN = /^(\d{4}(-\d{2}(-\d{2})?)?|now|present)$/i;
// deno-lint-ignore no-control-regex
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

class ProfileError extends Error {}

function text(v: unknown, max: number, what: string, opts: { multiline?: boolean; required?: boolean } = {}): string | undefined {
  if (v === undefined || v === null || v === '') {
    if (opts.required) throw new ProfileError(`${what} is needed.`);
    return undefined;
  }
  if (typeof v !== 'string') throw new ProfileError(`${what} must be text.`);
  const t = v.normalize('NFC').trim();
  if (!t) {
    if (opts.required) throw new ProfileError(`${what} is needed.`);
    return undefined;
  }
  if (t.length > max) throw new ProfileError(`${what} is too long (at most ${max} characters).`);
  if (CONTROL.test(t) || (!opts.multiline && /[\r\n]/.test(t))) throw new ProfileError(`${what} has characters that can't be used.`);
  if (looksSecret(t)) throw new ProfileError(`${what} looks like a card number, bank number or password. ARO doesn't keep those: you type them yourself on the site.`);
  return t;
}

function when(v: unknown, what: string): string | undefined {
  const t = text(v, 10, what);
  if (t === undefined) return undefined;
  if (!WHEN.test(t)) throw new ProfileError(`${what}: use a year, a year and month (2021-09) or "now".`);
  return t.toLowerCase() === 'present' ? 'now' : t;
}

function list<T>(v: unknown, max: number, what: string, item: (x: unknown, i: number) => T | undefined): T[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) throw new ProfileError(`${what} must be a list.`);
  if (v.length > max) throw new ProfileError(`${what}: at most ${max}.`);
  const out = v.map(item).filter((x): x is T => x !== undefined);
  return out.length ? out : undefined;
}

/** Passes the Luhn check (card numbers do). */
function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
  }
  return sum % 10 === 0;
}

/** A card number, an IBAN, or a "password: …" line. */
export function looksSecret(t: string): boolean {
  for (const m of t.matchAll(/(?:\d[ -]?){13,19}/g)) {
    const d = m[0].replace(/\D/g, '');
    if (d.length >= 13 && d.length <= 19 && luhn(d)) return true;
  }
  if (/\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){3,7}(?:[ ]?[A-Z0-9]{1,3})?\b/.test(t)) return true;
  if (/\b(password|passcode|passwd|pin|cvv|cvc|security code)\b\s*[:=]/i.test(t)) return true;
  return false;
}

/** Checks a profile from the app (or the database). A reason for the user when something is wrong. */
export function parseProfile(raw: unknown): { profile: Profile } | { error: string } {
  try {
    if (raw === undefined || raw === null) return { profile: {} };
    if (typeof raw !== 'object' || Array.isArray(raw)) throw new ProfileError('The profile must be an object.');
    const r = raw as Record<string, any>;
    const known = new Set(['name', 'email', 'phone', 'location', 'headline', 'links', 'education', 'work', 'skills', 'languages', 'answers', 'documents']);
    for (const k of Object.keys(r)) if (!known.has(k)) throw new ProfileError(`Unknown profile part: ${k.slice(0, 40)}.`);
    const p: Profile = {};
    if (r.name !== undefined && r.name !== null) {
      if (typeof r.name !== 'object' || Array.isArray(r.name)) throw new ProfileError('Name must be an object.');
      const name: ProfileName = { full: text(r.name.full, 120, 'Full name'), given: text(r.name.given, 80, 'Given name'), family: text(r.name.family, 80, 'Family name') };
      if (name.full || name.given || name.family) p.name = strip(name);
    }
    const email = text(r.email, 254, 'Email');
    if (email) {
      if (!EMAIL.test(email)) throw new ProfileError('That email address doesn\'t look right.');
      p.email = email;
    }
    const phone = text(r.phone, 25, 'Phone');
    if (phone) {
      if (!PHONE.test(phone)) throw new ProfileError('Phone: digits, spaces and + ( ) - only.');
      p.phone = phone;
    }
    if (r.location !== undefined && r.location !== null) {
      if (typeof r.location !== 'object' || Array.isArray(r.location)) throw new ProfileError('Location must be an object.');
      const loc = strip({ city: text(r.location.city, 80, 'City'), region: text(r.location.region, 80, 'Region'), country: text(r.location.country, 80, 'Country'), postcode: text(r.location.postcode, 20, 'Postcode') });
      if (Object.keys(loc).length) p.location = loc;
    }
    p.headline = text(r.headline, 300, 'Headline');
    p.links = list(r.links, LIMITS.links, 'Links', (x, i) => {
      const u = text(x, 300, `Link ${i + 1}`);
      if (u === undefined) return undefined;
      try {
        const url = new URL(u);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error();
      } catch {
        throw new ProfileError(`Link ${i + 1} must be a web address (https://…).`);
      }
      return u;
    });
    p.education = list(r.education, LIMITS.education, 'Education', (x, i) => {
      const e = obj(x, `Education ${i + 1}`);
      return strip({
        school: text(e.school, 150, `Education ${i + 1}: school`, { required: true })!,
        qualification: text(e.qualification, 150, `Education ${i + 1}: qualification`),
        field: text(e.field, 150, `Education ${i + 1}: subject`),
        start: when(e.start, `Education ${i + 1}: start`),
        end: when(e.end, `Education ${i + 1}: end`),
        grade: text(e.grade, 60, `Education ${i + 1}: grade`),
      });
    });
    p.work = list(r.work, LIMITS.work, 'Work history', (x, i) => {
      const w = obj(x, `Job ${i + 1}`);
      return strip({
        organisation: text(w.organisation, 150, `Job ${i + 1}: organisation`, { required: true })!,
        title: text(w.title, 150, `Job ${i + 1}: job title`, { required: true })!,
        start: when(w.start, `Job ${i + 1}: start`),
        end: when(w.end, `Job ${i + 1}: end`),
        summary: text(w.summary, 1000, `Job ${i + 1}: summary`, { multiline: true }),
      });
    });
    p.skills = list(r.skills, LIMITS.skills, 'Skills', (x, i) => text(x, 60, `Skill ${i + 1}`));
    p.languages = list(r.languages, LIMITS.languages, 'Languages', (x, i) => {
      const l = obj(x, `Language ${i + 1}`);
      return strip({ language: text(l.language, 60, `Language ${i + 1}`, { required: true })!, level: text(l.level, 40, `Language ${i + 1}: level`) });
    });
    p.answers = list(r.answers, LIMITS.answers, 'Standard answers', (x, i) => {
      const a = obj(x, `Answer ${i + 1}`);
      return { question: text(a.question, 300, `Answer ${i + 1}: question`, { required: true, multiline: true })!, answer: text(a.answer, 3000, `Answer ${i + 1}`, { required: true, multiline: true })! };
    });
    p.documents = list(r.documents, LIMITS.documents, 'Documents', (x, i) => {
      const d = obj(x, `Document ${i + 1}`);
      if (typeof d.asset_id !== 'string' || !UUID.test(d.asset_id)) throw new ProfileError(`Document ${i + 1}: choose a file from your Library.`);
      return { asset_id: d.asset_id.toLowerCase(), label: text(d.label, 80, `Document ${i + 1}: name`, { required: true })! };
    });
    const out = strip(p as Record<string, unknown>) as Profile;
    if (new TextEncoder().encode(JSON.stringify(out)).length > 60_000) throw new ProfileError('The profile is too long.');
    return { profile: out };
  } catch (err) {
    if (err instanceof ProfileError) return { error: err.message };
    throw err;
  }
}

function obj(x: unknown, what: string): Record<string, any> {
  if (!x || typeof x !== 'object' || Array.isArray(x)) throw new ProfileError(`${what} must be an object.`);
  return x as Record<string, any>;
}

function strip<T extends object>(o: T): T {
  const r = o as Record<string, unknown>;
  for (const k of Object.keys(r)) if (r[k] === undefined) delete r[k];
  return o;
}

/** A real calendar date written YYYY-MM-DD (2026-02-30 is not). */
export function isIsoDate(v: unknown): v is string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
}

export function fullName(p: Profile): string {
  return p.name?.full ?? [p.name?.given, p.name?.family].filter(Boolean).join(' ');
}

/** The parts this profile has, each with a short line for the "use these details" card. */
export function profileParts(p: Profile): { part: ProfilePart; label: string }[] {
  const out: { part: ProfilePart; label: string }[] = [];
  const n = fullName(p);
  if (n) out.push({ part: 'name', label: `Name: ${n}` });
  if (p.email || p.phone) out.push({ part: 'contact', label: `Contact: ${[p.email, p.phone].filter(Boolean).join(', ')}` });
  if (p.location) out.push({ part: 'location', label: `Location: ${[p.location.city, p.location.region, p.location.country].filter(Boolean).join(', ') || p.location.postcode}` });
  if (p.headline) out.push({ part: 'headline', label: `Headline: ${p.headline.slice(0, 60)}${p.headline.length > 60 ? '…' : ''}` });
  if (p.links?.length) out.push({ part: 'links', label: `Links (${p.links.length})` });
  if (p.education?.length) out.push({ part: 'education', label: `Education (${p.education.length})` });
  if (p.work?.length) out.push({ part: 'work', label: `Work history (${p.work.length})` });
  if (p.skills?.length) out.push({ part: 'skills', label: `Skills (${p.skills.length})` });
  if (p.languages?.length) out.push({ part: 'languages', label: `Languages: ${p.languages.map((l) => l.language).join(', ')}` });
  if (p.answers?.length) out.push({ part: 'answers', label: `Standard answers (${p.answers.length})` });
  if (p.documents?.length) out.push({ part: 'documents', label: `Documents: ${p.documents.map((d) => d.label).join(', ')}` });
  return out;
}

/** Only the parts the user agreed to. */
export function pickParts(p: Profile, parts: ProfilePart[]): Profile {
  const has = new Set(parts);
  const out: Profile = {};
  if (has.has('name') && p.name) out.name = p.name;
  if (has.has('contact')) { if (p.email) out.email = p.email; if (p.phone) out.phone = p.phone; }
  if (has.has('location') && p.location) out.location = p.location;
  for (const k of ['headline', 'links', 'education', 'work', 'skills', 'languages', 'answers', 'documents'] as const) {
    if (has.has(k) && p[k] !== undefined) (out as Record<string, unknown>)[k] = p[k];
  }
  return out;
}

/** The profile as the model sees it: plain lines, only what the user agreed to. */
export function profileText(p: Profile): string {
  const lines: string[] = [];
  const n = fullName(p);
  if (n) lines.push(`Name: ${n}${p.name?.given ? ` (given name ${p.name.given}${p.name.family ? `, family name ${p.name.family}` : ''})` : ''}`);
  if (p.email) lines.push(`Email: ${p.email}`);
  if (p.phone) lines.push(`Phone: ${p.phone}`);
  if (p.location) lines.push(`Location: ${[p.location.city, p.location.region, p.location.postcode, p.location.country].filter(Boolean).join(', ')}`);
  if (p.headline) lines.push(`Headline: ${p.headline}`);
  if (p.links?.length) lines.push(`Links: ${p.links.join(', ')}`);
  if (p.education?.length) {
    lines.push('Education:');
    for (const e of p.education) lines.push(`- ${[e.qualification, e.field].filter(Boolean).join(', ') || 'Studies'} at ${e.school}${e.start || e.end ? ` (${e.start ?? '?'} to ${e.end ?? '?'})` : ''}${e.grade ? `, ${e.grade}` : ''}`);
  }
  if (p.work?.length) {
    lines.push('Work history:');
    for (const w of p.work) lines.push(`- ${w.title} at ${w.organisation}${w.start || w.end ? ` (${w.start ?? '?'} to ${w.end ?? '?'})` : ''}${w.summary ? `: ${w.summary.replace(/\s+/g, ' ')}` : ''}`);
  }
  if (p.skills?.length) lines.push(`Skills: ${p.skills.join(', ')}`);
  if (p.languages?.length) lines.push(`Languages: ${p.languages.map((l) => l.level ? `${l.language} (${l.level})` : l.language).join(', ')}`);
  if (p.answers?.length) {
    lines.push('Standard answers the user approved (use them as written; adapt only length):');
    for (const a of p.answers) lines.push(`- Q: ${a.question.replace(/\s+/g, ' ')}\n  A: ${a.answer.replace(/\s+/g, ' ')}`);
  }
  if (p.documents?.length) lines.push(`Documents (upload by these exact names): ${p.documents.map((d) => JSON.stringify(d.label)).join(', ')}`);
  return lines.join('\n');
}

export function isEmptyProfile(p: Profile): boolean {
  return profileParts(p).length === 0;
}
