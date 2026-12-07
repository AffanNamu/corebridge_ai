// ARO Animation: a 3D animated video from a description, made with Blender 4.2 and its EEVEE renderer in ARO's CPU
// sandbox (infra/sandbox/handler.py, mode "blender" with `animation`). EEVEE draws with OpenGL; the sandbox has no GPU,
// so it runs on Mesa's software renderer (llvmpipe) on a virtual display (Xvfb).
//
// Measured on the sandbox's 4 vCPUs (a lighthouse scene: rocks, waves, sky, sun, a moving camera): about 6 s a frame at
// 1920x1080 with 8 samples, 10 s with 16. One sandbox job may run 9 minutes, so a video is rendered in chunks of
// frames (two at a time), each encoded to an MP4 segment, then joined without re-encoding (mode "join_video").
// Used by the video.blender job engine (aro-jobs/animation_engine.ts) and ARO Code's Workspace (aro-studio).

export type AnimationAspect = '16:9' | '9:16' | '1:1';
export type AnimationQuality = 'standard' | 'high';

export const ANIMATION_ENGINE_NAME = 'ARO Animation 1.0';
export const ANIMATION_LABEL = 'Made with ARO Animation (Blender EEVEE)';
export const MIN_ANIMATION_SECONDS = 2;
export const MAX_ANIMATION_SECONDS = 20;
export const ANIMATION_ASPECTS: AnimationAspect[] = ['16:9', '9:16', '1:1'];
export const ANIMATION_FPS = [24, 30] as const;

export const ANIMATION_SIZES: Record<AnimationAspect, { width: number; height: number }> = {
  '16:9': { width: 1920, height: 1080 },
  '9:16': { width: 1080, height: 1920 },
  '1:1': { width: 1080, height: 1080 },
};
/** EEVEE samples per pixel: 8 looks the same as 16 for most scenes at 1080p and renders about 40% faster. */
export const ANIMATION_SAMPLES: Record<AnimationQuality, number> = { standard: 8, high: 16 };

/** Seconds a sandbox chunk job may run (the endpoint stops jobs at 10 minutes). */
export const CHUNK_TIMEOUT_S = 540;
/** Rendering time planned per chunk; the rest is Blender starting, building the scene, compiling shaders and uploading. */
const CHUNK_RENDER_S = 400;
/** Chunks rendered at the same time (the sandbox endpoint runs at most two workers). */
export const CHUNK_CONCURRENCY = 2;

export interface AnimationSettings {
  seconds: number;
  fps: 24 | 30;
  aspect: AnimationAspect;
  quality: AnimationQuality;
}

export function animationSpec(s: AnimationSettings) {
  const { width, height } = ANIMATION_SIZES[s.aspect];
  return { frames: Math.round(s.seconds * s.fps), fps: s.fps, width, height, samples: ANIMATION_SAMPLES[s.quality] };
}

/** Expected seconds per frame on the sandbox (fitted to the measurements above; real scenes vary, chunks adapt). */
export function secondsPerFrame(width: number, height: number, samples: number): number {
  const megapixels = (width * height) / 1e6;
  return 1.8 + samples * (0.283 + 0.117 * megapixels);
}

/** The frame ranges to render, in order. Each chunk job stops early if its time runs short; the rest is re-queued. */
export function planChunks(frames: number, perFrame: number): [number, number][] {
  const size = Math.max(12, Math.min(240, Math.floor(CHUNK_RENDER_S / Math.max(0.5, perFrame))));
  const out: [number, number][] = [];
  for (let start = 1; start <= frames; start += size) out.push([start, Math.min(frames, start + size - 1)]);
  return out;
}

/** About how long the render takes (minutes, rounded up) with two chunks at a time. */
export function estimateMinutes(s: AnimationSettings): number {
  const spec = animationSpec(s);
  const perFrame = secondsPerFrame(spec.width, spec.height, spec.samples);
  const chunks = planChunks(spec.frames, perFrame).length;
  const seconds = (spec.frames * perFrame + chunks * 60) / Math.min(CHUNK_CONCURRENCY, chunks) + 90;
  return Math.max(2, Math.ceil(seconds / 60));
}

