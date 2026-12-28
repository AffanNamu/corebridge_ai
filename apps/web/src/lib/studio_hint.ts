/**
 * The Studio made for what the user is talking about in the chat: the server's `meta.studio`
 * (supabase/functions/_shared/studio_hint.ts, docs/STUDIO_HINTS.md). Mirrors the app's widgets/studio_card.dart.
 */
export interface StudioHint { studio: string; label: string; task?: string; /** A visual project to continue. */ visual?: string; /** What to practise live. */ scenario?: string; /** An earlier practice to open, and whether its difficult questions start at once. */ session?: string; again?: 'difficult' }

const STUDIOS: Record<string, { name: string; line: string; href: string }> = {
  code: { name: 'ARO Code', line: 'Where ARO builds, fixes and tests real projects for you.', href: '/code-studio/?chat=new' },
  video: { name: 'Video Studio', line: 'Edit videos, captions and lyric videos, and turn long videos into shorts.', href: '/video-studio/' },
  music: { name: 'Music Studio', line: 'Lyrics by style, language and mood, with a release kit.', href: '/music-studio/' },
  image: { name: 'Image Studio', line: 'Pictures from your description, in the shape you need.', href: '/image-studio/' },
  '3d': { name: '3D Studio', line: '3D models from photos of an object.', href: '/3d-studio/' },
  research: { name: 'Research Studio', line: 'Reports with references from many sources.', href: '/research-studio/' },
  electronics: { name: 'Electronics Studio', line: 'Circuits, boards and chips from your idea, checked with real engineering tools.', href: '/electronics-studio/' },
  vision: { name: 'ARO Vision', line: 'Show ARO the real thing. It points at parts, gives one safe test at a time, and remembers your work.', href: '/vision/' },
  practice: { name: 'Live practice', line: 'Have this conversation now, by voice, with an AI character on a video call. ARO brings along what you prepared here.', href: '/practice/' },
};

export const studioInfo = (h: StudioHint) => (h.session ? { ...STUDIOS[h.studio]!, line: 'ARO remembers your last practice of this conversation and its feedback.' } : STUDIOS[h.studio]!);

export function parseStudioHint(raw: unknown): StudioHint | undefined {
  const h = raw as Partial<StudioHint> | null | undefined;
  if (!h || typeof h.studio !== 'string' || typeof h.label !== 'string' || !(h.studio in STUDIOS)) return undefined;
  return {
    studio: h.studio, label: h.label, ...(typeof h.task === 'string' && h.task.trim() ? { task: h.task } : {}),
    ...(h.studio === 'vision' && typeof h.visual === 'string' && /^[0-9a-f-]{36}$/i.test(h.visual) ? { visual: h.visual } : {}),
    ...(h.studio === 'practice' && typeof h.scenario === 'string' && /^[a-z_]{3,30}$/.test(h.scenario) ? { scenario: h.scenario } : {}),
    ...(h.studio === 'practice' && typeof h.session === 'string' && /^[0-9a-f-]{36}$/i.test(h.session) ? { session: h.session, ...(h.again === 'difficult' ? { again: 'difficult' as const } : {}) } : {}),
  };
}

const KEY = 'aro-studio-prefill';

/** Keeps the user's request for the Studio that opens next. */
export function setStudioPrefill(text: string | undefined): void {
  try { if (text) sessionStorage.setItem(KEY, text); else sessionStorage.removeItem(KEY); } catch { /* the Studio opens with an empty box */ }
}

/** The request for this Studio's box, once. */
export function takeStudioPrefill(): string {
  try {
    const text = sessionStorage.getItem(KEY) ?? '';
    sessionStorage.removeItem(KEY);
    return text;
  } catch {
    return '';
  }
}
