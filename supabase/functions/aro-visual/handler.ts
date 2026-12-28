// aro-visual: help with real things through photos and a project that is remembered (docs/VISUAL_INTELLIGENCE.md).
//
// POST JSON { action, ... }, Firebase sign-in:
//   list          { archived? }                          → { projects }
//   create        { name?, project_id?, category?, equipment?, problem? }  → { visual }
//   get           { id }                                 → { visual, resume, cautions }   (photos with links for the newest 24)
//   update        { id, name?, category?, equipment?, problem?, status? }  → { visual }
//   turn          { id? | project_id?, turn_id, message?, images?: [{ mimeType, data }], taken?: camera|live|upload,
//                   focus?: { image_id, box }, compare_with?: [image ids], provider?, model?, apiKey? }  → SSE:
//                     status | project { id, name } | say (more words) | result { visual, notes, cautions, suggest_solved } | error
//   live          { id?, turn_id, message, images?: [one], watching?, said?: [{ role: user|aro, text }] }  → SSE: a spoken answer.
//                     watching: nobody asked. first: the camera has just gone on, ARO speaks first; lang: the device's language;
//                     about: the project it is about (read only: a look nobody asked for is never stored).
//                     Just talk: live { mode: talk, lang } | say | done. Nothing of it is stored.
//                     Real work: live { mode: work, category, lang }, then the events of a turn in a new project. With an id: a turn.
//   circuit_read  { images: [1 to 4], message?, said? }  → SSE: status | reading { seen, design, brief, summary, cautions } | error
//                     Electronics Studio: what a design may take from pictures. Nothing is stored but ARO Vision's report.
//   ready         {}                                     → { ready }       (sent before the first words: the next answer starts sooner)
//   photo_urls    { ids }                                → { urls }        (≤ 50)
//   photo_delete  { id }                                 → { deleted }     (with its marks and its Library file)
//   record_correct { visual_id, id, text?, status?, body? } | record_delete { id }    → { visual }
//   mark_save     { id? | image_id, kind?, label?, box?, status? } | mark_delete { id }  → { visual }
//   report        { id, format: pdf|docx|md }            → { url, asset_id, title }  (also saved in the Library)
//   export        { id }                                 → { visual }      (everything ARO remembers, as JSON)
//   delete        { id, photos? }                        → { deleted }     (photos: also from the Library)
//   skills        {}                                     → { skills }
//
// Photos are looked at by the Vision Gateway (any model), so nothing here depends on one provider. What may be
// remembered is decided in _shared/visual/turn.ts and by the database, never by a model.

import { canTryNext } from '../_shared/aro.ts';
import { aroIsFunded, aroThinkers, looksToday } from '../_shared/aro_thinkers.ts';
import { gate, GateError, type GateResult, logUsage } from '../_shared/cost.ts';
import { type Db, dbFromEnv } from '../_shared/db.ts';
import { sharedMind } from '../_shared/shared_mind.ts';
import { aboutElectronics } from '../_shared/electronics/ask.ts';
import { partsInMessage, partsNote } from '../_shared/parts/help.ts';
import { refund } from '../_shared/entitlements.ts';
import type { VerifiedUser } from '../_shared/firebase-auth.ts';
import { hasFreeAccess } from '../_shared/free_access.ts';
import { CORS_HEADERS, errorResponse, jsonResponse, keepAlive, SSE_DONE, SSE_HEADERS, sseFrame } from '../_shared/http.ts';
import { streamChat } from '../_shared/llm/chat_stream.ts';
import { talkStream } from '../_shared/llm/talk_stream.ts';
import { seesImages } from '../_shared/llm/tool_chat.ts';
import { resolveEndpoints } from '../_shared/llm/providers.ts';
import { type Endpoint, isProviderId, PROVIDER_LIST_TEXT, ProviderError, type StreamEvent } from '../_shared/llm/types.ts';
import { keyForRequest } from '../_shared/provider_keys.ts';
import { type StorageApi, storageFromEnv } from '../_shared/storage.ts';
import { serviceTermsNeeded } from '../_shared/terms.ts';
import { parseUserImages } from '../_shared/vision/agent.ts';
import { partOf, type Picture, preparePictures, VisionGateway } from '../_shared/vision/gateway.ts';
import { base64Of, bytesOf, inspectPicture } from '../_shared/vision/image_info.ts';
import { type Box, canDecode, cropPicture, decodePicture, widen } from '../_shared/vision/pixels.ts';
import { unitOf } from '../_shared/visual/measure.ts';
import { photoQuality, partsOf, reportInPicture, validBox } from '../_shared/visual/marks.ts';
import { dangerousWork, deviceLanguage, type LiveMode, livePrompt, type Look, momentIn, readHead, saidBefore, SPOKEN } from '../_shared/visual/live.ts';
import { spokenParts } from '../_shared/visual/play.ts';
import { asksToContinue, resumeText, stateOf, summaryOf, type VisualImage, type VisualProject, type VisualProjectFull } from '../_shared/visual/records.ts';
import { speechLanguage, speechText, unitsAloud } from '../_shared/voice.ts';
import { cautions, hazardIn, usedOnPatients } from '../_shared/visual/safety.ts';
import { categoryOf, pickSkills, VISUAL_SKILLS } from '../_shared/visual/skills.ts';
import { answerLanguage, inChosenLanguage, isPidgin } from '../_shared/languages.ts';
import { checkReply, corrected, everydayProject, hazardOf, needsStrongModel, SayStream, type TurnInput, type TurnPhoto, turnPrompt } from '../_shared/visual/turn.ts';

