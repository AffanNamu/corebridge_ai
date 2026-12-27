// Cloud Blender: ARO Code's Workspace builds 3D models in headless Blender in ARO's sandbox (infra/sandbox/handler.py,
// mode "blender"), so a user without Blender on their computer can still make 3D. The script starts from an empty
// scene; every object it makes is exported as one GLB, rendered once for a preview, and saved to the user's Library
// (kind model3d, files under <user>/3d/<id>/ like ARO 3D's models, so thumbnails and deletion work the same way).
//
// Offered only when ARO_CLOUD_BLENDER=on and the sandbox, storage and database are configured.

import type { Db } from '../_shared/db.ts';
import type { ToolDefinition, ToolResult } from '../_shared/llm/tool_chat.ts';
import { runSandbox, type SandboxDeps, sandboxConfigured, SandboxError, type SandboxOutcome, sandboxResult } from '../_shared/sandbox.ts';
import type { StorageApi } from '../_shared/storage.ts';
import { deliveredFiles, formatUploadUrls, MODEL_FORMATS, type ModelFormat, parseFormats, signFiles } from '../_shared/model_files.ts';
import {
  ANIMATION_SCRIPT_RULES,
  ANIMATION_STYLE_GUIDE,
  animationSettings,
  type AnimationSettings,
  animationSpec,
  estimateMinutes,
  MAX_ANIMATION_SECONDS,
  MIN_ANIMATION_SECONDS,
} from '../_shared/animation.ts';

export const CLOUD_BLENDER_TOOL: ToolDefinition = {
  name: 'cloud_blender',
  description:
    "Build a 3D model in Blender 4.2 in ARO's cloud (no Blender needed on the user's computer). Write a complete Blender " +
    'Python (bpy) script: it starts from an EMPTY scene, so create every object, material and modifier it needs. Every ' +
    'visible object is exported together as one GLB and saved to the user\'s Library. A preview render and a sheet of ' +
    'four views (front, right / back, left) are shown to the user. ' +
    'Use metres, put the model on the ground (z = 0) and centre it. A GLB is always made (the app\'s 3D viewer uses ' +
    'it); add `formats` when the user wants other files: "fbx" for Unity, Unreal or other game engines, "obj" for other ' +
    '3D apps, "stl" for 3D printing. Do not export files in the script yourself: they would be lost. Never model people ' +
    'or characters.',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'A short name for the model, e.g. "Wooden table".' },
      script: { type: 'string', description: 'The bpy script.' },
      formats: {
        type: 'array', items: { type: 'string', enum: ['fbx', 'obj', 'stl'] }, maxItems: 3,
        description: 'Extra file formats besides the GLB: fbx (Unity, Unreal, game engines), obj (other 3D apps), stl (3D printing).',
      },
    },
    required: ['title', 'script'],
    additionalProperties: false,
  },
};

export const CLOUD_ANIMATION_TOOL: ToolDefinition = {
  name: 'cloud_blender_animation',
  description:
    "Make a 3D animated video (MP4) with Blender 4.2 and EEVEE in ARO's cloud. First call it WITHOUT render: the scene is " +
    'built and four preview frames (start, a third, two thirds, end) are shown as one sheet; check them and fix the script. ' +
    'Then call it again with render: true and the same script: every frame is rendered in the background (minutes) and ' +
    'the video is saved to the user\'s Library. Script rules: ' + ANIMATION_SCRIPT_RULES.join(' '),
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'A short name for the video, e.g. "Lighthouse at dusk".' },
      script: { type: 'string', description: 'The bpy script that builds and animates the scene (frames 1 to ARO_FRAMES).' },
      seconds: { type: 'integer', minimum: MIN_ANIMATION_SECONDS, maximum: MAX_ANIMATION_SECONDS, description: 'Length in seconds (default 8).' },
      fps: { type: 'integer', enum: [24, 30], description: 'Frames per second (default 24).' },
      aspect: { type: 'string', enum: ['16:9', '9:16', '1:1'], description: '16:9 (default), 9:16 vertical or 1:1 square. 1080p.' },
      quality: { type: 'string', enum: ['standard', 'high'], description: 'standard (default) or high (about 70% slower).' },
      style: { type: 'string', enum: ['realistic', 'cartoon'], description: 'The look the script makes: realistic (default; renders about 3 times slower than cartoon) or cartoon.' },
      render: { type: 'boolean', description: 'true: render the full video in the background (after a good preview).' },
    },
    required: ['title', 'script'],
    additionalProperties: false,
  },
};

