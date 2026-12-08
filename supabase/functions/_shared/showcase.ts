// ARO showcase films (video.showcase, docs/ARO_SHOWCASE.md): a 3D model filmed like a car advert. The sandbox finds the
// wheels and rigs them (brought in from ARO 3D Studio's automatic vehicle rigging), then films the car driving on an
// asphalt road under a real HDRI sky, or turning on a studio turntable, with three.js in headless Chromium.
//
// This file turns a request's words into the film's settings and plans the render chunks. The film is a pure function
// of time, so chunks render on different workers and are joined without re-encoding.

export const SHOWCASE_ENGINE_NAME = 'ARO Showcase 1.0';
export const SHOWCASE_LABEL = 'Made with ARO 3D';
export const SHOWCASE_STYLES = ['sunset', 'day', 'night', 'studio'] as const;
export type ShowcaseStyle = (typeof SHOWCASE_STYLES)[number];
export const SHOWCASE_ASPECTS = ['16:9', '9:16', '1:1'] as const;
export type ShowcaseAspect = (typeof SHOWCASE_ASPECTS)[number];
export type ShowcaseMotion = 'auto' | 'drive' | 'turntable';
export type ShowcaseCamera = 'track' | 'side' | 'chase' | 'cuts';
export const SHOWCASE_CAMERAS = ['track', 'side', 'chase', 'cuts'] as const;
/** Where the car drives: an open road, or a downtown avenue of glass towers with lit windows and street lamps. */
export type ShowcaseScene = 'road' | 'city';
export const MIN_SHOWCASE_SECONDS = 4;
export const MAX_SHOWCASE_SECONDS = 30;   // a music-video clip for social media; about 15 minutes to film

/** ARO's own vehicles in the sandbox image (infra/sandbox/image/Dockerfile), used when the user has no model to film. */
export const SHOWCASE_LIBRARY = {
  concept_car: {
    title: 'ARO concept car',
    credit: 'Car Concept by Eric Chadwick, (c) Darmstadt Graphics Group GmbH, CC BY 4.0, from the Khronos glTF Sample Assets',
  },
} as const;
export type ShowcaseLibraryId = keyof typeof SHOWCASE_LIBRARY;

export interface ShowcaseSettings {
  style: ShowcaseStyle;
  motion: ShowcaseMotion;
  camera: ShowcaseCamera;
  scene: ShowcaseScene;
  /** A music video: cut between shots, a little longer, the user's song underneath. */
  musicVideo: boolean;
  seconds: number;
  fps: 24 | 30;
  aspect: ShowcaseAspect;
  quality: 'standard' | 'high';
  /** Body paint as #rrggbb, or '' to keep the model's own. */
  paint: string;
  /** Driving speed in metres per second. */
  speed: number;
  title: string;
  subtitle: string;
}

const SIZES: Record<'standard' | 'high', Record<ShowcaseAspect, [number, number]>> = {
  standard: { '16:9': [1280, 720], '9:16': [720, 1280], '1:1': [960, 960] },
  high: { '16:9': [1920, 1080], '9:16': [1080, 1920], '1:1': [1440, 1440] },
};

/** Colour words people use for cars, as paint colours that read well under the HDRI light. */
export const PAINT_COLOURS: Record<string, string> = {
  red: '#b3120f', blue: '#1f4fbf', 'navy': '#14254f', black: '#0d0e10', white: '#ecece8', silver: '#b8bcc2', grey: '#5f646b',
  gray: '#5f646b', yellow: '#f2c014', orange: '#e8631c', green: '#1f7a3a', purple: '#5b2a86', gold: '#c9a13b',
  pink: '#d9467a', brown: '#5a3a22', maroon: '#5c0f14', teal: '#0f6f6f',
};
/** Car makes people name: ARO never shows a real brand's car (trade marks), it films its own concept car instead. */
export const CAR_BRANDS = String.raw`(lamborghini|lambo|ferrari|porsche|bugatti|mclaren|bentley|rolls[- ]?royce|maybach|mercedes|benz|amg|g[- ]?wagon|bmw|audi|lexus|toyota|tesla|range rover|land rover|maserati|aston martin|cadillac|escalade|corvette|camaro|mustang|dodge|nissan|honda|hyundai|kia|jaguar)`;
const VEHICLE_WORD = String.raw`(car|cars|vehicle|truck|lorry|van|bus|suv|jeep|pick-?up|sedan|coupe|supercar|sports ?car|racing car|race car|taxi|keke|tricycle|motorbike|motorcycle|model|${CAR_BRANDS})`;