export interface VisualDeps {
  verify: (req: Request) => Promise<VerifiedUser | null>;
  env?: (name: string) => string | undefined;
  fetchImpl?: typeof fetch;
  db?: Db | null;
  storage?: StorageApi | null;
  now?: () => number;
  requireTerms?: boolean;
}

const BUCKET = 'aro-assets';
const URL_SECONDS = 3_600;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const MAX_MESSAGE = 8_000;
const ANSWER_TOKENS = 1_400;
const LIVE_TOKENS = 600;
/** Looks through the camera that ARO leaves for the user's own questions, each day. */
const KEEP_LOOKS = 3;
const ANSWER_TIMEOUT_MS = 70_000;
/** Longest wait for the first word when somebody is talking with ARO; a picture takes longer to read. */
const FIRST_WORD_MS = 7_000, FIRST_WORD_SEEING_MS = 11_000;
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };

class Refused extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/** A database answer, or its own message to the user. */
async function call<T extends Record<string, unknown>>(db: Db, fn: string, args: Record<string, unknown>): Promise<T> {
  const out = await db.rpc<T & { error?: string }>(fn, args);
  if (out?.error) throw new Refused(out.error, /not found/i.test(out.error) ? 404 : 400);
  return out;
}

export async function loadVisual(db: Db, user: string, id: unknown, turns = 60): Promise<VisualProjectFull> {
  if (!isId(id)) throw new Refused('Which visual project? Its id is missing.');
  const v = await db.rpc<VisualProjectFull | null>('aro_visual_get', { p_user: user, p_id: id, p_turns: turns });
  if (!v) throw new Refused('This visual project was not found.', 404);
  return v;
}

/** Works out where the work stands from the records, and keeps it with the project. */
async function settle(db: Db, user: string, id: string): Promise<VisualProjectFull> {
  const v = await loadVisual(db, user, id);
  v.state = stateOf(v, v.records);
  v.summary = summaryOf(v);
  await db.rpc('aro_visual_state_set', { p_user: user, p_id: id, p_state: v.state, p_summary: v.summary });
  return v;
}

async function photoLinks(db: Db, storage: StorageApi | null, user: string, images: Pick<VisualImage, 'id' | 'asset_id'>[]): Promise<Record<string, string>> {
  if (!storage) return {};
  const got = await Promise.all(images.map(async (i) => {
    try {
      const f = await db.rpc<{ bucket: string; path: string } | null>('aro_asset_file', { p_user: user, p_id: i.asset_id });
      return f ? [i.id, await storage.signedDownloadUrl(f.bucket, f.path, URL_SECONDS)] as const : null;
    } catch {
      return null;
    }
  }));
  return Object.fromEntries(got.filter((g) => g !== null));
}

/** What the apps get: no hashes, and the reports only in short. */
async function forApp(db: Db, storage: StorageApi | null, user: string, v: VisualProjectFull) {
  const urls = await photoLinks(db, storage, user, v.images.slice(-24));
  const parts = spokenParts(v.turns, v.annotations);
  return {
    ...v,
    turns: v.turns.map((t, i) => (parts[i].length ? { ...t, parts: parts[i] } : t)),
    images: v.images.map(({ hash: _h, report, ...i }) => ({
      ...i, ...(urls[i.id] ? { url: urls[i.id] } : {}),
      report: report ? { kind: report.kind, summary: report.summary, text: report.text.map((t) => t.text).slice(0, 60), unsure: report.unsure.slice(0, 10) } : null,
    })),
    resume: resumeText(v),
    cautions: cautions(v.hazard, usedOnPatients(`${v.equipment} ${v.problem}`) || v.category === 'medical_equipment', everydayProject(v)),
  };
}

async function deleteAsset(db: Db, storage: StorageApi | null, user: string, id: string): Promise<void> {
  const out = await db.rpc<{ files?: { bucket: string; path: string }[] }>('aro_asset_delete', { p_user: user, p_id: id });
  for (const f of out?.files ?? []) await storage?.remove(f.bucket, [f.path]);
}