export const CLOUD_BLENDER_RESULT_TOOL: ToolDefinition = {
  name: 'cloud_blender_result',
  description: 'Get the result of a cloud_blender build that was still running (you were given its job_id).',
  parameters: { type: 'object', properties: { job_id: { type: 'string' } }, required: ['job_id'], additionalProperties: false },
};

export const MAX_CLOUD_BUILDS_PER_REQUEST = 6;
const MAX_SCRIPT_CHARS = 200_000;
const BUILD_SECONDS = 240;

export function cloudBlenderEnabled(env: (n: string) => string | undefined): boolean {
  return env('ARO_CLOUD_BLENDER') === 'on' && sandboxConfigured(env);
}

/** A build in progress, kept in the session state so its result can be collected in a later request. */
export interface CloudBuild {
  jobId: string;
  id: string;
  title: string;
  /** Extra formats asked for (fbx, obj, stl). */
  formats?: ModelFormat[];
  /** An animation preview (cloud_blender_animation), not a model. */
  animation?: AnimationSettings;
}

export interface CloudContext {
  user: string;
  sessionId: string;
  db: Db;
  storage: StorageApi;
  sandbox: SandboxDeps;
  now: () => number;
  deadline: number;
  send: (frame: Record<string, unknown>) => void;
  /** The model reads images: it gets the preview and the views sheet to check its work. */
  vision?: boolean; // the model itself, or ARO Vision for it
}

/** What a build gives the model: text, and the pictures when it can see them. */
export type BuildOutput = Pick<ToolResult, 'content' | 'images'>;

/** Pictures the model gets per build (base64 of PNGs of about 0.3–0.5 MB each). */
const MAX_PICTURE_BYTES = 2_000_000;

export const buildPaths = (user: string, id: string) => ({
  dir: `${user}/3d/${id}`, glb: `${user}/3d/${id}/model.glb`, thumbnail: `${user}/3d/${id}/thumbnail.png`, views: `${user}/3d/${id}/views.png`,
});

function waitMs(ctx: CloudContext): number {
  return Math.max(0, Math.min(100_000, ctx.deadline - ctx.now() - 12_000));
}

/** Starts a build and waits for it while the run has time. */
export async function startBuild(args: Record<string, unknown>, ctx: CloudContext, pending: CloudBuild[]): Promise<BuildOutput> {
  const title = String(args.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) || '3D model';
  const script = String(args.script ?? '');
  if (!script.trim()) return { content: 'Write the bpy script in "script".' };
  if (script.length > MAX_SCRIPT_CHARS) return { content: 'The script is too long; keep it under 200,000 characters.' };
  const id = `blender-${crypto.randomUUID()}`;
  const paths = buildPaths(ctx.user, id);
  const formats = parseFormats(args.formats);
  const outcome = await runSandbox({
    mode: 'blender', code: script, timeout_seconds: BUILD_SECONDS,
    upload_url: await ctx.storage.signedUploadUrl('aro-assets', paths.glb),
    poster_upload_url: await ctx.storage.signedUploadUrl('aro-assets', paths.thumbnail),
    views_upload_url: await ctx.storage.signedUploadUrl('aro-assets', paths.views),
    ...(formats.length ? { formats, format_upload_urls: await formatUploadUrls(ctx.storage, paths.dir, formats) } : {}),
  }, ctx.sandbox, waitMs(ctx));
  return await finish(outcome, { jobId: outcome.jobId, id, title, ...(formats.length ? { formats } : {}) }, ctx, pending);
}

export async function collectBuild(args: Record<string, unknown>, ctx: CloudContext, pending: CloudBuild[]): Promise<BuildOutput> {
  const build = pending.find((b) => b.jobId === String(args.job_id ?? ''));
  if (!build) return { content: 'There is no cloud build with that job_id in this session.' };
  const outcome = await sandboxResult(build.jobId, ctx.sandbox, waitMs(ctx));
  return build.animation ? await finishPreview(outcome, build, ctx, pending) : await finish(outcome, build, ctx, pending);
}

const previewPath = (user: string, id: string) => `${user}/videos/previews/${id}.png`;