/** The settings a request asks for, else the defaults (8 s, 24 fps, 16:9, standard). */
export function animationSettings(input: Record<string, any>, brief = ''): AnimationSettings {
  const t = brief.toLowerCase();
  const asked = Number(input.seconds) || Number(/\b(\d{1,2})\s*-?\s*(?:seconds?|secs?|s)\b/.exec(t)?.[1]);
  const seconds = Math.min(MAX_ANIMATION_SECONDS, Math.max(MIN_ANIMATION_SECONDS, Math.round(asked || 8)));
  const fps = Number(input.fps) === 30 || /\b30\s*fps\b/.test(t) ? 30 : 24;
  const aspect: AnimationAspect = ANIMATION_ASPECTS.includes(input.aspect)
    ? input.aspect
    : /\b9\s*:\s*16\b|\bvertical\b|\bportrait\b|\btik\s?tok\b|\breels?\b|\bshorts\b/.test(t)
    ? '9:16'
    : /\b1\s*:\s*1\b|\bsquare\b/.test(t)
    ? '1:1'
    : '16:9';
  const quality: AnimationQuality = input.quality === 'high' || /\bhigh[- ]quality\b|\bbest quality\b/.test(t) ? 'high' : 'standard';
  return { seconds, fps, aspect, quality };
}

/** What the script must do. Shared by the job engine's writer and ARO Code's Workspace prompt. */
export const ANIMATION_SCRIPT_RULES = [
  'Write one complete Blender 4.2 Python (bpy) script. It starts from an EMPTY scene: create every object, material, light and the camera.',
  'The video is ARO_FRAMES frames long at ARO_FPS frames per second (both are already defined): animate frames 1 to ARO_FRAMES with keyframe_insert, drivers or modifiers.',
  'Make one continuous, smooth camera move unless the user asks for cuts: add a camera, set scene.camera, aim it with a TRACK_TO constraint at an empty, and keyframe the camera (or the empty). Without a camera ARO adds a slow orbit.',
  'Light it: a sun or area lights plus a world colour or sky. Use Principled BSDF materials; emission for glowing parts. Avoid volumetrics (very slow without a GPU).',
  'Do not change the render engine, resolution, frame range, fps or output path: ARO sets them (EEVEE, 1080p).',
  'No physics or particle simulations (rigid body, cloth, fluid, particles): the video is rendered in chunks and simulations cannot be shared between them. Animate with keyframes, drivers, constraints and modifiers (Wave, Displace with an animated texture, Array).',
  'The same script must always build the same scene: random is seeded by ARO; do not use the time or other changing values.',
  'Use metres with the ground at z = 0. Keep it under about 300,000 faces. Only import bpy, bmesh, math, mathutils and random. Never read or write files or use the network.',
  'Never model people, faces or characters (no humans, animals with faces or mascots): products, vehicles, buildings, rooms, nature, space, logos and abstract shapes are fine.',
];

export const ANIMATION_SYSTEM =
  'You are ARO Animation, a Blender animation artist. The user describes a short 3D animated video; you write the Blender ' +
  'Python script that builds and animates it. Make it look good: a clear subject, depth (foreground, subject, background), ' +
  'pleasing light and colour, and motion that eases in and out.\n\nRules:\n' +
  ANIMATION_SCRIPT_RULES.map((r, i) => `${i + 1}. ${r}`).join('\n') +
  '\n\nAnswer with the script only, in one ```python code block.';

export function animationPrompt(brief: string, s: AnimationSettings, fix?: { script: string; problem: string }): string {
  const spec = animationSpec(s);
  const head = `Request: ${brief}\n\nVideo: ${s.seconds} seconds at ${s.fps} fps (ARO_FRAMES = ${spec.frames}), ${s.aspect} (${spec.width}x${spec.height}).`;
  if (!fix) return head;
  return `${head}\n\nYour last script did not work:\n${fix.problem.slice(-2_500)}\n\nThe script was:\n\`\`\`python\n${fix.script.slice(0, 60_000)}\n\`\`\`\n\nFix it and answer with the whole corrected script.`;
}

/** The script in a model's answer (the first python block, or the whole answer when it is plainly code). */
export function extractScript(text: string): string | null {
  const block = /```(?:python|py)?\s*\n([\s\S]*?)```/i.exec(text);
  const code = (block ? block[1] : text).trim();
  return /\bimport\s+bpy\b/.test(code) && code.length <= 200_000 ? code : null;
}
