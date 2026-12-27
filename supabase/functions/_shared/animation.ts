// ARO Animation: a 3D animated video from a description, made with Blender 4.2 and its EEVEE renderer in ARO's CPU
// sandbox (infra/sandbox/handler.py, mode "blender" with `animation`). EEVEE draws with OpenGL; the sandbox has no GPU,
// so it runs on Mesa's software renderer (llvmpipe) on a virtual display (Xvfb).
//
// Measured on the sandbox's 4 vCPUs (a lighthouse scene: rocks, waves, sky, sun, a moving camera): about 6 s a frame at
// 1920x1080 with 8 samples, 10 s with 16. One sandbox job may run 9 minutes, so a video is rendered in chunks of
// frames (two at a time), each encoded to an MP4 segment, then joined without re-encoding (mode "join_video").
// Scenes look realistic (real photographed lighting and materials, filmic colour) or cartoon (cel shading, ink
// outlines, bright colours), from the request's wording. The sandbox gives every script ARO's look kit (aro_look,
// aro_hdri, aro_pbr, aro_toon, aro_outline, ...: KIT_SCRIPT in handler.py) with CC0 HDRIs and materials baked into the
// image, so even a small model can reach either look with a few calls.
// Used by the video.blender job engine (aro-jobs/animation_engine.ts) and ARO Code's Workspace (aro-studio).

export type AnimationAspect = '16:9' | '9:16' | '1:1';
export type AnimationQuality = 'standard' | 'high';
export type AnimationStyle = 'realistic' | 'cartoon';

export const ANIMATION_ENGINE_NAME = 'ARO Animation 1.0';
export const ANIMATION_LABEL = 'Made with ARO Animation (Blender EEVEE)';
export const MIN_ANIMATION_SECONDS = 2;
export const MAX_ANIMATION_SECONDS = 20;
export const ANIMATION_ASPECTS: AnimationAspect[] = ['16:9', '9:16', '1:1'];
export const ANIMATION_FPS = [24, 30] as const;
export const ANIMATION_STYLES: AnimationStyle[] = ['realistic', 'cartoon'];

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
  style: AnimationStyle;
}

export function animationSpec(s: AnimationSettings) {
  const { width, height } = ANIMATION_SIZES[s.aspect];
  return { frames: Math.round(s.seconds * s.fps), fps: s.fps, width, height, samples: ANIMATION_SAMPLES[s.quality], style: s.style };
}

/** How much slower each look renders than the plain measured scene: realistic adds ray-traced reflections, soft
 *  area-light shadows, depth of field, motion blur and see-through glass (a glass bottle on marble: 36 s a frame at
 *  1080p); cartoon is flat colour with outlines. */
export const STYLE_COST: Record<AnimationStyle, number> = { realistic: 5.5, cartoon: 1.6 };

/** Expected seconds per frame on the sandbox (fitted to the measurements above, times the look's cost; real scenes
 *  vary, chunks adapt). Without a style: the plain measured scene. */
export function secondsPerFrame(width: number, height: number, samples: number, style?: AnimationStyle): number {
  const megapixels = (width * height) / 1e6;
  return (1.8 + samples * (0.283 + 0.117 * megapixels)) * (style ? STYLE_COST[style] : 1);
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
  const perFrame = secondsPerFrame(spec.width, spec.height, spec.samples, spec.style);
  const chunks = planChunks(spec.frames, perFrame).length;
  const seconds = (spec.frames * perFrame + chunks * 60) / Math.min(CHUNK_CONCURRENCY, chunks) + 90;
  return Math.max(2, Math.ceil(seconds / 60));
}

const CARTOON = /\b(cartoons?|cartoony|cartoonish|toon|cel[- ]?shaded|stylized|stylised|comic|kids?|children'?s|playful|cute|low[- ]?poly|claymation|anime[- ]style)\b/;

/** realistic unless the request asks for a cartoon look. */
export function animationStyle(input: Record<string, any>, brief = ''): AnimationStyle {
  if (ANIMATION_STYLES.includes(input.style)) return input.style;
  return CARTOON.test(brief.toLowerCase()) ? 'cartoon' : 'realistic';
}

/** The settings a request asks for, else the defaults (8 s, 24 fps, 16:9, standard, realistic). */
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
  return { seconds, fps, aspect, quality, style: animationStyle(input, brief) };
}