export async function handleRequest(req: Request, deps: VisualDeps): Promise<Response> {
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
  if (!db) return errorResponse("Visual projects aren't set up on this server yet.", 503);
  const storage = deps.storage === undefined ? storageFromEnv(env, deps.fetchImpl) : deps.storage;
  const uid = user.uid;
  const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : undefined);

  try {
    switch (body?.action) {
      case 'list':
        return jsonResponse({ projects: await db.rpc<VisualProject[]>('aro_visual_list', { p_user: uid, p_archived: body.archived === true }) });
      case 'create':
      case 'update': {
        if (body.action === 'update' && !isId(body.id)) throw new Refused('Which visual project? Its id is missing.');
        const p: Record<string, unknown> = {};
        for (const [k, max] of [['name', 120], ['category', 40], ['equipment', 300], ['problem', 1000], ['status', 20]] as const) {
          const t = text(body[k], max);
          if (t !== undefined) p[k] = t;
        }
        if (isId(body.project_id)) p.project_id = body.project_id;
        const saved = await call<{ visual: VisualProject }>(db, 'aro_visual_save', { p_user: uid, p_id: body.action === 'update' ? body.id : null, p });
        return jsonResponse({ visual: await forApp(db, storage, uid, await settle(db, uid, saved.visual.id)) });
      }
      case 'get':
        return jsonResponse({ visual: await forApp(db, storage, uid, await loadVisual(db, uid, body.id)) });
      case 'photo_urls': {
        const ids = (Array.isArray(body.ids) ? body.ids : []).filter(isId).slice(0, 50);
        const v = await loadVisual(db, uid, body.id, 0);
        return jsonResponse({ urls: await photoLinks(db, storage, uid, v.images.filter((i) => ids.includes(i.id))), expires_in: URL_SECONDS });
      }
      case 'photo_delete': {
        if (!isId(body.id)) throw new Refused('Which photo?');
        const out = await call<{ asset_id: string; visual_id: string }>(db, 'aro_visual_image_delete', { p_user: uid, p_image: body.id });
        await deleteAsset(db, storage, uid, out.asset_id);
        return jsonResponse({ deleted: true, visual: await forApp(db, storage, uid, await settle(db, uid, out.visual_id)) });
      }
      case 'record_correct': {
        if (!isId(body.id)) throw new Refused('Which record?');
        const value = body.body && typeof body.body === 'object' && !Array.isArray(body.body) ? body.body as Record<string, unknown> : {};
        const kept: Record<string, unknown> = {};
        for (const k of ['value', 'min', 'max', 'tolerance']) if (typeof value[k] === 'number' && Number.isFinite(value[k])) kept[k] = value[k];
        for (const k of ['unit', 'place', 'name', 'instrument']) if (typeof value[k] === 'string') kept[k] = (value[k] as string).trim().slice(0, 80);
        if (typeof kept.unit === 'string') {
          const unit = unitOf(kept.unit);
          if (!unit) throw new Refused(`ARO doesn't know the unit "${kept.unit}". Use one like V, mA, Ω or °C.`);
          kept.unit = unit;
        }
        const v = await loadVisual(db, uid, body.visual_id, 0);
        const old = v.records.find((r) => r.id === body.id);
        if (!old) throw new Refused("This was not found in the project's memory.", 404);
        // A new number is judged again; the old comparison belonged to the old one.
        const fixed = Object.keys(kept).length ? corrected(v, old, kept) : { body: {} };
        const out = await call<{ visual_id: string }>(db, 'aro_visual_record_correct', {
          p_user: uid, p_record: body.id, p: { text: text(body.text, 1500) || fixed.text, status: text(body.status, 20), body: fixed.body },
        });
        return jsonResponse({ visual: await forApp(db, storage, uid, await settle(db, uid, out.visual_id)) });
      }
      case 'record_delete': {
        if (!isId(body.id)) throw new Refused('Which record?');
        const visual = await db.rpc<string | null>('aro_visual_record_delete', { p_user: uid, p_record: body.id });
        if (!visual) throw new Refused("This was not found in the project's memory.", 404);
        return jsonResponse({ deleted: true, visual: await forApp(db, storage, uid, await settle(db, uid, visual)) });
      }
      case 'mark_save': {
        if (body.box !== undefined && !validBox(body.box)) throw new Refused('That place in the photo isn\'t valid.');
        if (!isId(body.id) && !isId(body.image_id)) throw new Refused('Which mark?');
        const out = await call(db, 'aro_visual_annotation_save', {
          p_user: uid, p_id: isId(body.id) ? body.id : null,
          p: { ...(isId(body.image_id) ? { image_id: body.image_id } : {}), ...(body.box ? { box: body.box } : {}), kind: text(body.kind, 12), label: text(body.label, 120), explanation: text(body.explanation, 600), status: text(body.status, 12) },
        });
        return jsonResponse({ mark: out });
      }
      case 'mark_delete':
        if (!isId(body.id)) throw new Refused('Which mark?');
        return jsonResponse({ deleted: await db.rpc('aro_visual_annotation_delete', { p_user: uid, p_id: body.id }) });
      case 'delete': {
        if (!isId(body.id)) throw new Refused('Which visual project?');
        const out = await call<{ assets: string[] }>(db, 'aro_visual_delete', { p_user: uid, p_id: body.id });
        if (body.photos === true) for (const a of out.assets) await deleteAsset(db, storage, uid, a);
        return jsonResponse({ deleted: true, photos_deleted: body.photos === true ? out.assets.length : 0 });
      }
      case 'export': {
        const v = await loadVisual(db, uid, body.id, 400);
        return jsonResponse({ visual: { ...v, images: v.images.map(({ hash: _h, ...i }) => i) } });
      }
      case 'report': {
        if (!['pdf', 'docx', 'md'].includes(body.format)) throw new Refused('Choose PDF, Word or text.');
        if (!storage) throw new Refused("Files aren't set up on this server yet.", 503);
        const v = await loadVisual(db, uid, body.id, 0);
        const { makeReport } = await import('../_shared/visual/report.ts');
        const report = await makeReport(v, body.format, async (i: VisualImage) => {
          const f = await db.rpc<{ bucket: string; path: string } | null>('aro_asset_file', { p_user: uid, p_id: i.asset_id });
          return f ? (await storage.download(f.bucket, f.path, 12_000_000)).body : null;
        }, new Date(deps.now?.() ?? Date.now()));
        const path = `${uid}/visual/${v.id}/report-${crypto.randomUUID()}.${body.format}`;
        await storage.upload(BUCKET, path, report.bytes, report.mime);
        const saved = await call<{ asset: { id: string } }>(db, 'aro_asset_save', {
          p_user: uid,
          p: {
            project_id: v.project_id, kind: body.format === 'md' ? 'text' : 'document', title: report.title, source: 'studio', source_ref: `visual-report:${v.id}:${body.format}`,
            version: { storage_bucket: BUCKET, storage_path: path, mime: report.mime, bytes: report.bytes.length, meta: { visual_id: v.id, refs: report.refs, ext: body.format }, ...(body.format === 'md' ? { text: report.markdown } : {}) },
            links: v.images.slice(-20).map((i) => ({ to_asset: i.asset_id, relation: 'uses' })),
          },
        });
        return jsonResponse({ url: await storage.signedDownloadUrl(BUCKET, path, URL_SECONDS), asset_id: saved.asset.id, title: report.title, notes: report.notes });
      }
      case 'skills':
        return jsonResponse({ skills: VISUAL_SKILLS.map(({ triggers: _t, steps: _s, ...s }) => s) });
      case 'ready': {
        // What every live answer needs and what doesn't change between two sentences.
        const free = await Promise.all([hasFreeAccess(db, user, env), deps.requireTerms ? serviceTermsNeeded(db, uid) : null, aroIsFunded(env, deps.fetchImpl)]);
        return jsonResponse({ ready: free.length === 3 });
      }
      case 'turn':
        return await turn(body, { ...deps, env, db, storage, user });
      case 'circuit_read':
        return await circuitRead(body, { ...deps, env, db, storage, user });
      case 'live':
        return await live(body, { ...deps, env, db, storage, user });
      default:
        return errorResponse('Unknown action.', 400);
    }
  } catch (err) {
    if (err instanceof Refused) return errorResponse(err.message, err.status);
    if (err instanceof ProviderError) return errorResponse(err.message, err.status);
    console.error('aro-visual failed:', err instanceof Error ? err.message : err);
    return errorResponse('Something went wrong. Try again.', 500);
  }
}