const words = (t: string) => t.toLowerCase();

export function styleFromText(text: string, motion: ShowcaseMotion): ShowcaseStyle {
  const t = words(text);
  if (/\b(night|neon|midnight|after dark|dark sky|nightlife)\b/.test(t)) return 'night';
  if (/\b(studio|showroom|white background|product shot|black background|on a turntable)\b/.test(t)) return 'studio';
  if (/\b(sunset|dusk|golden hour|evening|sundown)\b/.test(t)) return 'sunset';
  if (/\b(day|daylight|daytime|sunny|morning|afternoon|bright|blue sky|clouds?)\b/.test(t)) return 'day';
  if (motion === 'turntable') return 'studio';
  return MUSIC_VIDEO.test(t) || /\b(luxury|luxurious|lavish|nightlife)\b/.test(t) ? 'night' : 'sunset';   // the city lit up
}

export function motionFromText(text: string): ShowcaseMotion {
  const t = words(text);
  if (/\b(turntable|spin(ning|s)?|rotat\w*|360|all (the )?sides|walk ?around|showroom|on display)\b/.test(t)) return 'turntable';
  if (/\b(driv\w*|road|highway|street|moving|cruis\w*|rac(e|ing)|speed\w*|motion|rolling|on the move)\b/.test(t)) return 'drive';
  return 'auto';
}

/** A music video, a visualizer or a video for a song. */
export const MUSIC_VIDEO = /\b(music video|visuali[sz]er|lyric video|video (for|to) (my|our|the|this|a) (new )?(song|track|single|beat|music)|(song|track|single|beat) video)\b/i;
/** Buildings, streets and the high life: the car drives through the city. */
const CITY = /\b(city|cities|downtown|urban|street|streets|buildings?|skyscrapers?|towers?|skyline|luxury|luxurious|rich|lavish|boulevard|avenue|lagos|dubai|new york|nyc|london|metropolis|nightlife)\b/i;

export function sceneFromText(text: string): ShowcaseScene {
  return CITY.test(text) || MUSIC_VIDEO.test(text) ? 'city' : 'road';
}

export function cameraFromText(text: string): ShowcaseCamera {
  const t = words(text);
  if (MUSIC_VIDEO.test(t) || /\b(cuts|many angles|multiple angles|different angles|several shots|cinematic edit)\b/.test(t)) return 'cuts';
  if (/\b(chase|follow\w*|from behind|behind (it|the))\b/.test(t)) return 'chase';
  if (/\b(side view|from the side|side on|side-on|alongside|profile)\b/.test(t)) return 'side';
  return 'track';
}

export function paintFromText(text: string): string {
  const t = words(text);
  const m = t.match(new RegExp(String.raw`\b(${Object.keys(PAINT_COLOURS).join('|')})\b(?:\s+(?:and\s+\w+\s+)?(?:\w+\s+){0,2})?${VEHICLE_WORD}\b`));
  return m ? PAINT_COLOURS[m[1]] : '';
}

export function secondsFromText(text: string): number | null {
  const t = words(text);
  const m = t.match(/\b(\d{1,3})\s*(?:-|\s)?\s*(s|sec|secs|second|seconds)\b/);
  if (m) return Number(m[1]);
  const min = t.match(/\b(\d{1,2}|one|two|three)\s*(?:-|\s)?\s*(min|mins|minute|minutes)\b/);
  if (min) return 60 * (({ one: 1, two: 2, three: 3 } as Record<string, number>)[min[1]] ?? Number(min[1]));
  return null;
}