/** ARO's look kit, defined in every script (KIT_SCRIPT in infra/sandbox/handler.py). */
export const ANIMATION_KIT = [
  'aro_look("realistic" | "cartoon"): the colour and render look. Call it first.',
  'aro_hdri(name, strength=1.0, rotation=0, background=None): real photographed lighting and reflections; name is studio, day, sunset or night. background=(r, g, b) shows that plain colour to the camera while the HDRI still lights the scene (product shots).',
  'aro_pbr(obj, name, scale=1.0, tint=None, roughness=None): a real material from photos, no UVs needed; name is wood, marble_black, marble_white, concrete, rock, ground, brick, sand, metal_brushed, grass, bark or bark_pine; scale = repeats per metre.',
  'aro_paint(obj, color, roughness=0.4, coat=0.0) for paint, plastic and ceramics; aro_metal(obj, color, roughness=0.25) (gold is (1.0, 0.72, 0.32)); aro_glass(obj, tint) for clear glass (put coloured contents inside as a smaller object); aro_emit(obj, color, strength=4.0) for things that glow.',
  'aro_toon(obj, color, shade=0.55): cartoon cel shading; aro_outline(obj, width=0.04): an ink outline; aro_sky(bottom, middle, top, stars=0.0): a painted gradient sky.',
  'aro_tree(kind="oak", height=None, location=(0, 0, 0), seed=1, season="summer", wind=1.0): a real, grown tree that moves in the wind and follows aro_look; kind is oak, ash, birch, pine, acacia, baobab, palm or bush; season is spring, summer, autumn, winter (bare) or dry. aro_trees(kinds, count, area=(x0, y0, x1, y1), keep_clear=[(x, y, radius)], season=..., ground=obj): a wood or background trees; keep the subject, roads and the camera path in keep_clear. aro_grass(area, height=0.12, color=...): real blades for the ground near the camera, up to about 20 x 20 m. Always use these for plants; never build trees, bushes or grass yourself.',
  'aro_bevel(obj, width=0.01): rounded edges; aro_studio_lights(target, distance=3.0): key, rim and fill area lights around a subject.',
  'Physics (real simulation, optional): aro_cloth(obj, kind="cotton", pin=None, cuts=24) makes a mesh fall, drape and flutter as cloth (kind silk, cotton, linen, denim, leather, rubber, flag or canvas; pin "top" for a curtain or banner, "left" for a flag on its pole, "corners" for a hammock; a plain plane is subdivided for you). aro_collider(obj) makes floors, tables and furniture solid for cloth and soft objects. aro_rigid(obj, kind="active" | "passive", mass=1.0, bounce=0.3, friction=0.5, shape="CONVEX_HULL") gives real gravity and collisions (passive for the floor and anything fixed; shape BOX, SPHERE, CYLINDER or CONVEX_HULL). aro_soft(obj, kind="squishy" | "balloon" | "jelly") makes a closed mesh soft and bouncy. aro_wind(strength=5, direction=(1, 0.3, 0), location=...) blows with gusts, strength 1 (breeze) to 10 (storm).',
  'Each returns what it made (material, world, modifier or lights). obj may be None to only make the material; colours are (r, g, b) from 0 to 1.',
];

