// ARO 3D's photo preparation and model review: what makes a model come out right before any GPU time is spent.
//
//   check   a vision model looks at the photo: what the object is, whether people are in it, whether the whole object is in
//           view, sharp and lit, and whether the background is busy
//   decide  refuse (people or characters as the subject, no single object, cut off, blurry, too dark), clean, or use as is
//   clean   an image-editing model removes the people, other objects and the background, leaving only the object on a plain
//           studio background (the 3D engine then cuts it out cleanly)
//   verify  the vision model compares the cleaned photo with the original: same object, unchanged, complete, nobody left
//   review  after the GPU run, the vision model compares a render of the model with the photo; a poor model is made again
//
// ARO 3D never models people. A person IN the photo (a driver, a passer-by) is removed before the object is built; a photo
// whose subject IS a person or character is refused before anything is charged.
//
// All three models are RunPod Public Endpoints (hosted, paid per call, nothing to keep running), reached with the same
// RunPod key as the 3D engine: vision Kimi K2.6 (multimodal), editing Qwen Image Edit 2511 (Apache-2.0 weights, $0.02 an image).

export const VISION_MODEL_DEFAULT = 'kimi-k2.6';
export const VISION_ENDPOINT = 'moonshot-kimi';
export const EDIT_ENDPOINT_DEFAULT = 'qwen-image-edit-2511';

export interface PhotoAiDeps {
  /** https://api.runpod.ai/v2 */
  base: string;
  key: string;
  visionModel: string;
  editEndpoint: string;
  fetchImpl?: typeof fetch;
}

