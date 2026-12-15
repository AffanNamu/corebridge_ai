// ARO Clips 1.0: a long video the user uploaded becomes vertical shorts (docs/ARO_CLIPS.md).
//
// This file holds the parts that need no network: the settings and their limits, the scan windows, the merged scan,
// the sentences, the highlight picker's prompt and the checks on its answer, and a picker that works without a model.
// The sandbox does the video work (infra/sandbox/handler.py, modes clips_scan and clips_cut); the engine
// (aro-jobs/clips_engine.ts) runs the steps.

import type { ClipFaces, ClipScan, ClipWord } from './sandbox.ts';

export const CLIPS_ENGINE = 'video.clips';
export const CLIP_ENGINE = 'video.clip';
export const CLIPS_LABEL = 'ARO Clips 1.0';
/** One scan reads this much of the video (the sandbox allows 300 s); windows overlap so no word is cut in two. */
export const SCAN_WINDOW_S = 240;
export const SCAN_OVERLAP_S = 4;
export const SCAN_CONCURRENCY = 3;
export const SCAN_TIMEOUT_S = 480;
export const CUT_TIMEOUT_S = 420;
export const MAX_SOURCE_MINUTES = 60;
export const MIN_CLIPS = 1;
export const MAX_CLIPS = 4;  // a plan has at most 5 steps: the scan and 4 shorts
export const DEFAULT_CLIPS = 3;
export const MIN_CLIP_SECONDS = 15;
export const MAX_CLIP_SECONDS = 60;
export const DEFAULT_CLIP_SECONDS = 30;
/** Credits: finding the moments (one scan of the whole video and one model call), then each short. */
export const CLIPS_SCAN_CREDITS = 20;
export const CLIP_CREDITS = 5;

export interface ClipsSettings {
  count: number;
  seconds: number;
  captions: boolean;
  /** An ISO 639-1 code when the user named the spoken language; empty lets Whisper find it. */
  language: string;
  /** What the user is after ("the funny parts", "tips about money"); steers the picks. */
  brief: string;
}