/** How to reach each look with the kit. */
export const ANIMATION_STYLE_GUIDE: Record<AnimationStyle, string> = {
  realistic:
    'Look: REALISTIC, like a photograph or a film shot. Call aro_look("realistic"). Light with aro_hdri (studio for products and objects, day, sunset or night outdoors) plus one sun or aro_studio_lights. Give every surface a real material: aro_pbr for wood, stone, marble, concrete, brick, sand, ground, grass and brushed metal; aro_metal, aro_glass and aro_paint (coat for ceramics and car paint) for the rest. Bevel hard edges with aro_bevel. Real-world sizes in metres. A camera lens of 35 to 85 mm with depth of field focused on the subject (camera.data.dof), and a slow, steady camera move. Add detail where the camera looks: small objects, a textured ground, a background that is not empty.',
  cartoon:
    'Look: CARTOON, like an animated film. Call aro_look("cartoon"). Use aro_sky for the background (or a bright world colour). Give every object aro_toon with bright, saturated colours and aro_outline on the main objects. Light with one strong sun from the camera\'s side. Simple, rounded, chunky shapes. Lively motion: anticipation before a big move, squash before a jump and stretch while moving fast (scale keyframes), overshoot and settle, bouncy easing.',
};

/** What the script must do. Shared by the job engine's writer and ARO Code's Workspace prompt. */
export const ANIMATION_SCRIPT_RULES = [
  'Write one complete Blender 4.2 Python (bpy) script. It starts from an EMPTY scene: create every object, material, light and the camera.',
  'The video is ARO_FRAMES frames long at ARO_FPS frames per second (both are already defined): animate frames 1 to ARO_FRAMES with keyframe_insert, drivers or modifiers.',
  'Make one continuous, smooth camera move unless the user asks for cuts: add a camera, set scene.camera, aim it with a TRACK_TO constraint at an empty, and keyframe the camera (or the empty). Without a camera ARO adds a slow orbit.',
  'Use ARO\'s look kit (already defined, no import): ' + ANIMATION_KIT.join(' '),
  'Light it: an HDRI or sky plus a sun or area lights: a broad main light from the front side, a weaker fill, and a narrow light from behind that draws the edge of the subject. Metal and glass show what surrounds them: give them something bright to reflect. The subject must differ from its background in brightness or colour. Avoid volumetrics (very slow without a GPU).',
  'Keep the whole subject in the picture from the first frame to the last, about half to two thirds of the frame high, with free space around it, and the camera outside of everything. Products and objects: a lens of 50 to 85 mm; rooms and landscapes: 24 to 35 mm.',
  'Do not change the render engine, resolution, frame range, fps or output path: ARO sets them (EEVEE, 1080p). aro_look sets the colour look.',
  'Physics only through the kit (aro_cloth, aro_soft, aro_rigid, aro_collider, aro_wind), and only when the request needs real falling, draping, bouncing, tumbling or fluttering; animate everything else with keyframes, drivers, constraints and modifiers. ARO bakes the simulation from frame 1 before rendering: place simulated objects in their starting positions (cloth above what it falls on, rigid objects just above the ground) and do not keyframe them. Keep it light: cloth under about 2000 vertices (cuts 16 to 30), under about 60 rigid bodies, no self-collision. No fluid, smoke, fire or particles (they need hours of baking): fake splashes and smoke with animated shapes and materials.',
  'The same script must always build the same scene: random is seeded by ARO; do not use the time or other changing values.',
  'Use metres with the ground at z = 0. Keep it under about 300,000 faces (the kit\'s own trees and grass don\'t count). Only import bpy, bmesh, math, mathutils and random. Never read or write files or use the network.',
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
  const head = `Request: ${brief}\n\nVideo: ${s.seconds} seconds at ${s.fps} fps (ARO_FRAMES = ${spec.frames}), ${s.aspect} (${spec.width}x${spec.height}).\n\n${ANIMATION_STYLE_GUIDE[s.style]}`;
  if (!fix) return head;
  return `${head}\n\n${fix.problem.startsWith('The script runs') ? 'About your last script' : 'Your last script did not work'}:\n${fix.problem.slice(-2_500)}\n\nThe script was:\n\`\`\`python\n${fix.script.slice(0, 60_000)}\n\`\`\`\n\nFix it and answer with the whole corrected script.`;
}

/** The script in a model's answer (the first python block, or the whole answer when it is plainly code). */
export function extractScript(text: string): string | null {
  const block = /```(?:python|py)?\s*\n([\s\S]*?)```/i.exec(text);
  const code = (block ? block[1] : text).trim();
  return /\bimport\s+bpy\b/.test(code) && code.length <= 200_000 ? code : null;
}