interface TurnDeps extends VisualDeps {
  env: (name: string) => string | undefined;
  db: Db;
  storage: StorageApi | null;
  user: VerifiedUser;
}

/** `from`: this turn began in ARO Live, which already checked the limits and knows the field of work. */
async function turn(body: any, deps: TurnDeps, from?: { limits: GateResult; category: string; lead: Record<string, unknown> }): Promise<Response> {
  const { env, db, storage, user } = deps;
  const uid = user.uid;
  const provider = body.provider ?? 'aro';
  if (!isProviderId(provider)) throw new Refused(`provider must be one of: ${PROVIDER_LIST_TEXT}`);
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (message.length > MAX_MESSAGE) throw new Refused('That message is too long. Shorten it, or send it in parts.');
  const images = parseUserImages(body.images);
  if (typeof images === 'string') throw new Refused(images);
  const compare = (Array.isArray(body.compare_with) ? body.compare_with : []).filter(isId).slice(0, 2) as string[];
  const focus = body.focus && isId(body.focus.image_id) && validBox(body.focus.box) ? body.focus as { image_id: string; box: Box } : null;
  if (!message && !images.length && !focus) throw new Refused('Send a photo or write what you need.');
  const prepared = await preparePictures(images);
  if (typeof prepared === 'string') throw new Refused(prepared);
  if (images.length && !storage) throw new Refused("Photos can't be saved on this server yet.", 503);
  const taken = ['camera', 'live', 'upload'].includes(body.taken) ? body.taken : 'upload';
  const turnId = isId(body.turn_id) ? body.turn_id : crypto.randomUUID();

  if (deps.requireTerms) {
    const needed = await serviceTermsNeeded(db, uid);
    if (needed) return jsonResponse(needed, 403);
  }
  const existing = isId(body.id) ? await loadVisual(db, uid, body.id) : null;

  // "Let's continue" is answered from the memory: exact, at once, and free.
  if (existing && !prepared.length && !focus && !compare.length && existing.records.length && asksToContinue(message)) {
    const say = resumeText(existing);
    await call(db, 'aro_visual_apply', { p_user: uid, p_id: existing.id, p: { turn_id: turnId, user: { text: message }, aro: { text: say, data: { from: 'memory' } } } });
    const visual = await forApp(db, storage, uid, await settle(db, uid, existing.id));
    return stream((send) => {
      send({ type: 'project', id: existing.id, name: visual.name });
      send({ type: 'say', text: say });
      send({ type: 'result', visual, notes: [], cautions: visual.cautions, suggest_solved: false, from: 'memory', ...(body.spoken === true ? { spoken: aloud([say]) } : {}) });
      return Promise.resolve();
    });
  }

  let limits: GateResult;
  try {
    limits = from?.limits ?? await gate(db, uid, provider === 'aro', await hasFreeAccess(db, user, env));
  } catch (err) {
    if (err instanceof GateError) return errorResponse(err.message, 429);
    throw err;
  }

  // Made only now, so that a refused first message leaves no empty project behind.
  let project: VisualProjectFull = existing ?? await call<{ visual: VisualProject }>(db, 'aro_visual_save', {
    p_user: uid, p_id: null, p: { ...(isId(body.project_id) ? { project_id: body.project_id } : {}), ...(from && from.category !== 'general' ? { category: from.category } : {}) },
  }).then((made) => loadVisual(db, uid, made.visual.id));

  return stream(async (send) => {
    const traceId = crypto.randomUUID();
    const admin = limits.admin === true;
    if (from) send(from.lead);
    send({ type: 'project', id: project.id, name: project.name });

    // Who thinks. The user's own model when they chose one; else ARO, the stronger one only for work that needs it.
    const own: Endpoint[] = provider === 'aro' ? [] : resolveEndpoints(provider, body.model, await keyForRequest(db, uid, provider, body.apiKey, env), 'chat', env);
    const reader: Endpoint = own[0] ?? { provider: 'aro', kind: 'openai', baseUrl: '', apiKey: '', model: 'aro-1.5', servedBy: 'aro' };
    let visionUsed = false;
    const gateway = new VisionGateway(reader, {
      db, user: uid, admin, env, fetchImpl: deps.fetchImpl, surface: 'visual', traceId, conversationId: project.id, onStatus: (t) => send({ type: 'status', text: t }),
      log: (c) => {
        if (c.endpoint.provider === 'aro') visionUsed = true;
        return logUsage(db, {
          traceId, userId: uid, surface: 'chat', provider: c.endpoint.provider, aroModel: c.endpoint.provider === 'aro' ? 'aro-vision' : undefined,
          model: c.endpoint.model, servedBy: c.endpoint.servedBy, usage: c.usage, latencyMs: c.latencyMs, status: c.status,
        }, env, deps.fetchImpl);
      },
    });

    const loadPhoto = async (id: string): Promise<{ image: VisualImage; picture: Picture }> => {
      const image = project.images.find((i) => i.id === id);
      const f = image && storage ? await db.rpc<{ bucket: string; path: string } | null>('aro_asset_file', { p_user: uid, p_id: image.asset_id }) : null;
      if (!image || !f) throw new Refused('That photo is no longer in this project.', 404);
      const { body: bytes } = await storage!.download(f.bucket, f.path, 12_000_000);
      const info = inspectPicture(bytes);
      if (typeof info === 'string') throw new Refused(info);
      return { image, picture: { info, data: base64Of(bytes), hash: image.hash } };
    };

    // 1. Look at the photos, keep them, and check the photos themselves.
    const photos: TurnPhoto[] = [];
    let comparison = '';
    if (prepared.length || compare.length) {
      const before = await Promise.all(compare.map(loadPhoto));
      const all = [...before.map((b) => b.picture), ...prepared].slice(0, 4);
      const started = deps.now?.() ?? Date.now();
      const question = message || 'What is this, and what matters on it for working on it?';
      const context = project.equipment || project.problem ? `${question}\n(Working on: ${[project.equipment, project.problem].filter(Boolean).join('. ').slice(0, 300)})` : question;
      let failed = '';
      const reading = await gateway.read(all, context).catch((err) => { failed = err instanceof Error ? err.message : ''; return null; });
      comparison = reading?.comparison ?? '';
      await gateway.record({ route: reading ? 'read' : 'failed', capability: await gateway.sight(), pictures: all.length, reading: reading ?? undefined, ms: (deps.now?.() ?? Date.now()) - started });
      for (const [k, b] of before.entries()) photos.push({ id: b.image.id, n: b.image.n, report: reading?.reports[k] ?? b.image.report, problems: [] });
      for (const [k, p] of prepared.entries()) {
        const at = before.length + k;
        const report = at < all.length ? reading?.reports[at] ?? null : null;
        let problems: string[] = [];
        let size = { width: p.info.width, height: p.info.height };
        if (p.info.orientation >= 5) size = { width: size.height, height: size.width };
        if (canDecode(p.info)) {
          try {
            problems = photoQuality(decodePicture(bytesOf(p.data)!, p.info)).problems;
          } catch { /* the reader said what it could see */ }
        }
        const known = project.images.find((i) => i.hash === p.hash);
        let assetId = known?.asset_id;
        if (!assetId) {
          const path = `${uid}/visual/${project.id}/${p.hash.slice(0, 40)}.${EXT[p.info.type]}`;
          const bytes = bytesOf(p.data)!;
          await storage!.upload(BUCKET, path, bytes, p.info.type);
          const saved = await call<{ asset: { id: string } }>(db, 'aro_asset_save', {
            p_user: uid,
            p: {
              project_id: project.project_id, kind: 'image', title: (report?.summary.split(/[.\n]/)[0] || 'Photo').slice(0, 120), source: 'studio', source_ref: `visual:${project.id}:${p.hash.slice(0, 32)}`,
              version: { storage_bucket: BUCKET, storage_path: path, mime: p.info.type, bytes: bytes.length, sha256: p.hash, meta: { visual_id: project.id, taken, ...size } },
            },
          });
          assetId = saved.asset.id;
        }
        const image = await call<{ id: string; n: number }>(db, 'aro_visual_image_add', {
          p_user: uid, p_id: project.id,
          p: { asset_id: assetId, hash: p.hash, ...size, taken, caption: report?.summary.slice(0, 400) ?? '', ...(report ? { report } : {}) },
        });
        photos.push({ id: image.id, n: image.n, report, problems });
      }
      if (!reading) {
        // The photos are safe in the project: nothing has to be taken again.
        throw new ProviderError(`${prepared.length ? 'Your photo is saved in the project, but' : 'The photo'} ${prepared.length ? 'it ' : ''}couldn't be read just now. ${failed.slice(0, 300) || 'Try again in a moment.'}`, 502, true);
      }
      if (all.length < before.length + prepared.length) send({ type: 'status', text: 'Only four photos are looked at in one message.' });
    }
    if (focus) {
      // A closer look at the part the user pointed to: only that piece is sent.
      send({ type: 'status', text: 'Looking closer at that part…' });
      const { image, picture } = await loadPhoto(focus.image_id);
      if (!canDecode(picture.info)) throw new ProviderError('ARO can\'t zoom into this kind of file. Send a closer photo instead.', 400, false);
      const area = widen(focus.box);
      const cut = cropPicture(decodePicture(bytesOf(picture.data)!, picture.info), area);
      const [piece] = await preparePictures([{ data: base64Of(cut) }]) as Picture[];
      const reading = await gateway.read([piece], message || 'What is this part, and is anything wrong with it?');
      const report = reportInPicture(reading.reports[0]!, area);
      const at = photos.findIndex((p) => p.id === image.id);
      if (at >= 0) photos.splice(at, 1);
      photos.unshift({ id: image.id, n: image.n, report: { ...report, summary: `A closer look at one part: ${report.summary}` }, problems: [] });
    }

    // 2. Think.
    const parts = partsOf(photos.map((p) => ({ id: p.id, n: p.n, report: p.report })));
    const input: TurnInput = {
      project, message, photos, parts, comparison,
      skills: pickSkills(`${message} ${project.turns.length ? '' : project.problem}`, project.category, photos.length > 0, compare.length > 0),
    };
    const hazard = hazardOf(input);
    const prompt = turnPrompt(input, hazard);
    // The parts they name, or whose marking was read in the photo: their real pins, and the data sheet when there is time for it.
    const marked = photos.flatMap((p) => (p.report ? [p.report.summary, ...p.report.details.filter((d) => d.basis !== 'inferred').map((d) => d.text)] : [])).join('\n');
    const known = await partsInMessage(db, `${message}\n${marked}`.slice(0, 6_000), project.turns.filter((t) => t.role === 'user').map((t) => t.text), project.category === 'electronics' || !!aboutElectronics(message), {
      fetchImpl: deps.fetchImpl, timeoutMs: 7_000, sheets: body.spoken === true ? 0 : 1,
    }).catch((e) => (console.warn('aro-visual: parts lookup failed', e instanceof Error ? e.message : e), null));
    if (known) prompt.user += `\n\n${partsNote(known)}`;
    prompt.system += inChosenLanguage(body.answer_in) + await sharedMind(db, uid, message);
    if (body.spoken === true) prompt.system += `\n\nThe user is talking with you live. In SAY: at most 50 words. ${SPOKEN}`;
    send({ type: 'status', text: 'Thinking it through…' });
    // Somebody is waiting on the phone: the quick model, not a GPU that may be asleep.
    const live = body.spoken === true;
    const paid: { model: string; via?: string }[] = [];
    const endpoints = own.length ? own : await aroThinkers(db, uid, admin, env, deps.fetchImpl, live || needsStrongModel(input, hazard), live || visionUsed, message, paid);
    const words = new SayStream();
    let raw = '';
    let error: unknown;
    for (const [i, e] of endpoints.entries()) {
      const started = Date.now();
      let usage: Extract<StreamEvent, { type: 'usage' }> | undefined;
      const log = (status: 'ok' | 'error') => logUsage(db, {
        traceId, userId: uid, surface: 'chat', provider: e.provider, aroModel: e.provider !== 'aro' ? undefined : e.servedBy === 'runpod' ? 'aro-vision' : 'aro-1.5',
        model: e.model, servedBy: e.servedBy, usage, latencyMs: Date.now() - started, status,
      }, env, deps.fetchImpl);
      try {
        for await (const ev of streamChat(e, [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }], {
          fetchImpl: deps.fetchImpl, maxTokens: ANSWER_TOKENS, signal: AbortSignal.timeout(live ? 30_000 : ANSWER_TIMEOUT_MS),
        })) {
          if (ev.type === 'usage') usage = ev;
          if (ev.type !== 'content') continue;
          raw += ev.text;
          const more = words.add(ev.text);
          if (more) send({ type: 'say', text: more });
        }
        if (!raw.trim()) throw new ProviderError(`${e.model} returned nothing.`, 502, true);
        await log('ok');
        error = undefined;
        break;
      } catch (err) {
        await log('error');
        error = err;
        if (raw.trim() || i === endpoints.length - 1 || !canTryNext(err)) break;
      }
    }
    if (error && !raw.trim()) {
      for (const p of paid) await refund(db, uid, p.model, p.via).catch(() => {});
      throw error;
    }

    // 3. Check, remember, and say where we are.
    const result = checkReply(raw, input);
    await call(db, 'aro_visual_apply', {
      p_user: uid, p_id: project.id,
      p: {
        turn_id: turnId, user: { text: message, image_ids: photos.filter((p) => !compare.includes(p.id)).map((p) => p.id) },
        aro: { text: result.say, data: { notes: result.notes, skills: input.skills.map((s) => s.id) } },
        ...result.payload,
      },
    });
    const visual = await forApp(db, storage, uid, await settle(db, uid, project.id));
    send({
      type: 'result', visual, say: result.say, notes: result.notes, cautions: result.cautions, suggest_solved: result.suggestSolved, ...(error ? { cut: true } : {}),
      ...(body.spoken === true ? { spoken: aloud([result.say, ...result.notes, ...stepSafety(visual, existing)], answerLanguage(body.answer_in) === 'pcm') } : {}),
    });
  });
}

