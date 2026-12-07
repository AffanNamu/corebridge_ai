// Cloud Blender: ARO Code's Workspace builds 3D models in headless Blender in ARO's sandbox (infra/sandbox/handler.py,
// mode "blender"), so a user without Blender on their computer can still make 3D. The script starts from an empty
// scene; every object it makes is exported as one GLB, rendered once for a preview, and saved to the user's Library
// (kind model3d, files under <user>/3d/<id>/ like ARO 3D's models, so thumbnails and deletion work the same way).
//
// Offered only when ARO_CLOUD_BLENDER=on and the sandbox, storage and database are configured.

import type { Db } from '../_shared/db.ts';
import type { ToolDefinition } from '../_shared/llm/tool_chat.ts';
import { runSandbox, type SandboxDeps, sandboxConfigured, SandboxError, type SandboxOutcome, sandboxResult } from '../_shared/sandbox.ts';
import type { StorageApi } from '../_shared/storage.ts';

export const CLOUD_BLENDER_TOOL: ToolDefinition = {
  name: 'cloud_blender',
  description:
    "Build a 3D model in Blender 4.2 in ARO's cloud (no Blender needed on the user's computer). Write a complete Blender " +
    'Python (bpy) script: it starts from an EMPTY scene, so create every object, material and modifier it needs. Every ' +
    'visible object is exported together as one GLB and saved to the user\'s Library, with a preview render shown to them. ' +
    'Use metres, put the model on the ground (z = 0) and centre it. Never model people or characters.',
  parameters: {
    type: 'object',
    properties: {
      title: { type: 'string', description: 'A short name for the model, e.g. "Wooden table".' },
      script: { type: 'string', description: 'The bpy script.' },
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
}

export const buildPaths = (user: string, id: string) => ({ dir: `${user}/3d/${id}`, glb: `${user}/3d/${id}/model.glb`, thumbnail: `${user}/3d/${id}/thumbnail.png` });

function waitMs(ctx: CloudContext): number {
  return Math.max(0, Math.min(100_000, ctx.deadline - ctx.now() - 12_000));
}

/** Starts a build and waits for it while the run has time. */
export async function startBuild(args: Record<string, unknown>, ctx: CloudContext, pending: CloudBuild[]): Promise<string> {
  const title = String(args.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) || '3D model';
  const script = String(args.script ?? '');
  if (!script.trim()) return 'Write the bpy script in "script".';
  if (script.length > MAX_SCRIPT_CHARS) return 'The script is too long; keep it under 200,000 characters.';
  const id = `blender-${crypto.randomUUID()}`;
  const paths = buildPaths(ctx.user, id);
  const outcome = await runSandbox({
    mode: 'blender', code: script, timeout_seconds: BUILD_SECONDS,
    upload_url: await ctx.storage.signedUploadUrl('aro-assets', paths.glb),
    poster_upload_url: await ctx.storage.signedUploadUrl('aro-assets', paths.thumbnail),
  }, ctx.sandbox, waitMs(ctx));
  return await finish(outcome, { jobId: outcome.jobId, id, title }, ctx, pending);
}

export async function collectBuild(args: Record<string, unknown>, ctx: CloudContext, pending: CloudBuild[]): Promise<string> {
  const build = pending.find((b) => b.jobId === String(args.job_id ?? ''));
  if (!build) return 'There is no cloud build with that job_id in this session.';
  return await finish(await sandboxResult(build.jobId, ctx.sandbox, waitMs(ctx)), build, ctx, pending);
}

async function finish(outcome: SandboxOutcome, build: CloudBuild, ctx: CloudContext, pending: CloudBuild[]): Promise<string> {
  if (outcome.state === 'running') {
    if (!pending.some((b) => b.jobId === build.jobId)) pending.push(build);
    return `Still building in the cloud${outcome.queued ? ' (waiting for a free machine)' : ''}. ` +
      `Call cloud_blender_result with job_id "${build.jobId}" in a moment.`;
  }
  const at = pending.findIndex((b) => b.jobId === build.jobId);
  if (at >= 0) pending.splice(at, 1);
  const r = outcome.result;
  if (r.exit_code !== 0 || !r.blender) {
    throw new SandboxError(`The build failed. Fix the script and try again.\n${String(r.output ?? '').slice(-3_000)}`);
  }
  const b = r.blender;
  const paths = buildPaths(ctx.user, build.id);
  const saved = await ctx.db.rpc<{ asset_id?: string; id?: string; error?: string }>('aro_asset_save', {
    p_user: ctx.user,
    p: {
      kind: 'model3d', title: build.title, source: 'agent', source_ref: `cloud-blender:${build.id}`,
      version: {
        storage_bucket: 'aro-assets', storage_path: paths.glb, mime: 'model/gltf-binary', bytes: b.bytes,
        meta: {
          engine: 'cloud-blender', blender_version: b.version, objects: b.objects, vertices: b.vertices, faces: b.faces,
          extents_m: b.size_m ?? null, thumbnail_path: b.poster ? paths.thumbnail : null,
          workspace_session: ctx.sessionId, label: 'Made with ARO Code (Blender)',
        },
      },
    },
  });
  if (saved?.error) throw new SandboxError(`The model was built but not saved: ${saved.error}`);
  const assetId = saved?.asset_id ?? saved?.id ?? null;
  if (b.poster) ctx.send({ type: 'image', tool: 'cloud_blender', url: await ctx.storage.signedDownloadUrl('aro-assets', paths.thumbnail, 7 * 24 * 3600) });
  ctx.send({ type: 'model', title: build.title, asset_id: assetId, url: await ctx.storage.signedDownloadUrl('aro-assets', paths.glb, 3600) });
  const size = Array.isArray(b.size_m) ? ` Size ${b.size_m.map((n) => n.toFixed(2)).join(' × ')} m.` : '';
  return `Built "${build.title}": ${b.objects} object(s), ${b.vertices} vertices, ${b.faces} faces.${size} ` +
    `Saved to the user's Library as a GLB${b.poster ? '; a preview render was shown to the user' : ''}.`;
}