export function aspectFromText(text: string): ShowcaseAspect {
  const t = words(text);
  if (/\b(vertical|portrait|tiktok|reels?|shorts|status|9:16|stories|story)\b/.test(t)) return '9:16';
  if (/\b(square|1:1|instagram post)\b/.test(t)) return '1:1';
  return '16:9';
}

/** A quoted title in the request ("call it 'Kano Motors'", "titled “Night Run”"). */
export function titleFromText(text: string): string {
  const m = text.match(/(?:title[d]?|call(?:ed)? it|name[d]?|caption(?:ed)?|saying|that says)\s*[:"'“‘]+\s*([^"'”’\n]{2,60})["'”’]/i)
    ?? text.match(/["“]([^"”\n]{2,60})["”]/);
  return m ? m[1].trim() : '';
}

/** The film's settings: what the job input says, else what the request's words say, else ARO's defaults. */
export function showcaseSettings(input: Record<string, any>, text = ''): ShowcaseSettings {
  const motion: ShowcaseMotion = ['auto', 'drive', 'turntable'].includes(input.motion) ? input.motion : motionFromText(text);
  const style: ShowcaseStyle = SHOWCASE_STYLES.includes(input.style) ? input.style : styleFromText(text, motion);
  const camera: ShowcaseCamera = SHOWCASE_CAMERAS.includes(input.camera) ? input.camera : cameraFromText(text);
  const scene: ShowcaseScene = ['road', 'city'].includes(input.scene) ? input.scene : sceneFromText(text);
  const musicVideo = input.music_video === true || MUSIC_VIDEO.test(text);
  const asked = Number(input.seconds ?? secondsFromText(text) ?? (musicVideo ? 15 : 8));
  const seconds = Math.max(MIN_SHOWCASE_SECONDS, Math.min(MAX_SHOWCASE_SECONDS, Number.isFinite(asked) ? asked : 8));
  const fps: 24 | 30 = Number(input.fps) === 30 ? 30 : 24;
  const aspect: ShowcaseAspect = SHOWCASE_ASPECTS.includes(input.aspect) ? input.aspect : aspectFromText(text);
  const quality = input.quality === 'high' || /\b(4k|1080p|full hd|high quality|best quality)\b/i.test(text) ? 'high' : 'standard';
  const paint = typeof input.paint === 'string' && /^#[0-9a-f]{6}$/i.test(input.paint) ? input.paint : paintFromText(text);
  const t = words(text);
  const speed = Number(input.speed_mps) > 0 ? Math.max(2, Math.min(40, Number(input.speed_mps)))
    : /\b(fast|racing|race|speed\w*|high speed|full speed)\b/.test(t) ? 24 : /\b(slow|slowly|gentle|cruis\w*)\b/.test(t) ? 8 : 13;
  const title = String(input.title ?? titleFromText(text)).trim().slice(0, 60);
  const subtitle = String(input.subtitle ?? '').trim().slice(0, 60);
  return { style, motion, camera, scene, musicVideo, seconds, fps, aspect, quality, paint, speed, title, subtitle };
}

export function showcaseSize(s: Pick<ShowcaseSettings, 'aspect' | 'quality'>): { width: number; height: number } {
  const [width, height] = SIZES[s.quality][s.aspect];
  return { width, height };
}

/** Sub-frames averaged into each frame (motion blur): the road and wheels of a moving car need it; a slow turntable
 *  move does not. */
export const blurFor = (motion: ShowcaseMotion) => (motion === 'turntable' ? 1 : 2);

/** Seconds of sandbox time one drawn sub-frame takes (three.js on SwiftShader, 4 vCPUs, measured on the concept car,
 *  97 parts with clear coat and glass: a 6-second 720p film of 288 passes took 392 s in all, about 1.3 s a pass with
 *  the screenshot and encoding; it grows with the pixels). */
export function secondsPerPass(width: number, height: number): number {
  return 0.4 + 0.9 * ((width * height) / (1280 * 720));
}

export const SHOWCASE_CHUNK_TIMEOUT_S = 540;
/** Rendering time planned per chunk; the rest is the worker starting, the scene loading and the upload. */
const CHUNK_RENDER_S = 380;
export const SHOWCASE_CONCURRENCY = 2;

/** Frame ranges [start, end) for the chunks, sized so each finishes well inside the sandbox's time limit. A film that
 *  takes more than two minutes to render is shared by both workers, so it is ready in about half the time. */
export function planShowcaseChunks(frames: number, perFrame: number): [number, number][] {
  let size = Math.floor(CHUNK_RENDER_S / Math.max(0.2, perFrame));
  if (frames * perFrame > 120) size = Math.min(size, Math.ceil(frames / SHOWCASE_CONCURRENCY));
  size = Math.max(12, Math.min(480, size));
  const out: [number, number][] = [];
  for (let a = 0; a < frames; a += size) out.push([a, Math.min(frames, a + size)]);
  return out;
}

/** Minutes until the film is in the Library (cold start, the wheel check, chunks two at a time, the join). */
export function estimateShowcaseMinutes(s: ShowcaseSettings): number {
  const { width, height } = showcaseSize(s);
  const frames = Math.round(s.seconds * s.fps);
  const perFrame = secondsPerPass(width, height) * blurFor(s.motion === 'turntable' ? 'turntable' : 'drive');
  const chunks = planShowcaseChunks(frames, perFrame).length;
  const seconds = 60 + 40 + (frames * perFrame + chunks * 45) / Math.min(SHOWCASE_CONCURRENCY, chunks) + 60;
  return Math.max(2, Math.ceil(seconds / 60));
}

/** A request for a video of a vehicle that ARO can film itself ("a red sports car driving at sunset"). */
export const VEHICLE_FILM = new RegExp(
  String.raw`\b${VEHICLE_WORD}\b[^.?!\n]{0,60}\b(driv\w*|cruis\w*|rac(e|ing)|moving|on (a|the) road|road|highway|street|city|downtown|turntable|showroom|spinning|rotating|advert|commercial|promo)\b` +
    String.raw`|\b(driv\w*|cruis\w*|racing)\b[^.?!\n]{0,30}\b${VEHICLE_WORD}\b` +
    String.raw`|\b(music video|visuali[sz]er)\b[^.?!\n]{0,80}\b${VEHICLE_WORD}\b|\b${VEHICLE_WORD}\b[^.?!\n]{0,80}\bmusic video\b`,
  'i',
);
/** "my car", "my model", "the truck I made", "my 3D model", "this model": the user's own model in their Library. */
export const OWN_MODEL = /\b(my|our|this|that|the)\s+(own\s+)?(3d\s+|3-d\s+)?(model|glb|car model|truck model|vehicle model|3d car|3d truck|3d object|asset)\b|\b(my|our)\s+([\w-]+\s+){1,2}(model|glb)\b|\b(model|car|truck|vehicle|bus|keke)\s+(i|we)\s+(made|built|created|generated|uploaded)\b/i;

/** "my song", "our new track", "the beat I made": the user's own music in their Library. */
export const OWN_SONG = /\b(my|our|this|the)\s+(new\s+|latest\s+)?(song|track|single|beat|music|tune|record|instrumental)\b|\b(song|track|beat)\s+(i|we)\s+(made|recorded|wrote|produced|uploaded)\b/i;

/** Showcase films are on: ARO_SHOWCASE=on and a sandbox to render in (its image must have the showcase page). */
export function showcaseEnabled(env: (name: string) => string | undefined): boolean {
  return /^(on|true|1|yes)$/i.test(env('ARO_SHOWCASE')?.trim() ?? '') && !!env('SANDBOX_URL')?.trim();
}