/** What to be careful about in a step that is new in this answer. */
const stepSafety = (now: Pick<VisualProjectFull, 'state' | 'records'>, before: VisualProjectFull | null): string[] =>
  now.state.next_ref && now.state.next_ref !== before?.state.next_ref ? now.records.find((r) => r.ref === now.state.next_ref)?.body.safety ?? [] : [];

/** The checked answer as a voice says it. */
function aloud(lines: string[], pidgin = false): { text: string; lang?: string } {
  const text = speechText(lines.join('\n\n'));
  const heard = speechLanguage(text)?.split('-')[0];
  const lang = isPidgin(text) || (pidgin && heard === 'en') ? 'pcm' : heard;
  return { text: lang === 'en' || lang === 'pcm' ? unitsAloud(text) : text, ...(lang ? { lang } : {}) };
}

/** Only the first line of a live answer. */
const HEAD_ONLY = /^[\s*`"#-]*(?:TALK|WORK|QUIET)\b[^\n.!?]{0,40}\n?\s*$/i;
const DECIDED = /^[\s*`"#-]*WORK\b[^\n]*\n/i;

/** ARO Live: a spoken answer, or a move into an ARO Vision project when there is real work to do. */
async function live(body: any, deps: TurnDeps): Promise<Response> {
  const { env, db, user } = deps;
  const uid = user.uid;
  const arrived = Date.now();
  const watching = body.watching === true;
  if (isId(body.id) && !watching) return await turn({ ...body, spoken: true, taken: 'live' }, deps);
  const message = typeof body.message === 'string' ? body.message.trim() : '';
  if (message.length > 2_000) throw new Refused('That was very long. Say it in parts.');
  const images = parseUserImages(body.images);
  if (typeof images === 'string') throw new Refused(images);
  if (!message && !(watching && images.length)) throw new Refused('Say something first.');
  const [prepared, needed, limits] = await Promise.all([
    preparePictures(images.slice(0, 1)),
    deps.requireTerms ? serviceTermsNeeded(db, uid) : null,
    hasFreeAccess(db, user, env).then((free) => gate(db, uid, true, free)).catch((err) => {
      if (err instanceof GateError) return err;
      throw err;
    }),
  ]);
  if (typeof prepared === 'string') throw new Refused(prepared);
  if (needed) return jsonResponse(needed, 403);
  if (limits instanceof GateError) return errorResponse(limits.message, 429);
  const chosen = answerLanguage(body.answer_in);
  const moment = (lang?: string) => momentIn(lang ?? deviceLanguage(body.lang), chosen);
  const intoProject = (is: { category: string; lang?: string }) =>
    turn({ ...body, id: undefined, spoken: true, taken: 'live' }, deps, { limits, category: is.category, lead: { type: 'live', mode: 'work', ...is, ...(moment(is.lang) ? { moment: moment(is.lang) } : {}) } });
  // Repairs on dangerous things always go where the safety rules are, whatever the model would say.
  if (!watching && dangerousWork(message)) return await intoProject({ category: categoryOf(message) });
  const admin = limits.admin === true;
  const seeing = prepared.length > 0;
  const look: Look | null = watching ? { first: body.first === true, lang: deviceLanguage(body.lang) } : null;
  if (look) {
    const about = isId(body.about) ? body.about : isId(body.id) ? body.id : null;
    if (about) look.project = summaryOf(await loadVisual(db, uid, about, 0)).slice(0, 1_500);
    // The last looks of the day are for the user's own questions.
    if (!look.first && !admin && (await looksToday(db, uid, env)).left < KEEP_LOOKS) {
      return stream(async (send) => { send({ type: 'live', mode: 'quiet' }); send({ type: 'done' }); });
    }
  }
  const paid: { model: string; via?: string }[] = [];
  const giveBack = async () => { for (const p of paid.splice(0)) await refund(db, uid, p.model, p.via).catch(() => {}); };
  // Without a picture the message is counted as one to ARO 1.5, not as a look.
  const endpoints = (await aroThinkers(db, uid, admin, env, deps.fetchImpl, true, !seeing, message, paid)).filter((e) => !seeing || seesImages(e));
  if (seeing) {
    // ARO 1.5 can't see, so it doesn't answer here and isn't counted.
    const unused = paid.filter((p) => p.model !== 'aro-vision');
    paid.splice(0, paid.length, ...paid.filter((p) => p.model === 'aro-vision'));
    for (const p of unused) await refund(db, uid, p.model, p.via).catch(() => {});
  }
  if (!endpoints.length) {
    await giveBack();
    const day = seeing && !admin ? await looksToday(db, uid, env).catch(() => null) : null;
    if (day?.left === 0) throw new ProviderError(`You have used today's ${day.limit} looks through the camera. Turn the video off to go on talking.`, 429, false);
    throw new ProviderError("ARO can't see through the camera right now. Turn the video off to go on talking, or try again later.", 503, true);
  }
  const prompt = livePrompt(saidBefore(body.said), message, seeing, look, answerLanguage(body.answer_in), body.studio === 'electronics' ? 'electronics' : null);
  // A part they name: its real pins from the library, without waiting for a data sheet.
  const named = message ? await partsInMessage(db, message, saidBefore(body.said).filter((s) => s.role === 'user').map((s) => s.text), body.studio === 'electronics' || !!aboutElectronics(message), { sheets: 0 }).catch(() => null) : null;
  if (named) prompt.user += `\n\n${partsNote(named)}`;
  const traceId = crypto.randomUUID();
  const gone = new AbortController();
  const words = talkStream(endpoints, [
    { role: 'system', content: prompt.system },
    { role: 'user', content: seeing ? [{ type: 'text', text: prompt.user }, ...prepared.map(partOf)] : prompt.user },
  ], {
    fetchImpl: deps.fetchImpl, maxTokens: LIVE_TOKENS, signal: gone.signal, hostedMs: seeing ? FIRST_WORD_SEEING_MS : FIRST_WORD_MS, head: HEAD_ONLY, atOnce: DECIDED,
    log: (c) => logUsage(db, {
      traceId, userId: uid, surface: 'chat', provider: c.endpoint.provider, aroModel: seeing ? 'aro-vision' : 'aro-1.5', model: c.endpoint.model, servedBy: c.endpoint.servedBy,
      usage: c.usage, latencyMs: c.ms, status: c.status,
    }, env, deps.fetchImpl),
  });

  // The first line decides where this goes, so it is read before anything is sent.
  let text = '';
  let ended = false;
  try {
    while (!/\S[^\n]*\n/.test(text) && text.length < 400) {
      const next = await words.next();
      if (next.done) { ended = true; break; }
      text += next.value;
    }
  } catch (err) {
    await giveBack();
    throw err;
  }
  const firstMs = Date.now() - arrived;
  text = text.trimStart();
  const cut = text.indexOf('\n');
  const { is, rest } = readHead(cut < 0 ? text : text.slice(0, cut));
  const first = [rest, cut < 0 ? '' : text.slice(cut + 1)].filter(Boolean).join('\n').trimStart();
  if (is.mode === 'work' && !watching) {
    await words.return(undefined);
    await giveBack();
    return await intoProject({ category: is.category, ...(is.lang ? { lang: is.lang } : {}) });
  }
  return stream(async (send) => {
    // A picture nobody asked about never starts a project.
    const mode: LiveMode = is.mode === 'work' ? { mode: 'quiet' } : is;
    send({ type: 'live', ...mode });
    if (mode.mode === 'talk' && first) send({ type: 'say', text: first });
    if (mode.mode === 'quiet') await words.return(undefined);
    else if (!ended) for await (const t of words) send({ type: 'say', text: t });
    send({ type: 'done', first_ms: firstMs });
  }, () => gone.abort());
}

/** Electronics Studio: the parts, connections and figures in the user's pictures, for a design. The user checks them first. */
async function circuitRead(body: any, deps: TurnDeps): Promise<Response> {
  const { env, db, user } = deps;
  const uid = user.uid;
  const images = parseUserImages(body.images);
  if (typeof images === 'string') throw new Refused(images);
  if (!images.length) throw new Refused('Add a picture first.');
  const message = typeof body.message === 'string' ? body.message.trim().slice(0, 4_000) : '';
  // Only the user's own words count as theirs.
  const words = [message, ...saidBefore(body.said).filter((s) => s.role === 'user').map((s) => s.text)].filter(Boolean).join('\n');
  const prepared = await preparePictures(images);
  if (typeof prepared === 'string') throw new Refused(prepared);
  if (deps.requireTerms) {
    const needed = await serviceTermsNeeded(db, uid);
    if (needed) return jsonResponse(needed, 403);
  }
  let limits: GateResult;
  try {
    limits = await gate(db, uid, true, await hasFreeAccess(db, user, env));
  } catch (err) {
    if (err instanceof GateError) return errorResponse(err.message, 429);
    throw err;
  }
  return stream(async (send) => {
    const admin = limits.admin === true;
    const traceId = crypto.randomUUID();
    const log = (c: { endpoint: Pick<Endpoint, 'provider' | 'model' | 'servedBy'>; usage?: any; latencyMs: number; status: 'ok' | 'error' }) => logUsage(db, {
      traceId, userId: uid, surface: 'chat', provider: 'aro', aroModel: 'aro-vision', model: c.endpoint.model, servedBy: c.endpoint.servedBy, usage: c.usage, latencyMs: c.latencyMs, status: c.status,
    }, env, deps.fetchImpl);
    const onStatus = (text: string) => send({ type: 'status', text });
    const gateway = new VisionGateway({ provider: 'aro', kind: 'openai', baseUrl: '', apiKey: '', model: 'aro-1.5', servedBy: 'aro' }, {
      db, user: uid, admin, env, fetchImpl: deps.fetchImpl, surface: 'visual', traceId, onStatus, log: (c) => log(c as any),
    });
    const paid: { model: string; via?: string }[] = [];
    try {
      const { readForDesign } = await import('../_shared/electronics/read_picture.ts');
      const { seen, design, brief, summary } = await readForDesign({
        gateway, pictures: prepared, words, onStatus, fetchImpl: deps.fetchImpl,
        endpoints: () => aroThinkers(db, uid, admin, env, deps.fetchImpl, true, true, words, paid),
        onUsage: (u) => void log({ endpoint: { provider: 'aro', model: u.model, servedBy: u.servedBy }, usage: { input: u.input, output: u.output }, latencyMs: u.latencyMs, status: 'ok' }),
      });
      const about = `${words}\n${summary}\n${seen?.figures.map((f) => `${f.name} ${f.value}`).join('\n') ?? ''}`;
      send({ type: 'reading', seen, design, brief, summary, cautions: seen ? cautions(hazardIn(about), usedOnPatients(about), true) : [] });
    } catch (err) {
      for (const p of paid) await refund(db, uid, p.model, p.via).catch(() => {});
      throw err;
    }
  });
}

function stream(run: (send: (payload: Record<string, unknown>) => void) => Promise<void>, onGone?: () => void): Response {
  let open = true;
  return new Response(new ReadableStream<Uint8Array>({
    async start(controller) {
      const stop = keepAlive(controller);
      // The app may be gone (closed, or the user talked on); a turn in a project is still finished and saved.
      const send = (payload: Record<string, unknown>) => {
        if (!open) return;
        try { controller.enqueue(sseFrame(payload)); } catch { open = false; }
      };
      try {
        await run(send);
      } catch (err) {
        const mine = err instanceof ProviderError || err instanceof Refused;
        if (!mine) console.error('aro-visual turn failed:', err instanceof Error ? err.message : err);
        send({ type: 'error', message: mine ? (err as Error).message : 'Something went wrong. Your photos are kept; try again.' });
      } finally {
        stop();
        if (open) try { controller.enqueue(SSE_DONE); controller.close(); } catch { /* the app is gone */ }
      }
    },
    cancel() {
      open = false;
      onGone?.();
    },
  }), { headers: SSE_HEADERS });
}