/** cloud_blender_animation: a preview in this chat, or (render: true) the full video as a background job. */
export async function startAnimation(args: Record<string, unknown>, ctx: CloudContext, pending: CloudBuild[]): Promise<BuildOutput> {
  const title = String(args.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) || '3D animation';
  const script = String(args.script ?? '');
  if (!script.trim()) return { content: 'Write the bpy script in "script".' };
  if (script.length > MAX_SCRIPT_CHARS) return { content: 'The script is too long; keep it under 200,000 characters.' };
  const settings = animationSettings(args, title);
  if (args.render === true) {
    const created = await ctx.db.rpc<{ plan?: { id: string; jobs?: { id: string }[] }; error?: string }>('aro_job_plan_create', {
      p_user: ctx.user,
      p_plan: {
        title: `3D animation: ${title}`,
        jobs: [{ engine: 'video.blender', title: `Render "${title}"`, input: { brief: title, title, script, ...settings, workspace_session: ctx.sessionId } }],
      },
      p_approve: true,
    });
    if (!created?.plan) return { content: `The render could not start: ${created?.error ?? 'unknown error'}. Tell the user.` };
    const minutes = estimateMinutes(settings);
    ctx.send({ type: 'job', engine: 'video.blender', plan_id: created.plan.id, job_id: created.plan.jobs?.[0]?.id ?? null, title, minutes });
    return {
      content: `Rendering "${title}" in the background: ${animationSpec(settings).frames} frames, ${settings.seconds}s ${settings.aspect}, ` +
        `about ${minutes} minutes. The MP4 will be saved to the user's Library (Videos) and the job shows its progress. ` +
        'Tell the user; they can keep working or leave the app.',
    };
  }
  const id = `blender-${crypto.randomUUID()}`;
  const outcome = await runSandbox({
    mode: 'blender', code: script, timeout_seconds: 300,
    animation: { ...animationSpec(settings), preview: true },
    poster_upload_url: await ctx.storage.signedUploadUrl('aro-assets', previewPath(ctx.user, id)),
  }, ctx.sandbox, waitMs(ctx));
  return await finishPreview(outcome, { jobId: outcome.jobId, id, title, animation: settings }, ctx, pending);
}

async function finishPreview(outcome: SandboxOutcome, build: CloudBuild, ctx: CloudContext, pending: CloudBuild[]): Promise<BuildOutput> {
  if (outcome.state === 'running') {
    if (!pending.some((b) => b.jobId === build.jobId)) pending.push(build);
    return {
      content: `Still building the preview in the cloud${outcome.queued ? ' (waiting for a free machine)' : ''}. ` +
        `Call cloud_blender_result with job_id "${build.jobId}" in a moment.`,
    };
  }
  const at = pending.findIndex((b) => b.jobId === build.jobId);
  if (at >= 0) pending.splice(at, 1);
  const r = outcome.result;
  if (r.exit_code !== 0 || !r.animation) {
    throw new SandboxError(`The animation preview failed. Fix the script and try again.\n${String(r.output ?? '').slice(-3_000)}`);
  }
  const a = r.animation;
  const path = previewPath(ctx.user, build.id);
  ctx.send({ type: 'image', tool: 'cloud_blender_animation', label: 'Preview: start, a third, two thirds, end', url: await ctx.storage.signedDownloadUrl('aro-assets', path, 7 * 24 * 3600) });
  const images = ctx.vision ? await readPictures(ctx, [path]) : [];
  const settings = build.animation!;
  return {
    content: `Preview of "${build.title}": ${a.objects ?? '?'} object(s); frames ${(a.preview_frames ?? []).join(', ')} of ${a.frames} were ` +
      'shown to the user as a 2x2 sheet (top row: start, a third; bottom row: two thirds, end). ' +
      (a.moving ? 'Things move between frames. ' : 'Nothing moves between the first and last frame: animate the camera or objects. ') +
      (a.camera ? '' : 'The script made no camera, so ARO adds a slow orbit. ') +
      `When it looks right, call cloud_blender_animation again with render: true and the same script (about ${estimateMinutes(settings)} minutes for ` +
      `${settings.seconds}s at ${settings.fps} fps, ${settings.aspect}, ${settings.style}).`,
    ...(images.length ? { images } : {}),
  };
}