export function photoAiFromEnv(env: (name: string) => string | undefined, key: string, fetchImpl?: typeof fetch): PhotoAiDeps {
  return {
    base: (env('ARO_3D_PUBLIC_BASE')?.trim() || 'https://api.runpod.ai/v2').replace(/\/+$/, ''),
    key,
    visionModel: env('ARO_3D_VISION_MODEL')?.trim() || VISION_MODEL_DEFAULT,
    editEndpoint: env('ARO_3D_EDIT_ENDPOINT')?.trim() || EDIT_ENDPOINT_DEFAULT,
    fetchImpl,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// What the vision model reports

export interface PhotoReport {
  subject: string;
  subject_kind: 'object' | 'person' | 'character' | 'animal' | 'scene' | 'none';
  category: string;
  category_confident: boolean;
  people_count: number;
  people_on_or_in_subject: boolean;
  whole_subject_visible: boolean;
  subject_occluded: boolean;
  multiple_main_objects: boolean;
  background: 'plain' | 'busy';
  sharp: boolean;
  well_lit: boolean;
  subject_tone: 'light' | 'dark' | 'mixed';
  problems: string[];
}

export interface CleanCheck {
  same_object: boolean;
  shape_and_colours_kept: boolean;
  complete: boolean;
  people_visible: boolean;
  background_plain: boolean;
  problems: string[];
}

export interface ModelReview {
  score: number;
  same_object: boolean;
  missing_major_parts: boolean;
  extra_fragments: boolean;
  people_in_model: boolean;
  problems: string[];
}

const bool = (v: unknown, fallback: boolean) => (typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : fallback);
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string').map((x) => x.slice(0, 200)).slice(0, 8) : []);
const oneOf = <T extends string>(v: unknown, options: readonly T[], fallback: T): T => (options.includes(v as T) ? (v as T) : fallback);

/** The first JSON object in a model's answer (it may wrap it in prose or a code fence). */
export function firstJson(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try {
        const v = JSON.parse(text.slice(start, i + 1));
        return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** A report with safe defaults: anything the model left out counts against the photo, never for it. */
export function parseReport(v: Record<string, unknown>, categories: string[]): PhotoReport {
  return {
    subject: typeof v.subject === 'string' ? v.subject.slice(0, 120) : 'the object',
    subject_kind: oneOf(v.subject_kind, ['object', 'person', 'character', 'animal', 'scene', 'none'] as const, 'none'),
    category: typeof v.category === 'string' && categories.includes(v.category) ? v.category : 'other',
    category_confident: bool(v.category_confident, false),
    people_count: Number.isFinite(Number(v.people_count)) ? Math.max(0, Math.min(99, Math.round(Number(v.people_count)))) : 0,
    people_on_or_in_subject: bool(v.people_on_or_in_subject, false),
    whole_subject_visible: bool(v.whole_subject_visible, false),
    subject_occluded: bool(v.subject_occluded, false),
    multiple_main_objects: bool(v.multiple_main_objects, false),
    background: oneOf(v.background, ['plain', 'busy'] as const, 'busy'),
    sharp: bool(v.sharp, true),
    well_lit: bool(v.well_lit, true),
    subject_tone: oneOf(v.subject_tone, ['light', 'dark', 'mixed'] as const, 'mixed'),
    problems: strs(v.problems),
  };
}

export function parseCleanCheck(v: Record<string, unknown>): CleanCheck {
  return {
    same_object: bool(v.same_object, false),
    shape_and_colours_kept: bool(v.shape_and_colours_kept, false),
    complete: bool(v.complete, false),
    people_visible: bool(v.people_visible, true),
    background_plain: bool(v.background_plain, false),
    problems: strs(v.problems),
  };
}

export function parseReview(v: Record<string, unknown>): ModelReview {
  const score = Number(v.score);
  return {
    score: Number.isFinite(score) ? Math.max(0, Math.min(10, Math.round(score * 10) / 10)) : 0,
    same_object: bool(v.same_object, false),
    missing_major_parts: bool(v.missing_major_parts, true),
    extra_fragments: bool(v.extra_fragments, false),
    people_in_model: bool(v.people_in_model, false),
    problems: strs(v.problems),
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Decisions (pure, tested)

export type PhotoDecision =
  | { action: 'refuse'; reason: string }
  | { action: 'clean'; why: string[] }
  | { action: 'use' };

export const PEOPLE_REFUSAL =
  'ARO 3D makes objects, not people or characters, so this photo was not used and you were not charged. Send a photo of an object, such as a vehicle, furniture or a building.';

export function decide(r: PhotoReport): PhotoDecision {
  if (r.subject_kind === 'person' || r.subject_kind === 'character') return { action: 'refuse', reason: PEOPLE_REFUSAL };
  if (r.subject_kind === 'none' || r.subject_kind === 'scene') {
    return { action: 'refuse', reason: 'ARO could not find one clear object in this photo. Send a photo where one object fills most of the picture.' };
  }
  if (r.multiple_main_objects) {
    return { action: 'refuse', reason: 'This photo shows several objects. ARO 3D makes one object per photo: send a photo of just the one you want.' };
  }
  if (!r.whole_subject_visible) {
    return { action: 'refuse', reason: `Part of the ${r.subject} is cut off at the edge of the photo. Step back so the whole object is in view, then try again.` };
  }
  if (!r.sharp) return { action: 'refuse', reason: 'The photo is too blurry for a good model. Hold the camera steady and try again.' };
  if (!r.well_lit) return { action: 'refuse', reason: 'The photo is too dark for a good model. Take it in daylight or better light and try again.' };
  const why: string[] = [];
  if (r.people_count > 0) why.push(r.people_count === 1 ? 'a person' : `${r.people_count} people`);
  if (r.background === 'busy') why.push('the background');
  if (r.subject_occluded && r.people_count === 0) why.push('things in front of it');
  return why.length ? { action: 'clean', why } : { action: 'use' };
}

/** After the clean-up: use the cleaned photo, fall back to the original, or refuse. */
export function decideClean(c: CleanCheck, original: PhotoReport): { use: 'clean' | 'original' } | { refuse: string } {
  const good = c.same_object && c.shape_and_colours_kept && c.complete && !c.people_visible;
  if (good) return { use: 'clean' };
  // People must never reach the 3D engine; a busy background alone is something the engine can still cut out.
  if (original.people_count > 0 || c.people_visible) {
    return {
      refuse: `ARO could not cleanly remove the people from this photo, and ARO 3D never models people, so you were not charged. Take a photo of the ${original.subject} with nobody in or around it.`,
    };
  }
  return { use: 'original' };
}

export type ReviewVerdict = 'great' | 'good' | 'poor';

export function verdictOf(r: ModelReview): ReviewVerdict {
  if (!r.same_object || r.people_in_model || r.score < 4 || (r.missing_major_parts && r.score < 6)) return 'poor';
  return r.score >= 8 ? 'great' : 'good';
}

/** The plain background that contrasts with the object, so the 3D engine separates them cleanly. */
export function backdropFor(tone: PhotoReport['subject_tone']): string {
  return tone === 'light' ? 'dark charcoal grey' : 'pure white';
}

// ---------------------------------------------------------------------------------------------------------------------
// Image sizes (read from the file header; nothing is decoded)

export function imageSize(b: Uint8Array): { width: number; height: number } | null {
  const u32 = (o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  if (b.length > 24 && b[0] === 0x89 && b[1] === 0x50) return { width: u32(16), height: u32(20) };
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1];
      const len = (b[i + 2] << 8) | b[i + 3];
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        return { height: (b[i + 5] << 8) | b[i + 6], width: (b[i + 7] << 8) | b[i + 8] };
      }
      i += 2 + len;
    }
    return null;
  }
  if (b.length > 30 && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP') {
    const kind = String.fromCharCode(...b.subarray(12, 16));
    if (kind === 'VP8X') return { width: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), height: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    if (kind === 'VP8 ') return { width: (b[26] | (b[27] << 8)) & 0x3fff, height: (b[28] | (b[29] << 8)) & 0x3fff };
    if (kind === 'VP8L') {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
    }
  }
  return null;
}

/** The editing model's output sizes; the one closest to the photo's shape keeps the object's proportions. */
export const EDIT_SIZES = ['1280*1280', '1024*1024', '1024*1280', '1280*1024', '1280*1536', '1536*1080'] as const;

export function editSizeFor(size: { width: number; height: number } | null): string {
  if (!size || !size.width || !size.height) return '1280*1280';
  const want = Math.log(size.width / size.height);
  let best: string = EDIT_SIZES[0];
  let bestGap = Infinity;
  for (const s of EDIT_SIZES) {
    const [w, h] = s.split('*').map(Number);
    const gap = Math.abs(Math.log(w / h) - want);
    if (gap < bestGap - 1e-9) {
      best = s;
      bestGap = gap;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------------------------------------------------
// Prompts

export function checkPrompt(categories: Record<string, string>): string {
  return [
    'You check photos before ARO 3D turns them into a 3D model of ONE object. Look carefully and answer with ONE JSON object only, no other text:',
    '{',
    '  "subject": "short name of the main object, with colour, e.g. \\"yellow auto-rickshaw (keke)\\"",',
    '  "subject_kind": "object" | "person" | "character" | "animal" | "scene" | "none",',
    `  "category": one of ${JSON.stringify(Object.keys(categories))},`,
    '  "category_confident": true | false,',
    '  "people_count": number of people visible anywhere in the photo (including inside vehicles, far away, partly visible),',
    '  "people_on_or_in_subject": true if any person sits in, stands on or touches the main object,',
    '  "whole_subject_visible": true only if the ENTIRE main object is inside the frame (no part cut off by the photo edge),',
    '  "subject_occluded": true if people or other things cover part of the main object,',
    '  "multiple_main_objects": true if two or more objects compete to be the main subject,',
    '  "background": "plain" (one flat colour or a clean studio backdrop) | "busy" (anything else: street, room, other objects, signs),',
    '  "sharp": true unless the photo is clearly blurry,',
    '  "well_lit": true unless the photo is too dark to see the object\'s details,',
    '  "subject_tone": "light" | "dark" | "mixed" (the object\'s overall brightness),',
    '  "problems": ["short notes about anything that would make a 3D model worse"]',
    '}',
    'subject_kind is "person" when the main subject is a human (a portrait, a selfie, a full-body photo), and "character" for a toy figure, statue, mascot, cartoon or game character. A vehicle with a driver is an "object" with people_count > 0.',
  ].join('\n');
}

export function cleanPrompt(subject: string, tone: PhotoReport['subject_tone']): string {
  return [
    `Remove every person, every other object and the whole background. Keep only the ${subject}, complete and exactly as it is:`,
    'the same shape, proportions, colours, markings, text and viewing angle.',
    `Where people or things were covering the ${subject}, show its own parts there naturally (for example empty seats or plain panels).`,
    `Place it on a perfectly plain, flat, uniform ${backdropFor(tone)} background with even lighting and no text.`,
    `The ${subject} floats in empty space: no ground, no floor, no contact shadow, no cast shadow and no reflection under or around it;`,
    'the background under and between the wheels or base is exactly the same flat colour as everywhere else.',
  ].join(' ');
}

export const CLEAN_CHECK_PROMPT = [
  'Image 1 is a photo. Image 2 is the same photo after an edit that should keep ONLY the main object on a plain background.',
  'Answer with ONE JSON object only, no other text:',
  '{',
  '  "same_object": true if image 2 shows the same object as image 1 (same model and type, not a different one),',
  '  "shape_and_colours_kept": true if its shape, proportions, colours and markings are kept (small fixes where people were removed are fine),',
  '  "complete": true if the whole object is in image 2 (nothing missing or cut off),',
  '  "people_visible": true if any person or part of a person is still visible in image 2,',
  '  "background_plain": true if the background of image 2 is one plain, flat colour,',
  '  "problems": ["short notes"]',
  '}',
].join('\n');

export const REVIEW_PROMPT = [
  'Image 1 is a photo of an object. Image 2 is a render of a 3D model made from that photo (lighting and the camera angle may differ,',
  'and sides hidden in the photo are filled in by the model). Judge the 3D model. Answer with ONE JSON object only, no other text:',
  '{',
  '  "score": 0-10 (10 = clearly the same object with the right overall shape, proportions, colours and main parts; 5 = recognisable but clearly wrong in places; 0 = not the object),',
  '  "same_object": true if a person would recognise the model as the object in the photo,',
  '  "missing_major_parts": true if a large part (a wheel, the roof, a side, a leg) is missing or collapsed,',
  '  "extra_fragments": true if there are stray blobs, floating pieces or parts of the background in the model,',
  '  "people_in_model": true if any person or body part is part of the model,',
  '  "problems": ["short notes"]',
  '}',
].join('\n');

// ---------------------------------------------------------------------------------------------------------------------
// Calls

/** A photo inlined for the vision model (RunPod's vision route does not fetch image links). */
export function dataUrl(bytes: Uint8Array, mime: string): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${mime};base64,${btoa(s)}`;
}

/** Calls the vision model with images (data URLs). `think` lets it reason first: slower and dearer, but more careful. */
export async function vision(
  deps: PhotoAiDeps, system: string, images: string[], timeoutMs: number, think = true, userText?: string,
): Promise<{ json: Record<string, unknown>; cost: number }> {
  const res = await (deps.fetchImpl ?? fetch)(`${deps.base}/${VISION_ENDPOINT}/openai/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${deps.key}` },
    body: JSON.stringify({
      model: deps.visionModel,
      temperature: think ? 1 : 0.6,
      max_tokens: think ? 8000 : 1200,
      ...(think ? {} : { thinking: { type: 'disabled' } }),
      messages: [
        { role: 'system', content: system },
        {
          role: 'user',
          content: [
            ...images.map((url) => ({ type: 'image_url', image_url: { url } })),
            { type: 'text', text: userText ? `${userText}\n\nAnswer with the JSON object only.` : 'Answer with the JSON object only.' },
          ],
        },
      ],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`The photo check failed (${res.status}): ${text.slice(0, 200)}`);
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('The photo check returned an unreadable answer.');
  }
  const content = data?.choices?.[0]?.message?.content;
  const answer = typeof content === 'string' ? content : Array.isArray(content) ? content.map((c: any) => c?.text ?? '').join('') : '';
  const json = firstJson(answer);
  if (!json) throw new Error('The photo check did not give a clear answer.');
  return { json, cost: Number(data?.cost) || 0 };
}

export async function checkPhoto(deps: PhotoAiDeps, photo: string, categories: Record<string, string>, timeoutMs = 120_000, think = true) {
  const { json, cost } = await vision(deps, checkPrompt(categories), [photo], timeoutMs, think);
  return { report: parseReport(json, Object.keys(categories)), cost };
}

export async function checkCleaned(deps: PhotoAiDeps, original: string, cleaned: string, timeoutMs = 120_000, think = true) {
  const { json, cost } = await vision(deps, CLEAN_CHECK_PROMPT, [original, cleaned], timeoutMs, think);
  return { check: parseCleanCheck(json), cost };
}

export async function reviewModel(deps: PhotoAiDeps, photo: string, render: string, timeoutMs = 120_000, think = true) {
  const { json, cost } = await vision(deps, REVIEW_PROMPT, [photo, render], timeoutMs, think);
  const review = parseReview(json);
  return { review, verdict: verdictOf(review), cost };
}

/** Starts the clean-up edit; returns the editing job's id (polled with editStatus). */
export async function startEdit(deps: PhotoAiDeps, photoUrl: string, prompt: string, size: string): Promise<string> {
  const res = await (deps.fetchImpl ?? fetch)(`${deps.base}/${deps.editEndpoint}/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${deps.key}` },
    body: JSON.stringify({ input: { prompt, images: [photoUrl], size, seed: 7, output_format: 'png' } }),
    signal: AbortSignal.timeout(30_000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok || typeof data?.id !== 'string') throw new Error(`The photo clean-up could not start (${res.status}).`);
  return data.id;
}

export type EditStatus = { state: 'working' } | { state: 'done'; url: string; cost: number } | { state: 'failed'; message: string };

export async function editStatus(deps: PhotoAiDeps, id: string): Promise<EditStatus> {
  const res = await (deps.fetchImpl ?? fetch)(`${deps.base}/${deps.editEndpoint}/status/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${deps.key}` },
    signal: AbortSignal.timeout(20_000),
  });
  if (res.status === 404) return { state: 'failed', message: 'The photo clean-up expired.' };
  if (!res.ok) return { state: 'working' };
  const data = await res.json().catch(() => null);
  const status = String(data?.status ?? '');
  if (status === 'COMPLETED') {
    const out = data.output;
    const url = typeof out?.result === 'string' ? out.result : typeof out?.image_url === 'string' ? out.image_url : Array.isArray(out?.result) ? out.result[0] : null;
    return typeof url === 'string' && /^https:\/\//.test(url)
      ? { state: 'done', url, cost: Number(out?.cost) || 0 }
      : { state: 'failed', message: 'The photo clean-up returned no image.' };
  }
  if (['FAILED', 'CANCELLED', 'TIMED_OUT'].includes(status)) return { state: 'failed', message: String(data?.error ?? 'The photo clean-up failed.').slice(0, 200) };
  return { state: 'working' };
}

/** Downloads the cleaned image (a short-lived RunPod link) so ARO keeps its own copy. */
export async function fetchImage(url: string, fetchImpl: typeof fetch = fetch, maxBytes = 12_000_000): Promise<Uint8Array> {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`The cleaned photo could not be downloaded (${res.status}).`);
  const body = new Uint8Array(await res.arrayBuffer());
  if (body.length > maxBytes) throw new Error('The cleaned photo is too large.');
  return body;
}
