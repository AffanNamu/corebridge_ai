// 3D models in game and print formats, made by headless Blender in ARO's sandbox (infra/sandbox/handler.py, mode
// "blender"): FBX for Unity, Unreal and most game engines; OBJ (zipped with its materials and textures) for most 3D
// apps; STL in millimetres for 3D printing. The GLB stays the model's main file (the in-app viewer uses it); the other
// formats sit next to it in <user>/3d/<id>/ and are listed in the version's meta.files
// (supabase/migrations/20261215000000_aro_model_files.sql).
//
// Used by Cloud Blender builds (aro-studio/cloud_blender.ts) and by converting existing models, e.g. ARO 3D's photo
// models (aro-assets model_convert).

import type { Db } from './db.ts';
import { runSandbox, type SandboxDeps, SandboxError, type SandboxOutcome, sandboxResult } from './sandbox.ts';
import type { StorageApi } from './storage.ts';

export const MODEL_FORMATS = {
  fbx: { file: 'model.fbx', mime: 'application/octet-stream', label: 'FBX', use: 'Unity, Unreal and most game engines' },
  obj: { file: 'model-obj.zip', mime: 'application/zip', label: 'OBJ (zip)', use: 'most 3D apps (with its materials)' },
  stl: { file: 'model.stl', mime: 'model/stl', label: 'STL', use: '3D printing (millimetres)' },
} as const;

export type ModelFormat = keyof typeof MODEL_FORMATS;
export const FORMAT_IDS = Object.keys(MODEL_FORMATS) as ModelFormat[];

export interface ModelFile {
  format: ModelFormat;
  path: string;
  bytes: number;
  mime: string;
}

const BUCKET = 'aro-assets';
const CONVERT_SECONDS = 240;
/** A conversion older than this is treated as lost (the sandbox job has a 4-minute limit). */
const CONVERT_STALE_MS = 15 * 60_000;

/** The formats asked for, known ones only, each once. */
export function parseFormats(raw: unknown): ModelFormat[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.map((f) => String(f).toLowerCase().replace(/^\./, '')))].filter((f): f is ModelFormat => f in MODEL_FORMATS);
}

/** The model's folder from its GLB path, only for the user's own models (<user>/3d/<id>/model.glb). */
export function modelDir(user: string, glbPath: unknown): string | null {
  const m = typeof glbPath === 'string' ? /^([^/]+)\/3d\/([A-Za-z0-9_-]{1,80})\/model\.glb$/.exec(glbPath) : null;
  return m && m[1] === user ? `${m[1]}/3d/${m[2]}` : null;
}

export async function formatUploadUrls(storage: StorageApi, dir: string, formats: ModelFormat[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const f of formats) out[f] = await storage.signedUploadUrl(BUCKET, `${dir}/${MODEL_FORMATS[f].file}`);
  return out;
}

/** The files a finished job delivered (`blender.files`: bytes per format). */
export function deliveredFiles(dir: string, files: unknown, asked: ModelFormat[]): ModelFile[] {
  const sizes = files && typeof files === 'object' ? files as Record<string, unknown> : {};
  return asked.filter((f) => Number(sizes[f]) > 0).map((f) => ({
    format: f, path: `${dir}/${MODEL_FORMATS[f].file}`, bytes: Number(sizes[f]), mime: MODEL_FORMATS[f].mime,
  }));
}

/** Download links for a model's files, in the order FBX, OBJ, STL. Only paths in the user's own 3D folders. */
export async function signFiles(storage: StorageApi, user: string, files: unknown, expiresIn = 3600) {
  const list = Array.isArray(files) ? files : [];
  const out: { format: ModelFormat; label: string; use: string; bytes: number; url: string }[] = [];
  for (const format of FORMAT_IDS) {
    const f = list.find((x: any) => x?.format === format);
    const path = String(f?.path ?? '');
    if (!f || !path.startsWith(`${user}/3d/`) || path.includes('..') || !path.endsWith(`/${MODEL_FORMATS[format].file}`)) continue;
    out.push({
      format, label: MODEL_FORMATS[format].label, use: MODEL_FORMATS[format].use, bytes: Number(f.bytes) || 0,
      url: await storage.signedDownloadUrl(BUCKET, path, expiresIn),
    });
  }
  return out;
}

export interface ConvertDeps {
  db: Db;
  storage: StorageApi;
  sandbox: SandboxDeps;
  now: () => number;
}

export type ConvertStatus =
  | { status: 'done'; files: Awaited<ReturnType<typeof signFiles>> }
  | { status: 'converting'; formats: ModelFormat[] }
  | { status: 'failed'; error: string };

/**
 * Converts one of the user's 3D models to `formats`, or checks a conversion already running. The job id is kept
 * in the model's meta (never taken from the app), so each call only ever looks at the user's own job.
 */
export async function convertModel(user: string, assetId: string, formats: ModelFormat[], deps: ConvertDeps, waitMs = 25_000): Promise<ConvertStatus> {
  const model = await deps.db.rpc<{ path: string; meta: Record<string, any> } | null>('aro_asset_model', { p_user: user, p_id: assetId });
  if (!model) return { status: 'failed', error: 'Model not found.' };
  const dir = modelDir(user, model.path);
  if (!dir) return { status: 'failed', error: "This model can't be converted." };
  const running = model.meta?.converting;
  let outcome: SandboxOutcome;
  let asked: ModelFormat[];
  try {
    if (running?.job_id && deps.now() - Date.parse(running.started) < CONVERT_STALE_MS) {
      asked = parseFormats(running.formats);
      outcome = await sandboxResult(String(running.job_id), deps.sandbox, waitMs);
    } else {
      if (!formats.length) return { status: 'failed', error: 'Choose a format: FBX, OBJ or STL.' };
      asked = formats;
      outcome = await runSandbox({
        mode: 'blender', code: '', timeout_seconds: CONVERT_SECONDS,
        source_url: await deps.storage.signedDownloadUrl(BUCKET, model.path, 3600),
        formats: asked, format_upload_urls: await formatUploadUrls(deps.storage, dir, asked),
      }, deps.sandbox, waitMs);
    }
  } catch (err) {
    if (!(err instanceof SandboxError)) throw err;
    if (running) await deps.db.rpc('aro_asset_model_meta', { p_user: user, p_id: assetId, p_patch: { converting: null } });
    return { status: 'failed', error: err.message };
  }
  if (outcome.state === 'running') {
    if (!running?.job_id || running.job_id !== outcome.jobId) {
      await deps.db.rpc('aro_asset_model_meta', {
        p_user: user, p_id: assetId, p_patch: { converting: { job_id: outcome.jobId, formats: asked, started: new Date(deps.now()).toISOString() } },
      });
    }
    return { status: 'converting', formats: asked };
  }
  const r = outcome.result;
  const files = r.exit_code === 0 ? deliveredFiles(dir, r.blender?.files, asked) : [];
  const saved = await deps.db.rpc<{ meta?: Record<string, any>; error?: string }>('aro_asset_model_meta', {
    p_user: user, p_id: assetId, p_patch: { converting: null, ...(files.length ? { files } : {}) },
  });
  if (!files.length) {
    const why = String(r.output ?? '').split('\n')[0].slice(0, 200);
    return { status: 'failed', error: `The conversion didn't work${why ? `: ${why}` : '.'}` };
  }
  return { status: 'done', files: await signFiles(deps.storage, user, saved?.meta?.files ?? files) };
}