async function finish(outcome: SandboxOutcome, build: CloudBuild, ctx: CloudContext, pending: CloudBuild[]): Promise<BuildOutput> {
  if (outcome.state === 'running') {
    if (!pending.some((b) => b.jobId === build.jobId)) pending.push(build);
    return {
      content: `Still building in the cloud${outcome.queued ? ' (waiting for a free machine)' : ''}. ` +
        `Call cloud_blender_result with job_id "${build.jobId}" in a moment.`,
    };
  }
  const at = pending.findIndex((b) => b.jobId === build.jobId);
  if (at >= 0) pending.splice(at, 1);
  const r = outcome.result;
  if (r.exit_code !== 0 || !r.blender) {
    throw new SandboxError(`The build failed. Fix the script and try again.\n${String(r.output ?? '').slice(-3_000)}`);
  }
  const b = r.blender;
  const paths = buildPaths(ctx.user, build.id);
  const asked = build.formats ?? [];
  const files = deliveredFiles(paths.dir, b.files, asked);
  const saved = await ctx.db.rpc<{ asset_id?: string; id?: string; error?: string }>('aro_asset_save', {
    p_user: ctx.user,
    p: {
      kind: 'model3d', title: build.title, source: 'agent', source_ref: `cloud-blender:${build.id}`,
      version: {
        storage_bucket: 'aro-assets', storage_path: paths.glb, mime: 'model/gltf-binary', bytes: b.bytes,
        meta: {
          engine: 'cloud-blender', blender_version: b.version, objects: b.objects, vertices: b.vertices, faces: b.faces,
          extents_m: b.size_m ?? null, thumbnail_path: b.poster ? paths.thumbnail : null, views_path: b.views ? paths.views : null,
          ...(files.length ? { files } : {}),
          workspace_session: ctx.sessionId, label: 'Made with ARO Code (Blender)',
        },
      },
    },
  });
  if (saved?.error) throw new SandboxError(`The model was built but not saved: ${saved.error}`);
  const assetId = saved?.asset_id ?? saved?.id ?? null;
  const pictures = [
    ...(b.poster ? [{ path: paths.thumbnail, label: 'Preview' }] : []),
    ...(b.views ? [{ path: paths.views, label: 'Front, right, back and left' }] : []),
  ];
  for (const p of pictures) {
    ctx.send({ type: 'image', tool: 'cloud_blender', label: p.label, url: await ctx.storage.signedDownloadUrl('aro-assets', p.path, 7 * 24 * 3600) });
  }
  ctx.send({
    type: 'model', title: build.title, asset_id: assetId, url: await ctx.storage.signedDownloadUrl('aro-assets', paths.glb, 3600),
    files: await signFiles(ctx.storage, ctx.user, files),
  });
  const images = ctx.vision ? await readPictures(ctx, pictures.map((p) => p.path)) : [];
  const size = Array.isArray(b.size_m) ? ` Size ${b.size_m.map((n) => n.toFixed(2)).join(' × ')} m (x × y × z).` : '';
  const shown = !pictures.length ? '' : b.views
    ? '; a preview and a sheet of four views (top row: front, right; bottom row: back, left) were shown to the user'
    : '; a preview render was shown to the user';
  const made = ['GLB', ...files.map((f) => MODEL_FORMATS[f.format].label)];
  const missing = asked.filter((f) => !files.some((x) => x.format === f)).map((f) => MODEL_FORMATS[f].label);
  return {
    content: `Built "${build.title}": ${b.objects} object(s), ${b.vertices} vertices, ${b.faces} faces.${size} ` +
      `Saved to the user's Library as ${made.join(', ')}${shown}.` +
      (missing.length ? ` ${missing.join(' and ')} could not be exported; tell the user (the GLB is there).` : ''),
    ...(images.length ? { images } : {}),
  };
}

function encodeBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** The build's pictures for a model that reads images. A picture that can't be read is skipped. */
async function readPictures(ctx: CloudContext, paths: string[]): Promise<{ mimeType: string; data: string }[]> {
  const out: { mimeType: string; data: string }[] = [];
  for (const path of paths) {
    try {
      const { body } = await ctx.storage.download('aro-assets', path, MAX_PICTURE_BYTES);
      if (body.length < 8 || body[0] !== 0x89 || body[1] !== 0x50) continue; // PNG only
      out.push({ mimeType: 'image/png', data: encodeBase64(body) });
    } catch (e) {
      console.warn('cloud blender picture not read', path, e);
    }
  }
  return out;
}
