// aro-assets: the user's projects and assets (docs/ARO_PLATFORM_PLAN.md Phase 2).
//
// POST JSON { action, ... }:
//   project_list                                       → { projects }
//   project_save    { id?, name, description? }        → { project }
//   project_import  { projects: [{ legacy_id, name, description? }] }  → { projects }  (idempotent)
//   project_delete  { id }                             → { deleted }   (its assets stay, outside any project)
//   asset_list      { project_id?, kind?, query?, limit?, before? }   → { assets }
//   asset_get       { id }                             → { asset }     (versions, links, full current text)
//   asset_save      { asset_id?, project_id?, kind, title, source, source_ref?,
//                     version: { text? | storage_bucket?+storage_path?, mime, bytes?, meta?, prompt? }, links? }
//                                                      → { asset, version }
//   asset_import    { assets: [asset_save bodies with source_ref] }   → { saved, failed }  (mirroring, ≤ 100)
//   upload_url      { filename, mime, bytes }          → { bucket, path, upload_url }  (PUT the file there, then asset_save)
//   asset_url       { id, version? }                   → { url, mime, expires_in }  (as: 'pdf': a poster's print file, the newest version)
//   film_page       { id, theme?, play? }                → { html, title, steps }  (a step-by-step explanation; a page for a closed frame)
//   poster_urls     { ids }                            → { posters: { id: url }, expires_in }  (video thumbnails, ≤ 50)
//   asset_update    { id, title?, project_id? }        → { asset }
//   asset_delete    { id } | { source, source_ref }    → { deleted }
//   model_files     { id }                             → { files: [{ format, label, use, bytes, url }], converting }
//                     (a 3D model's other formats: FBX, OBJ zip, STL; _shared/model_files.ts)
//   model_convert   { id, formats? }                   → { status: 'done', files } | { status: 'converting' } | { status: 'failed', error }
//                     (makes those formats in the sandbox's Blender; call again without formats to check on it)
//
// Everything is scoped to the signed-in user; the database functions are service_role only.

import type { Db } from '../_shared/db.ts';
import { dbFromEnv } from '../_shared/db.ts';
import type { VerifiedUser } from '../_shared/firebase-auth.ts';
import { CORS_HEADERS, errorResponse, jsonResponse } from '../_shared/http.ts';
import { type StorageApi, storageFromEnv } from '../_shared/storage.ts';
import { gate, gateMessage } from '../_shared/cost.ts';
import { isAdmin } from '../_shared/entitlements.ts';
import { hasFreeAccess } from '../_shared/free_access.ts';
import { filmPage } from '../_shared/explain/page.ts';
import { compile } from '../_shared/explain/scene.ts';
import { storedFilm } from '../_shared/explain/write.ts';
import { convertModel, MODEL_FORMATS, parseFormats, signFiles } from '../_shared/model_files.ts';
import { cloudBlenderEnabled } from '../aro-studio/cloud_blender.ts';