export function clipsSettings(input: Record<string, any>): ClipsSettings {
  const n = (v: unknown, d: number) => (Number.isFinite(Number(v)) ? Number(v) : d);
  return {
    count: Math.round(Math.min(MAX_CLIPS, Math.max(MIN_CLIPS, n(input.count, DEFAULT_CLIPS)))),
    seconds: Math.round(Math.min(MAX_CLIP_SECONDS, Math.max(MIN_CLIP_SECONDS, n(input.seconds, DEFAULT_CLIP_SECONDS)))),
    captions: input.captions !== false,
    language: typeof input.language === 'string' && /^[a-z]{2,3}$/.test(input.language) ? input.language : '',
    brief: typeof input.brief === 'string' ? input.brief.trim().slice(0, 500) : '',
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** null when the input is fine, else a reason for the user. Shared by both engines. */
export function validateClips(input: Record<string, any>, each = false): string | null {
  const from = Array.isArray(input.from_assets) ? input.from_assets : [];
  if (from.length !== 1 || !UUID.test(String(from[0]))) return 'Choose one video from your Library.';
  if (!UUID.test(String(input.key ?? ''))) return 'This clip request is missing its key. Start it again.';
  if (each && !(Number.isInteger(input.index) && input.index >= 0 && input.index < MAX_CLIPS)) return 'Unknown clip.';
  if (input.count !== undefined && !(Number(input.count) >= MIN_CLIPS && Number(input.count) <= MAX_CLIPS)) {
    return `Make ${MIN_CLIPS} to ${MAX_CLIPS} clips at a time.`;
  }
  if (input.seconds !== undefined && !(Number(input.seconds) >= MIN_CLIP_SECONDS && Number(input.seconds) <= MAX_CLIP_SECONDS)) {
    return `A clip is ${MIN_CLIP_SECONDS} to ${MAX_CLIP_SECONDS} seconds long.`;
  }
  if (input.language !== undefined && input.language !== '' && !/^[a-z]{2,3}$/.test(String(input.language))) return 'The language must be a code like en, ha or fr.';
  if (input.brief !== undefined && (typeof input.brief !== 'string' || input.brief.length > 500)) return 'Keep the request under 500 characters.';
  if (input.captions !== undefined && typeof input.captions !== 'boolean') return 'captions must be true or false.';
  return null;
}

/** Where a clip request keeps what it found (the merged scan and the picks), in the user's own folder. */
export const clipsPaths = (userId: string, key: string) => ({
  analysis: `${userId}/clips/${key}/analysis.json`,
  clip: (i: number) => `${userId}/videos/clips-${key}-${i + 1}.mp4`,
  poster: (i: number) => `${userId}/videos/clips-${key}-${i + 1}.jpg`,
});

/** The scan windows for a video of `seconds`: [start, length] pairs that overlap a little. */
export function scanWindows(seconds: number): [number, number][] {
  const out: [number, number][] = [];
  for (let start = 0; start < seconds - 0.5; start += SCAN_WINDOW_S) {
    out.push([start, Math.min(SCAN_WINDOW_S + SCAN_OVERLAP_S, seconds - start)]);
  }
  return out.length ? out : [[0, Math.max(1, seconds)]];
}

export interface MergedScan {
  seconds: number;
  width: number;
  height: number;
  language: string | null;
  words: ClipWord[];
  cuts: number[];
  faces: ClipFaces;
  /** Loudness per second over the whole video (dBFS). */
  loudness: number[];
}

/**
 * The windows put back together. Each window keeps what starts inside its own span (the overlap is only there so a
 * word on the edge is heard whole); the language is the one most windows heard, weighted by how many words they heard.
 */
export function mergeScans(scans: ClipScan[], seconds: number): MergedScan {
  const sorted = [...scans].sort((a, b) => a.start - b.start);
  const words: ClipWord[] = [];
  const cuts: number[] = [];
  const faces: ClipFaces = [];
  const loudness: number[] = [];
  const votes = new Map<string, number>();
  sorted.forEach((s, i) => {
    const until = i + 1 < sorted.length ? sorted[i + 1].start : Infinity;
    const lastWord = words.length ? words[words.length - 1][1] : -1;
    for (const w of s.words) if (w[1] < until && w[1] > lastWord) words.push(w);
    for (const c of s.cuts) if (c < until && (!cuts.length || c - cuts[cuts.length - 1] > 0.2)) cuts.push(c);
    for (const f of s.faces) if (f[0] < until) faces.push(f);
    const keep = Math.max(0, Math.min(s.loudness.length, Math.round((Math.min(until, s.end) - s.start))));
    for (let k = 0; k < keep; k++) loudness[Math.floor(s.start) + k] = s.loudness[k];
    if (s.language) votes.set(s.language, (votes.get(s.language) ?? 0) + s.words.length + 1);
  });
  const src = sorted[0]?.source;
  const language = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return {
    seconds, width: src?.width ?? 0, height: src?.height ?? 0, language, words, cuts, faces,
    loudness: Array.from({ length: Math.ceil(seconds) }, (_, k) => (Number.isFinite(loudness[k]) ? loudness[k] : -90)),
  };
}

export interface Sentence {
  start: number;
  end: number;
  text: string;
  /** Index of its first word in the merged words. */
  first: number;
  last: number;
}

const NO_SPACE = new Set(['zh', 'ja', 'th', 'lo', 'km', 'my', 'yue', 'bo']);
const ENDS = /[.!?。！？]["'”’)]?$/;

/** Words into sentences: a sentence ends at . ! ? or at a pause of more than 1.2 s, and is never longer than 25 s. */
export function sentences(words: ClipWord[], language: string | null = null): Sentence[] {
  const out: Sentence[] = [];
  const joiner = language && NO_SPACE.has(language) ? '' : ' ';
  let first = 0;
  for (let i = 0; i < words.length; i++) {
    const next = words[i + 1];
    const end = !next || ENDS.test(words[i][0]) || next[1] - words[i][2] > 1.2 || words[i][2] - words[first][1] > 25;
    if (end) {
      out.push({ start: words[first][1], end: words[i][2], first, last: i, text: words.slice(first, i + 1).map((w) => w[0]).join(joiner).trim() });
      first = i + 1;
    }
  }
  return out;
}

export interface ClipPick {
  start: number;
  end: number;
  title: string;
  /** Why this part makes a good short (shown to the user). */
  why: string;
  /** How sure ARO is that it stands on its own, 0..1. */
  score: number;
  /** Which picker chose it. */
  by: 'aro' | 'rules';
}

/** The length a pick may have around the target. */
export const clipBounds = (target: number) => ({ min: Math.max(8, Math.round(target * 0.5)), max: Math.min(90, Math.round(target * 1.6)) });

const HOOK = /\b(secret|mistake|never|always|stop|why|how to|how i|the truth|nobody|everyone|biggest|best|worst|first|only|actually|important|lesson|tip|trick|warning|wrong|money|free|simple|easy|story|imagine|listen|look|here's|here is)\b|\?|\d/i;
const FILLER = /^(um+|uh+|so|and|but|okay|ok|yeah|like|you know)[,.]?$/i;

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/** No model, or the model's answer was unusable: rules that find dense, lively parts that start with a hook. */
export function rulePicks(scan: MergedScan, sents: Sentence[], count: number, target: number): ClipPick[] {
  const { min, max } = clipBounds(target);
  const loudAt = (a: number, b: number) => {
    const xs = scan.loudness.slice(Math.floor(a), Math.max(Math.floor(a) + 1, Math.ceil(b))).filter((x) => x > -80);
    return xs.length ? xs.reduce((p, x) => p + x, 0) / xs.length : -90;
  };
  const sortedLoud = scan.loudness.filter((x) => x > -80).sort((a, b) => a - b);
  const median = sortedLoud.length ? sortedLoud[Math.floor(sortedLoud.length / 2)] : -30;
  const candidates: ClipPick[] = [];
  if (sents.length >= 3) {
    for (let i = 0; i < sents.length; i++) {
      if (FILLER.test(sents[i].text)) continue;
      for (let j = i; j < sents.length && sents[j].end - sents[i].start <= max; j++) {
        const a = sents[i].start, b = sents[j].end;
        if (b - a < min) continue;
        const words = sents[j].last - sents[i].first + 1;
        const density = Math.min(1, words / (b - a) / 3);           // about 3 words a second is lively speech
        const hook = HOOK.test(sents[i].text) ? 1 : 0;
        const payoff = /[.!]$/.test(sents[j].text) ? 1 : 0.5;
        const fit = 1 - Math.min(1, Math.abs(b - a - target) / target);
        const energy = Math.max(0, Math.min(1, (loudAt(a, b) - median + 6) / 12));
        const score = 0.3 * density + 0.25 * hook + 0.15 * payoff + 0.15 * fit + 0.15 * energy;
        candidates.push({ start: a, end: b, title: titleFrom(sents[i].text), why: hook ? 'Opens with a hook and finishes its point.' : 'A lively, complete stretch of talk.', score: round(score, 3), by: 'rules' });
      }
    }
  } else {
    // Little or no speech (music, sport, a vlog with no talking): the most energetic stretches, cut at shot changes.
    const step = Math.max(2, Math.round(target / 3));
    for (let a = 0; a + min <= scan.seconds; a += step) {
      const startCut = scan.cuts.filter((c) => c >= a - step / 2 && c <= a + step / 2)[0] ?? a;
      const b = Math.min(scan.seconds, startCut + target);
      if (b - startCut < min) continue;
      const shots = scan.cuts.filter((c) => c > startCut && c < b).length;
      const energy = Math.max(0, Math.min(1, (loudAt(startCut, b) - median + 6) / 12));
      candidates.push({ start: round(startCut, 2), end: round(b, 2), title: `Highlight at ${clock(startCut)}`, why: 'One of the liveliest parts of the video.',
        score: round(0.6 * energy + 0.4 * Math.min(1, shots / (target / 4)), 3), by: 'rules' });
    }
  }
  return choose(candidates, count);
}

/** The best picks that don't overlap (1 s apart at least), best first. */
function choose(candidates: ClipPick[], count: number, taken: ClipPick[] = []): ClipPick[] {
  const out = [...taken];
  for (const c of [...candidates].sort((x, y) => y.score - x.score)) {
    if (out.length >= count) break;
    if (out.every((p) => c.end + 1 <= p.start || c.start >= p.end + 1)) out.push(c);
  }
  return out;
}

const round = (x: number, d = 2) => Math.round(x * 10 ** d) / 10 ** d;

function titleFrom(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 60 ? `${t.slice(0, 57).replace(/\s+\S*$/, '')}…` : t;
}

export const PICK_SYSTEM = `You are ARO Clips, a short-form video editor. You read the transcript of a long video and choose the parts that work best as vertical shorts (TikTok, Reels, YouTube Shorts, WhatsApp Status).

A good short:
- starts on a strong first line (a question, a bold claim, a surprising fact or the start of a story), never mid-thought;
- makes one complete point and ends when that point lands;
- makes sense to someone who has not seen the rest of the video;
- is not an intro, a sponsor message, a "like and subscribe" request or small talk.

Answer with JSON only, in this shape:
{"clips":[{"first":12,"last":19,"title":"...","why":"...","score":0.8}]}
"first" and "last" are sentence numbers from the transcript (inclusive). "title" is a short caption for the post in the language of the video (at most 60 characters, no hashtags, no emojis). "why" says in one plain sentence why it works. "score" is 0 to 1. List the best first. Never invent words that are not in the transcript.`;

/** The transcript as numbered sentences with times, and what to choose. Long transcripts are cut to fit the model. */
export function pickPrompt(sents: Sentence[], count: number, target: number, brief: string, language: string | null): string {
  const { min, max } = clipBounds(target);
  const lines: string[] = [];
  let size = 0;
  for (let i = 0; i < sents.length; i++) {
    const line = `[${i}] ${clock(sents[i].start)}-${clock(sents[i].end)} ${sents[i].text}`;
    size += line.length + 1;
    if (size > 60_000) {
      lines.push(`(transcript cut here: ${sents.length - i} more sentences)`);
      break;
    }
    lines.push(line);
  }
  return [
    `Choose ${count} part${count > 1 ? 's' : ''}, each ${min} to ${max} seconds long (about ${target} seconds is best). Parts must not overlap.`,
    ...(brief ? [`The user asked for: ${brief}`] : []),
    ...(language ? [`Spoken language: ${language}.`] : []),
    '',
    'Transcript:',
    ...lines,
  ].join('\n');
}

/**
 * The model's answer, checked: sentence numbers that exist, lengths stretched or trimmed (by whole sentences) into the
 * allowed range, overlaps dropped. Missing picks are filled by the rules. Never throws.
 */
export function readPicks(text: string, sents: Sentence[], count: number, target: number, fallback: ClipPick[]): ClipPick[] {
  const { min, max } = clipBounds(target);
  let raw: any[] = [];
  try {
    const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
    raw = Array.isArray(JSON.parse(json)?.clips) ? JSON.parse(json).clips : [];
  } catch {
    raw = [];
  }
  const picks: ClipPick[] = [];
  for (const r of raw.slice(0, count * 2)) {
    let a = Number(r?.first), b = Number(r?.last);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < a || b >= sents.length) continue;
    while (sents[b].end - sents[a].start > max && b > a) b--;
    while (sents[b].end - sents[a].start < min && b + 1 < sents.length && sents[b + 1].end - sents[a].start <= max) b++;
    while (sents[b].end - sents[a].start < min && a > 0 && sents[b].end - sents[a - 1].start <= max) a--;
    const start = sents[a].start, end = sents[b].end;
    if (end - start < min || end - start > max) continue;
    const title = typeof r?.title === 'string' && r.title.trim() ? titleFrom(r.title.replace(/#\S+/g, '')) : titleFrom(sents[a].text);
    const why = typeof r?.why === 'string' ? r.why.trim().slice(0, 200) : '';
    const score = Number.isFinite(Number(r?.score)) ? Math.max(0, Math.min(1, Number(r.score))) : 0.5;
    if (picks.every((p) => end + 1 <= p.start || start >= p.end + 1)) picks.push({ start, end, title, why, score: round(score, 2), by: 'aro' });
    if (picks.length >= count) break;
  }
  return choose(fallback, count, picks);
}

/** The scan's words, shot changes and faces inside one pick (what the cut needs), to keep the sandbox request small. */
export function slice(scan: MergedScan, pick: { start: number; end: number }) {
  const inside = (t: number) => t >= pick.start - 0.5 && t <= pick.end + 0.5;
  return {
    words: scan.words.filter((w) => inside(w[1])).map((w) => [w[0], w[1], w[2]] as ClipWord),
    cuts: scan.cuts.filter(inside),
    faces: scan.faces.filter((f) => inside(f[0])),
  };
}

/** A transcript the user can read (saved with the picks): the picks first, then every sentence with its time. */
export function transcriptMarkdown(title: string, scan: MergedScan, sents: Sentence[], picks: ClipPick[]): string {
  return [
    `# ${title}`,
    '',
    `${clock(scan.seconds)} long${scan.language ? `, spoken language: ${scan.language}` : ''}. ARO Clips chose ${picks.length} part${picks.length === 1 ? '' : 's'}:`,
    '',
    ...picks.map((p, i) => `${i + 1}. **${p.title}** (${clock(p.start)}-${clock(p.end)}, ${Math.round(p.end - p.start)} s)${p.why ? `: ${p.why}` : ''}`),
    '',
    '## Transcript',
    '',
    ...(sents.length ? sents.map((s) => `**${clock(s.start)}** ${s.text}`) : ['No speech was heard in this video.']),
  ].join('\n');
}

/**
 * The plan for "make shorts from this video": one job that finds the moments, then one job per short, each after the
 * first. `asset` is the Library item (aro_asset_get); `key` names the folder the jobs share. Returns a reason for the
 * user when the item can't be cut.
 */
export function clipsPlan(asset: Record<string, any> | null, input: Record<string, any>, key: string) {
  if (!asset) return 'Video not found.';
  if (asset.kind !== 'video' || !asset.has_file || !/^video\//.test(String(asset.mime ?? ''))) return 'Choose a video file from your Library.';
  if (asset.source === 'job' && String(asset.meta?.engine ?? '') === CLIPS_LABEL) return 'That is already a clip. Choose the original video.';
  const settings = clipsSettings(input);
  const shared = {
    from_assets: [asset.id], key, count: settings.count, seconds: settings.seconds, captions: settings.captions,
    ...(settings.language ? { language: settings.language } : {}), ...(settings.brief ? { brief: settings.brief } : {}),
  };
  const problem = validateClips(shared);
  if (problem) return problem;
  const name = String(asset.title || 'your video').slice(0, 80);
  const credits = CLIPS_SCAN_CREDITS + settings.count * CLIP_CREDITS;
  return {
    title: `Clips: ${name}`,
    summary: `ARO Clips listens to the whole video, picks the ${settings.count === 1 ? 'best moment' : `${settings.count} best moments`} ` +
      `(about ${settings.seconds} seconds each) and turns ${settings.count === 1 ? 'it' : 'each'} into a vertical 9:16 short` +
      `${settings.captions ? ' with word-by-word captions' : ''}, framed on the faces, with the sound evened out. ` +
      'The transcript and the shorts go to your Library.',
    notes: [
      `${credits} credits: ${CLIPS_SCAN_CREDITS} to find the moments and ${CLIP_CREDITS} for each short. A short that can't be made costs nothing.`,
      `Videos up to ${MAX_SOURCE_MINUTES} minutes. A 10-minute video takes about 5 minutes.`,
      'Speech is recognised in about 99 languages; it is most accurate in widely spoken ones, so check the captions before you post.',
    ],
    credits,
    jobs: [
      { engine: CLIPS_ENGINE, title: 'Find the best moments', input: shared },
      ...Array.from({ length: settings.count }, (_, i) => ({
        engine: CLIP_ENGINE, title: settings.count > 1 ? `Short ${i + 1} of ${settings.count}` : 'Make the short',
        input: { ...shared, index: i }, depends_on: [0],
      })),
    ],
  };
}

// ---------------------------------------------------------------- chat
// "Make 3 shorts from my podcast": chat offers a plan for the user's newest uploaded video. The plan waits for the
// user's approval (it costs credits and the video may not be the one they meant), unlike free work that starts at once.

const SHORT_WORDS = /\b(shorts|short[- ]form|clips|reels|tik ?toks|highlights|vertical (videos?|cuts?|clips?)|a short|one short|a clip|one clip|a reel)\b/i;
const OWN_VIDEO_WORDS = String.raw`(my|our|this|that|the)\s+(\w+\s+){0,2}?(videos?|podcasts?|streams?|livestreams?|live streams?|interviews?|webinars?|` +
  String.raw`lectures?|talks?|recordings?|vods?|footage|episodes?|sermons?|vlogs?|speech(es)?|keynotes?|classes?|lessons?)\b`;
/** "…from my podcast", "…out of this lecture": the shorts come from the user's own video. */
const FROM_OWN = new RegExp(String.raw`\b(from|out of|of|in|using)\s+` + OWN_VIDEO_WORDS, 'i');
/** "cut my livestream into TikToks", "turn my interview video into reels". */
const INTO = new RegExp(String.raw`\b(cut|clip|chop|turn|repurpose|split|break)\s+(up\s+)?` + OWN_VIDEO_WORDS + String.raw`.{0,40}\binto\b`, 'i');
const CLIP_VERB = /\b(make|create|cut|clip|turn|chop|repurpose|split|get|give me|pull|find|extract|generate)\b/i;
const QUESTION = /^\s*(how|why|what|when|where|which|who|is|are|does|explain|tell me about)\b/i;
const NUMBER_WORDS: Record<string, number> = { one: 1, a: 1, an: 1, single: 1, two: 2, couple: 2, three: 3, few: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, several: 3 };

/** ARO Clips is offered when the sandbox is set up and ARO_CLIPS is on (off until the sandbox image has the models). */
export function clipsEnabled(env: (name: string) => string | undefined): boolean {
  return /^(on|true|1|yes)$/i.test(env('ARO_CLIPS')?.trim() ?? '') && !!env('SANDBOX_URL')?.trim();
}

/** True when the message asks for shorts cut from a video of the user's (ai-router then looks up their videos). */
export function wantsClips(text: string): boolean {
  const t = text.trim();
  return t.length >= 10 && t.length <= 2_000 && !QUESTION.test(t) && SHORT_WORDS.test(t) && (INTO.test(t) || (FROM_OWN.test(t) && CLIP_VERB.test(t)));
}

/** The settings a chat message names: "3 shorts", "60-second clips", "without captions", "about money". */
export function clipsFromText(text: string): Record<string, any> {
  const t = text.toLowerCase();
  const out: Record<string, any> = {};
  const count = t.match(/\b(\d{1,2}|one|a|an|single|two|couple|three|few|four|five|six|seven|eight|nine|ten|several)\s+(of\s+)?(\w+[- ]){0,2}(shorts?|clips?|reels?|tik ?toks?|highlights?|vertical)\b/);
  if (count) {
    const n = /^\d+$/.test(count[1]) ? Number(count[1]) : NUMBER_WORDS[count[1]];
    if (n) out.count = Math.min(MAX_CLIPS, Math.max(MIN_CLIPS, n));
  }
  const secs = t.match(/\b(\d{1,3})\s*(-|\s)?\s*(s|sec|secs|seconds?)\b/);
  const mins = t.match(/\b(\d|one|a|an)\s*(-|\s)?\s*(min|mins|minutes?)\b/);
  if (secs) out.seconds = Number(secs[1]);
  else if (mins) out.seconds = 60 * (/^\d$/.test(mins[1]) ? Number(mins[1]) : 1);
  if (out.seconds !== undefined) out.seconds = Math.min(MAX_CLIP_SECONDS, Math.max(MIN_CLIP_SECONDS, out.seconds));
  if (/\b(no|without)\s+(captions?|subtitles?|subs|text)\b/.test(t)) out.captions = false;
  out.brief = text.trim().slice(0, 500);
  return out;
}

export interface ClipsProposal {
  title: string;
  summary: string;
  notes: string[];
  credits: number;
  jobs: { engine: string; title: string; input: Record<string, unknown>; depends_on?: number[] }[];
  intro: string;
}

/**
 * The chat answer to a clips request: a plan for the newest video the user uploaded, or a reply saying how to add one.
 * `videos` is aro_asset_list for kind video, newest first.
 */
export function proposeClips(text: string, videos: Record<string, any>[], key: string): ClipsProposal | { reply: string } {
  // Only videos the user brought: ARO's own videos (films, animations, earlier clips) are not long talks to cut.
  const uploaded = videos.filter((v) => v?.has_file && /^video\//.test(String(v.mime ?? '')) && v.source !== 'job');
  const how = 'Upload it in Video Studio, then tap **Make shorts** (videos up to 50 MB for now). ' +
    `ARO Clips picks the best moments and makes vertical 9:16 shorts with captions, ${CLIPS_SCAN_CREDITS} credits plus ${CLIP_CREDITS} per short.`;
  if (!uploaded.length) return { reply: `I can make shorts from a video you upload, but I can't find one in your Library yet. ${how}` };
  const video = uploaded[0];
  const plan = clipsPlan(video, clipsFromText(text), key);
  if (typeof plan === 'string') return { reply: `${plan} ${how}` };
  const name = String(video.title || 'your video').slice(0, 80);
  return {
    ...plan,
    notes: [
      ...plan.notes,
      ...(uploaded.length > 1 ? [`This uses your newest uploaded video, "${name}". To use another one, open it in Video Studio and tap Make shorts.`] : []),
    ],
    intro: `I'll make ${plan.jobs.length - 1 === 1 ? 'a short' : `${plan.jobs.length - 1} shorts`} from "${name}". ` +
      `Check the plan and approve it to start (${plan.credits} credits):`,
  };
}