export interface AssetsDeps {
  verify: (req: Request) => Promise<VerifiedUser | null>;
  env?: (name: string) => string | undefined;
  fetchImpl?: typeof fetch;
  db?: Db | null;
  storage?: StorageApi | null;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export const ASSET_KINDS = ['text', 'code', 'image', 'audio', 'video', 'model3d', 'document', 'dataset', 'other'] as const;
const SOURCES = ['chat', 'studio', 'upload', 'agent', 'artifact', 'job'];
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MODEL3D_SIDE_FILES = ['thumbnail.png', 'views.png', 'report.json', 'photo_clean.png', ...Object.values(MODEL_FORMATS).map((f) => f.file)];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** File types the Library accepts (by prefix or exact type). */
const MIME_OK = [/^image\//, /^audio\//, /^video\//, /^text\//, /^model\/gltf/, /^application\/(pdf|json|zip|octet-stream)$/,
  /^application\/vnd\.openxmlformats-officedocument\./, /^application\/msword$/];

export const mimeAllowed = (mime: string) => MIME_OK.some((re) => re.test(mime));

/** A storage-safe file name: letters, digits, dot, dash, underscore; at most 100 characters. */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const cleaned = base.normalize('NFKD').replace(/[^\w.\-]+/g, '_').replace(/^\.+/, '').slice(-100);
  return cleaned || 'file';
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

class BadRequest extends Error {}

/** Checks an asset_save body and adds the text's sha256. Throws BadRequest with a user-facing reason. */
async function assetBody(body: any): Promise<Record<string, unknown>> {
  if (!body || typeof body !== 'object') throw new BadRequest('Missing asset.');
  if (!ASSET_KINDS.includes(body.kind) && !body.asset_id) throw new BadRequest(`kind must be one of: ${ASSET_KINDS.join(', ')}.`);
  if (body.source !== undefined && !SOURCES.includes(body.source)) throw new BadRequest('Unknown source.');
  if (body.asset_id !== undefined && !UUID.test(String(body.asset_id))) throw new BadRequest('Invalid asset id.');
  if (body.project_id && !UUID.test(String(body.project_id))) throw new BadRequest('Invalid project id.');
  const v = body.version && typeof body.version === 'object' ? { ...body.version } : {};
  if (typeof v.text === 'string') {
    v.sha256 = await sha256Hex(v.text);
    v.bytes = new TextEncoder().encode(v.text).length;
    v.mime ||= 'text/plain';
  } else if (typeof v.storage_path === 'string') {
    if (v.storage_bucket !== undefined && !['aro-assets', 'files'].includes(v.storage_bucket)) throw new BadRequest('Unknown storage bucket.');
    if (typeof v.mime !== 'string' || !mimeAllowed(v.mime)) throw new BadRequest('That file type is not supported.');
    if (v.sha256 !== undefined && !/^[0-9a-f]{64}$/.test(String(v.sha256))) delete v.sha256;
  } else {
    throw new BadRequest('An asset needs text or a file.');
  }
  if (v.meta !== undefined && (typeof v.meta !== 'object' || Array.isArray(v.meta) || JSON.stringify(v.meta).length > 8000)) {
    throw new BadRequest('meta must be a small JSON object.');
  }
  const out: Record<string, unknown> = {
    kind: body.kind, title: typeof body.title === 'string' ? body.title.slice(0, 200) : undefined,
    source: body.source ?? 'chat', version: v,
  };
  if (body.asset_id) out.asset_id = body.asset_id;
  if ('project_id' in body) out.project_id = body.project_id || null;
  if (typeof body.source_ref === 'string' && body.source_ref) out.source_ref = body.source_ref.slice(0, 200);
  if (Array.isArray(body.links)) {
    out.links = body.links.slice(0, 20).filter((l: any) => l && UUID.test(String(l.to_asset)))
      .map((l: any) => ({ to_asset: l.to_asset, to_version: Number.isInteger(l.to_version) ? l.to_version : undefined, relation: l.relation }));
  }
  return out;
}

/** Turns an { error } result from a database function into a 4xx. */
function result(out: any, okKey?: string): Response {
  if (out && typeof out === 'object' && 'error' in out) return errorResponse(String(out.error), out.error === 'Asset not found.' || out.error === 'Project not found.' ? 404 : 400);
  return jsonResponse(okKey ? { [okKey]: out } : out);
}

export async function handleRequest(req: Request, deps: AssetsDeps): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS_HEADERS });
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);
  const user = await deps.verify(req);
  if (!user) return errorResponse('Unauthorized', 401);
  let body: any;
  try {
    body = await req.json();
  } catch {
    return errorResponse('Invalid JSON body', 400);
  }
  const env = deps.env ?? ((name: string) => Deno.env.get(name));
  const db = deps.db === undefined ? dbFromEnv(env) : deps.db;
  if (!db) return errorResponse("Projects and the Library aren't set up on the server yet.", 503);
  const storage = () => {
    const s = deps.storage === undefined ? storageFromEnv(env, deps.fetchImpl) : deps.storage;
    if (!s) throw new BadRequest('File storage is not set up on the server yet.');
    return s;
  };
  const uid = user.uid;
  const id = () => {
    if (typeof body.id !== 'string' || !UUID.test(body.id)) throw new BadRequest('Invalid id.');
    return body.id as string;
  };

  try {
    switch (body?.action) {
      case 'project_list':
        return jsonResponse({ projects: await db.rpc('aro_project_list', { p_user: uid }) });
      case 'project_save':
        return result(await db.rpc('aro_project_save', {
          p_user: uid, p_id: body.id ? id() : null, p_name: String(body.name ?? ''), p_description: String(body.description ?? ''), p_legacy_id: null,
        }));
      case 'project_import': {
        const items = Array.isArray(body.projects) ? body.projects.slice(0, 200) : [];
        const projects = [];
        for (const p of items) {
          if (!p || typeof p.legacy_id !== 'string' || !p.legacy_id) continue;
          const out: any = await db.rpc('aro_project_save', {
            p_user: uid, p_id: null, p_name: String(p.name ?? '').slice(0, 120) || 'Untitled project',
            p_description: String(p.description ?? ''), p_legacy_id: p.legacy_id.slice(0, 128),
          });
          if (out?.project) projects.push(out.project);
        }
        return jsonResponse({ projects });
      }
      case 'project_delete':
        return jsonResponse({ deleted: await db.rpc('aro_project_delete', { p_user: uid, p_id: id() }) });

      case 'asset_list': {
        const filter: Record<string, unknown> = {};
        if (body.project_id) {
          if (!UUID.test(String(body.project_id))) throw new BadRequest('Invalid project id.');
          filter.project_id = body.project_id;
        }
        if (body.kind) {
          if (!ASSET_KINDS.includes(body.kind)) throw new BadRequest('Unknown kind.');
          filter.kind = body.kind;
        }
        if (typeof body.query === 'string' && body.query.trim()) filter.query = body.query.trim().slice(0, 100);
        if (Number.isInteger(body.limit)) filter.limit = body.limit;
        if (typeof body.before === 'string' && !Number.isNaN(Date.parse(body.before))) filter.before = body.before;
        return jsonResponse({ assets: await db.rpc('aro_asset_list', { p_user: uid, p_filter: filter }) });
      }
      case 'asset_get': {
        const asset = await db.rpc('aro_asset_get', { p_user: uid, p_id: id() });
        return asset ? jsonResponse({ asset }) : errorResponse('Asset not found.', 404);
      }
      case 'asset_save':
        return result(await db.rpc('aro_asset_save', { p_user: uid, p: await assetBody(body) }));
      case 'asset_import': {
        const items = Array.isArray(body.assets) ? body.assets.slice(0, 100) : [];
        let saved = 0;
        const failed: { source_ref?: string; error: string }[] = [];
        for (const item of items) {
          try {
            if (typeof item?.source_ref !== 'string' || !item.source_ref) throw new BadRequest('source_ref is required to import.');
            const out: any = await db.rpc('aro_asset_save', { p_user: uid, p: await assetBody(item) });
            if (out?.error) failed.push({ source_ref: item.source_ref, error: out.error });
            else saved++;
          } catch (err) {
            failed.push({ source_ref: item?.source_ref, error: err instanceof BadRequest ? err.message : 'Could not save.' });
          }
        }
        return jsonResponse({ saved, failed });
      }
      case 'upload_url': {
        const mime = String(body.mime ?? '');
        const bytes = Number(body.bytes);
        if (!mimeAllowed(mime)) throw new BadRequest('That file type is not supported.');
        if (!Number.isFinite(bytes) || bytes <= 0) throw new BadRequest('bytes is required.');
        if (bytes > MAX_FILE_BYTES) return errorResponse('Files can be up to 50 MB.', 413);
        const path = `${uid}/${crypto.randomUUID()}/${safeFileName(String(body.filename ?? 'file'))}`;
        const uploadUrl = await storage().signedUploadUrl('aro-assets', path);
        return jsonResponse({ bucket: 'aro-assets', path, upload_url: uploadUrl });
      }
      case 'asset_url': {
        if (body.as === 'pdf') {
          const asset: any = await db.rpc('aro_asset_get', { p_user: uid, p_id: id() });
          const path = asset?.meta?.pdf_path;
          // Only what a poster job of this user wrote.
          if (asset?.source !== 'job' || typeof path !== 'string' || path.includes('..') || !path.startsWith(`${uid}/images/`) || !path.endsWith('/poster.pdf')) return errorResponse('There is no PDF of this.', 404);
          return jsonResponse({ url: await storage().signedDownloadUrl('aro-assets', path, 3600), mime: 'application/pdf', expires_in: 3600 });
        }
        // For showing on a screen: the small copy of a large picture (aro-jobs/image_engine.ts previewFor), else the file itself.
        if (body.as === 'small') {
          const asset: any = await db.rpc('aro_asset_get', { p_user: uid, p_id: id() });
          const path = asset?.meta?.thumbnail_path;
          if (asset?.source === 'job' && typeof path === 'string' && !path.includes('..') && path.startsWith(`${uid}/images/`) && path.endsWith('/preview.jpg')) {
            return jsonResponse({ url: await storage().signedDownloadUrl('aro-assets', path, 3600), mime: 'image/jpeg', expires_in: 3600 });
          }
        }
        const version = Number.isInteger(body.version) ? body.version : null;
        const file: any = await db.rpc('aro_asset_file', { p_user: uid, p_id: id(), p_version: version });
        if (!file) return errorResponse('That asset has no file.', 404);
        const url = await storage().signedDownloadUrl(file.bucket, file.path, 3600);
        return jsonResponse({ url, mime: file.mime, expires_in: 3600 });
      }
      case 'film_page': {
        const asset: any = await db.rpc('aro_asset_get', { p_user: uid, p_id: id() });
        if (!asset) return errorResponse('Asset not found.', 404);
        let film = storedFilm(asset.meta);
        if (!film) return errorResponse('There is no explanation to play here.', 404);
        // Only what an ARO job made can say that tools measured it.
        if (asset.source !== 'job') film = { ...film, scenes: film.scenes.map((s) => ({ ...s, basis: 'concept' as const })) };
        return jsonResponse({
          html: filmPage(compile(film, { theme: body.theme === 'light' ? 'light' : 'dark' }), body.play === true), title: film.title,
          steps: film.scenes.map((s) => ({ title: s.title, say: s.say, basis: s.basis ?? 'concept' })),
        });
      }
      case 'poster_urls': {
        // Poster frames of video assets, for thumbnails: { posters: { [asset id]: signed url } } (up to 50 per call).
        const ids = Array.isArray(body.ids) ? [...new Set(body.ids.filter((x: unknown) => typeof x === 'string' && UUID.test(x)))].slice(0, 50) : [];
        if (!ids.length) return jsonResponse({ posters: {}, expires_in: 3600 });
        const paths: Record<string, string> = (await db.rpc('aro_asset_posters', { p_user: uid, p_ids: ids })) ?? {};
        const store = storage();
        const posters: Record<string, string> = {};
        await Promise.all(Object.entries(paths).map(async ([assetId, path]) => {
          // Belt and braces: the SQL already keeps only paths in the user's own folder.
          if (typeof path !== 'string' || !path.startsWith(`${uid}/`) || path.includes('..')) return;
          try {
            posters[assetId] = await store.signedDownloadUrl('aro-assets', path, 3600);
          } catch {
            // A missing poster just means no thumbnail.
          }
        }));
        return jsonResponse({ posters, expires_in: 3600 });
      }
      case 'model_files': {
        const model = await db.rpc<{ meta: Record<string, any> } | null>('aro_asset_model', { p_user: uid, p_id: id() });
        if (!model) return errorResponse('Model not found.', 404);
        return jsonResponse({
          files: await signFiles(storage(), uid, model.meta?.files), converting: !!model.meta?.converting,
          can_convert: cloudBlenderEnabled(env),
        });
      }
      case 'model_convert': {
        if (!cloudBlenderEnabled(env)) return errorResponse("Converting 3D models isn't switched on yet.", 503);
        const formats = parseFormats(body.formats);
        if (body.formats !== undefined && !formats.length) throw new BadRequest('Choose FBX, OBJ or STL.');
        if (formats.length) {
          // Each new conversion uses the sandbox, so it counts against the user's request limits.
          const g = await gate(db, uid, false, await hasFreeAccess(db, user, env));
          if (!g.allowed) return errorResponse(gateMessage(g), 429);
        }
        const out = await convertModel(uid, id(), formats, {
          db, storage: storage(), now: deps.now ?? Date.now,
          sandbox: { env, fetchImpl: deps.fetchImpl, now: deps.now, sleep: deps.sleep },
        });
        return out.status === 'failed' && out.error === 'Model not found.' ? errorResponse(out.error, 404) : jsonResponse(out);
      }
      case 'asset_update': {
        const patch: Record<string, unknown> = {};
        if (typeof body.title === 'string') patch.title = body.title;
        if ('project_id' in body) {
          if (body.project_id && !UUID.test(String(body.project_id))) throw new BadRequest('Invalid project id.');
          patch.project_id = body.project_id || null;
        }
        return result(await db.rpc('aro_asset_update', { p_user: uid, p_id: id(), p_patch: patch }));
      }
      case 'asset_delete': {
        let assetId: string | null;
        if (typeof body.source_ref === 'string' && body.source_ref) {
          // Deleting by the record it mirrors (a removed file); nothing mirrored is fine.
          assetId = await db.rpc<string | null>('aro_asset_by_ref', { p_user: uid, p_source: String(body.source ?? 'upload'), p_ref: body.source_ref });
          if (!assetId) return jsonResponse({ deleted: false });
        } else {
          assetId = id();
        }
        const out: any = await db.rpc('aro_asset_delete', { p_user: uid, p_id: assetId });
        if (out?.error) return result(out);
        // Only files in our own bucket are removed; uploads in "files" stay with the Files screen.
        const own: string[] = (out.files ?? []).filter((f: any) => f.bucket === 'aro-assets').map((f: any) => f.path);
        // A 3D model's files sit next to it (aro-jobs/model3d_engine.ts pathsFor): they go with it.
        for (const path of [...own]) {
          const m = /^([^/]+)\/3d\/([^/]+)\/model\.glb$/.exec(path);
          if (m && m[1] === uid) own.push(...MODEL3D_SIDE_FILES.map((name) => `${m[1]}/3d/${m[2]}/${name}`));
        }
        // So do a poster's PDF and its small picture (aro-jobs/poster_engine.ts posterPaths).
        for (const path of [...own]) {
          const m = /^([^/]+)\/images\/([^/]+)\/poster\.png$/.exec(path);
          if (m && m[1] === uid) own.push(...['poster.pdf', 'image.png'].map((name) => `${m[1]}/images/${m[2]}/${name}`));
        }
        // And the small copy of an ARO Image 2.0 picture.
        for (const path of [...own]) {
          const m = /^([^/]+)\/images\/([^/]+)\/image\.png$/.exec(path);
          if (m && m[1] === uid && !own.includes(`${m[1]}/images/${m[2]}/poster.png`)) own.push(`${m[1]}/images/${m[2]}/preview.jpg`);
        }
        if (own.length) {
          try {
            await storage().remove('aro-assets', own);
          } catch (err) {
            console.warn('asset file cleanup failed:', err instanceof Error ? err.message : err);
          }
        }
        return jsonResponse({ deleted: true });
      }
      default:
        return errorResponse('Unknown action.', 400);
    }
  } catch (err) {
    if (err instanceof BadRequest) return errorResponse(err.message, 400);
    console.error('aro-assets failed:', err instanceof Error ? err.message : err);
    return errorResponse('Something went wrong. Try again.', 500);
  }
}
