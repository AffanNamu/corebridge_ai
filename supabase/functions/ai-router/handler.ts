// ai-router: streams chat replies from ARO AI's own models or the user's
// own Claude / OpenAI / Gemini / Qwen key, lists models a key can use, and
// returns the user's plan overview. Auth is a Firebase ID token.
//
// Request body (POST, JSON):
//   { action?: 'complete' | 'listModels' | 'overview' | 'usage' | 'warm', provider, model?,
//     messages?, apiKey?, thinkingEnabled?, capability? }
//
// For provider 'aro', `model` is an ARO model id ('aro-1.5', 'aro-code',
// 'aro-research', 'aro-translate', 'aro-vision') or 'auto' — the central
// router then picks the specialist. Every ARO request is checked against
// the user's plan in Postgres before any model is called.
//
// Cost guardrails (see _shared/cost.ts and docs/COSTS.md): every request is
// rate-limited per plan; ARO requests also respect the daily GPU budget, get
// a per-plan answer-length cap, are fitted to ARO's context window, may be
// answered from the exact-match cache, and every model call is logged with
// tokens, latency and estimated cost under a trace id.
//
// 'complete' replies with SSE frames:
//   data: {"meta": {"servedBy", "model", "traceId", "aroModel"?, "routed"?, "notice"?, "usage"?, "cached"?}}
//   data: {"thinking": "..."}   // reasoning, when the provider exposes it
//   data: {"delta": "..."}      // answer text
//   data: {"error": "..."}
//   data: [DONE]

import { askDesk } from '../_shared/job_desk.ts';
import { ONE_ASSISTANT_RULE } from '../_shared/one_assistant.ts';
import { SPOKEN_INPUT_RULE } from '../_shared/spoken.ts';
import { placeBlock, placeOf } from '../_shared/handover.ts';
import { studioBlock, studioHint } from '../_shared/studio_hint.ts';
import { aboutElectronics, boardRequest, designFromPicture, type DesignKind, designRequest, electronicsBlock, siliconOf } from '../_shared/electronics/ask.ts';
import { readBack } from '../_shared/electronics/picture.ts';
import { type Help as PartHelp, partsBlock, partsInMessage, quoteNote, sheetLinks } from '../_shared/parts/help.ts';
import { wrongQuotes } from '../_shared/parts/sheet.ts';
import { filmChange, filmRequest } from '../_shared/explain/ask.ts';
import { aroThinkers } from '../_shared/aro_thinkers.ts';
import type { VisualProject } from '../_shared/visual/records.ts';
import { mayRecall, recallBlock, recallHint, recallVisual } from '../_shared/visual/recall.ts';
import { practiceBlock, practiceHint, practiceMemory } from '../_shared/practice/recall.ts';
import { looksSpoken, readingBlock, understand } from '../_shared/understand.ts';
import {
  answerIn, codeOf, type ForeignReading, inOwnWords, LANGUAGE_RULE, type LanguageCallOptions, localize, localizePlan, looksForeign, readForeign, WEAK_NOTE,
} from '../_shared/message_language.ts';
import { adlamToLatin, AdlamStream, inAdlam, isAdlam } from '../_shared/adlam.ts';
import { warmAro } from '../_shared/warm.ts';
import { fetchUntil, patientWriter, STILL_WAKING, timeInWorker, watchWaking } from '../_shared/first_word.ts';
import { voiceEnabled } from '../_shared/voice.ts';
import { aroEndpoints, type AroResolution, canTryNext, resolveAro } from '../_shared/aro.ts';
import {
  aroContextTokens,
  cacheable,
  cacheGet,
  cacheKey,
  cachePut,
  fitToContext,
  gate,
  GateError,
  type GateResult,
  logUsage,
  type Usage,
} from '../_shared/cost.ts';
import { computeForChat, mentionsDate } from '../_shared/compute.ts';
import { type Review, REVIEW_RULES, runReview } from '../_shared/review.ts';
import { citationNote, knowledgeBlock, knowledgeSources, notFoundMessage, type Retrieval, retrieve, searchTerms, verifyCitations } from '../_shared/knowledge.ts';
import { extractMemories, hasMemoryCue, kindOf, memoryBlock, MEMORY_OFF_NOTE, parseMemoryCommand } from '../_shared/memory.ts';
import { condenseConversation } from '../_shared/summary.ts';
import { helpBlock, matchHelp, type Overview } from '../_shared/aro_help.ts';
import { verificationMarkdown, verifyAnswer, worthVerifying } from '../_shared/verify.ts';
import { browserTaskRequest, type LastMade, type LibraryModel, matchLibraryFiles, namedFiles, planBlock, type PlanProposal, propose3d, followUpEdit, proposeBrowserTask, proposeElectronics, proposeFilmChange, proposeImage, proposePlan, proposePoster, proposePosterChange, proposeSilicon, splitDocuments, stripPlanBlocks } from '../_shared/orchestrator.ts';
import { posterChange, posterRequest } from '../_shared/poster/ask.ts';
import { MAX_POSTER_PICTURES } from '../_shared/poster/photo.ts';
import { type EarlierPicture, earlierPictures, namesOwnPhoto, whichPicture } from '../_shared/photo_edits.ts';
import { BridgeRegistry } from '../_shared/bridge.ts';
import { imageEnabled, MAX_REFERENCES } from '../aro-jobs/image_engine.ts';
import { cloudFromEnv } from '../_shared/cloud_computer.ts';
import { MUSIC_VIDEO, OWN_MODEL, OWN_SONG, showcaseEnabled } from '../_shared/showcase.ts';
import { cloudBlenderEnabled } from '../aro-studio/cloud_blender.ts';
import { requestCountry, territoryProblem } from '../_shared/territory.ts';
import { type StorageApi, storageFromEnv } from '../_shared/storage.ts';
import { MAX_PHOTO_BYTES, sniffImage } from '../aro-jobs/model3d_engine.ts';
import { type Db, dbFromEnv } from '../_shared/db.ts';
import { serviceTermsNeeded } from '../_shared/terms.ts';
import {
  type AnswerLanguage,
  answerLanguage,
  chosenLanguageBlock,
  ANSWER_LANGUAGES,
  LANGUAGE_RULES,
  languageGrounding,
  languagesIn,
  limitedLanguages,
  sentenceTranslationDirective,
  sentenceTranslationInto,
} from '../_shared/languages.ts';
import {
  formatResults,
  type Page,
  readPage,
  searchQueryFrom,
  type SearchResult,
  sourcesMarkdown,
  WEB_INSTRUCTIONS,
  wantsWeb,
  webSearch,
} from '../_shared/web.ts';
import { isAdmin, overview, refund } from '../_shared/entitlements.ts';
import { hasFreeAccess } from '../_shared/free_access.ts';
import type { VerifiedUser } from '../_shared/firebase-auth.ts';
import { CHAT_MODES, parseChatMode } from '../_shared/chat_modes.ts';
import { discussionBlock, factCheckLines, parseDiscussion, parseSuggestions } from '../_shared/discuss.ts';
import { listToolConnections, loadMcp, reportLine } from '../_shared/connect/mcp_store.ts';
import type { Resolver } from '../_shared/connect/net.ts';
import { asksToOpen, openRepoEvent, repoToOpen, type userRepos } from '../_shared/repo_open.ts';
import { applyMemory, asksToCompact, compactConversation } from '../_shared/conversation_memory.ts';
import { CHAT_READ_NOTE, connectHint, draftsOnlyNote, gatherReads, mailHint, mentionedServers, notConnected, readsBlock, STUDIO_LIMITS } from '../_shared/connect/read_tools.ts';
import type { CatalogEntry } from '../_shared/connect/catalog.ts';
import type { Connection } from '../_shared/integrations/connections.ts';
import { CORS_HEADERS, jsonResponse, keepAlive, SSE_DONE, SSE_HEADERS, sseFrame } from '../_shared/http.ts';
import { plural, siteOf, StepTracker } from '../_shared/steps.ts';
import { clipsEnabled, proposeClips, wantsClips } from '../_shared/clips.ts';
import { KEY_REFUSED, streamChat } from '../_shared/llm/chat_stream.ts';
import { Capability, freeBackups, listModelsWithFree } from '../_shared/llm/list_models.ts';
import { NATIVE_RULE, type PictureAnalysis, REPORT_RULE } from '../_shared/vision/analysis.ts';
import {
  askedPictures, asksAboutPicture, earlierBlock, hasPictures, partOf, type Picture, preparePictures, type Reading, VisionGateway,
  withoutPictures, withPictures, withReading,
} from '../_shared/vision/gateway.ts';
import type { VisionCapability } from '../_shared/vision/capability.ts';
import { providerDisplayName } from '../_shared/llm/openrouter.ts';
import { resolveEndpoints } from '../_shared/llm/providers.ts';
import { modelTrouble, watchModel } from '../_shared/model_watch.ts';
import { ARO_OFFLINE_MESSAGE, pauseService, withoutUnfundedRunpod } from '../_shared/gpu_status.ts';
import { keyForRequest } from '../_shared/provider_keys.ts';
import { type ChatMessage, type ContentPart, type Endpoint, isProviderId, PROVIDER_LIST_TEXT, ProviderError, textOf } from '../_shared/llm/types.ts';

export interface RouterDeps {
  /** The user's repositories, for "open <repository>" (default: listed from their code-host connections). */
  listRepos?: typeof userRepos;
  verify: (req: Request) => Promise<VerifiedUser | null>;
  env?: (name: string) => string | undefined;
  fetchImpl?: typeof fetch;
  /** Entitlements database. Undefined = from env; null = not configured. */
  db?: Db | null;
  /** File storage for photos sent to ARO 3D (tests pass a fake). Undefined = from env; null = none. */
  storage?: StorageApi | null;
  /** DNS for the network guard when reading from connected tools (tests pass a fake). */
  resolveDns?: Resolver;
  /** Ask for the current ARO AI terms (18 and older) before any use. The entry point turns it on; tests leave it off. */
  requireTerms?: boolean;
  /** Keeps the worker alive until a promise is done (EdgeRuntime.waitUntil). */
  background?: (work: Promise<unknown>) => void;
  /** When this worker booted: the platform ends it a fixed time after that. */
  bootedAt?: number;
  /** That fixed time (tests make it short). */
  workerWallMs?: number;
}

/**
 * Reads from the connected tools the user named (Chat's limits, reading only) and returns what the answer model is
 * told. Never throws: failures become a note the model passes on.
 */
async function readConnectedTools(
  db: Db, env: (name: string) => string | undefined, user: string, servers: Connection[], text: string, endpoints: Endpoint[],
  deps: RouterDeps, steps: StepTracker, meta: Record<string, unknown>,
): Promise<string> {
  const names = servers.map((c) => c.login).join(', ');
  const step = steps.start('tools', `Reading from ${names}`);
  const limits = STUDIO_LIMITS.chat;
  try {
    const registry = await loadMcp({
      db, env, user, legacy: [], stored: true, only: servers.map((c) => c.id), net: { fetchImpl: deps.fetchImpl, resolve: deps.resolveDns },
    });
    const problems = (registry?.report ?? []).filter((r) => !r.ok).map(reportLine);
    if (!registry?.tools.length) {
      steps.fail(step, { title: `Couldn't read from ${names}` });
      return [`The user asked about ${names}, but ARO couldn't read from it now.`, ...problems, 'Tell the user what happened in one sentence; don\'t guess its contents.'].join('\n');
    }
    const draftsOnly = draftsOnlyNote(servers, registry.tools);
    const { results, tools } = await gatherReads({
      endpoints, text, registry, surface: 'live', limits, fetchImpl: deps.fetchImpl, deadline: Date.now() + 40_000,
    });
    meta.tools = { servers: servers.map((c) => c.login), calls: results.length };
    if (!tools) {
      steps.done(step, { title: `${names}: no reading tools are switched on` });
      return `None of the tools the user switched on for ${names} only read, and chat only reads. ${CHAT_READ_NOTE}`;
    }
    steps.done(step, {
      title: results.length ? `Read from ${names} · ${plural(results.length, 'call')}` : `Checked ${names} · nothing to read for this`,
      items: results.map((r) => ({ title: `${r.server} · ${r.tool}${r.ok ? '' : ' (failed)'}` })),
    });
    const notes = [...problems, ...(draftsOnly ? [draftsOnly] : []), CHAT_READ_NOTE].join('\n');
    return results.length ? readsBlock(results, limits, notes) : notes;
  } catch (e) {
    console.warn('ai-router: reading connected tools failed', e instanceof Error ? e.message : e);
    steps.fail(step, { title: `Couldn't read from ${names}` });
    return `ARO couldn't read from ${names} this time. Say so in one sentence; don't guess its contents.`;
  }
}

/** How long after a dropped message its second try can find what the first one started. */
const SAME_MESSAGE_MS = 6 * 60_000;

/** For a message that is sent again because its connection dropped: work the first try already started is not started twice. */
export function startedOnce(db: Db, uid: string, conversationId: unknown, now: () => number = Date.now): Db {
  if (typeof conversationId !== 'string') return db;
  const rpc = async (name: string, args: Record<string, unknown>) => {
    if (name === 'aro_job_plan_create') {
      const asked = (args.p_plan as { title?: string } | undefined)?.title;
      const last = await db.rpc<{ plan_id?: string }[]>('aro_job_list', { p_user: uid, p_filter: { conversation_id: conversationId.slice(0, 128), limit: 1 } }).catch(() => null);
      const plan = last?.[0]?.plan_id ? await db.rpc<{ id: string; title?: string; created_at?: string }>('aro_job_plan_get', { p_user: uid, p_plan: last[0].plan_id }).catch(() => null) : null;
      if (plan && plan.title === asked && now() - Date.parse(plan.created_at ?? '') < SAME_MESSAGE_MS) return { plan };
    }
    return await db.rpc(name, args);
  };
  return new Proxy(db, { get: (target, key) => (key === 'rpc' ? rpc : Reflect.get(target, key, target)) });
}

/** A short orchestrator answer as the chat stream the app expects (optionally with a plan card). */
function orchestratorStream(text: string, meta: Record<string, unknown>, plan?: { id: string }, kind?: 'image'): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(sseFrame({ meta: { servedBy: 'aro', model: 'orchestrator', ...meta } }));
      if (plan) controller.enqueue(sseFrame({ plan }));
      controller.enqueue(sseFrame({ delta: plan ? text + planBlock(plan.id, kind) : text }));
      controller.enqueue(SSE_DONE);
      controller.close();
    },
  });
  return new Response(stream, { headers: SSE_HEADERS });
}

/** A design from pictures in the chat: what was read is shown, and it starts by itself only when nothing was unclear. */
function designFromPictures(p: {
  db: Db; uid: string; admin: boolean; env: (name: string) => string | undefined; fetchImpl?: typeof fetch; pictures: Picture[]; kind: DesignKind; said: string; conversationId: unknown;
  planFor: (plan: PlanProposal) => Promise<PlanProposal>; speak: (text: string) => Promise<string>;
}): Response {
  const { db, uid, admin, env, fetchImpl } = p;
  const traceId = crypto.randomUUID();
  const log = (e: { provider: string; model: string; servedBy: string }, usage: Usage | undefined, latencyMs: number, status: 'ok' | 'error' = 'ok') =>
    logUsage(db, { traceId, userId: uid, surface: 'chat', provider: 'aro', aroModel: 'aro-vision', model: e.model, servedBy: e.servedBy, usage, latencyMs, status }, env, fetchImpl);
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const stopPings = keepAlive(controller);
      const steps = new StepTracker((f) => controller.enqueue(f));
      const paid: { model: string; via?: string }[] = [];
      try {
        controller.enqueue(sseFrame({ meta: { servedBy: 'aro', model: 'orchestrator', traceId, routed: 'aro-electronics' } }));
        const looking = steps.start('read', p.pictures.length === 1 ? 'Reading the picture' : `Reading ${p.pictures.length} pictures`);
        const onStatus = (status: string) => controller.enqueue(sseFrame({ status }));
        const gateway = new VisionGateway({ provider: 'aro', kind: 'openai', baseUrl: '', apiKey: '', model: 'aro-1.5', servedBy: 'aro' }, {
          db, user: uid, admin, env, fetchImpl, conversationId: p.conversationId, surface: 'chat', traceId, onStatus, log: (c) => log(c.endpoint, c.usage, c.latencyMs, c.status),
        });
        const { readForDesign } = await import('../_shared/electronics/read_picture.ts');
        const got = await readForDesign({
          gateway, pictures: p.pictures, words: p.said, onStatus, fetchImpl, budgetMs: 120_000, endpoints: () => aroThinkers(db, uid, admin, env, fetchImpl, true, true, p.said, paid),
          onUsage: (u) => void log({ provider: 'aro', model: u.model, servedBy: u.servedBy }, { input: u.input ?? 0, output: u.output ?? 0 }, u.latencyMs),
        });
        if (!got.seen) {
          steps.done(looking, { title: 'Looked at the picture: no circuit found' });
          controller.enqueue(sseFrame({ delta: await p.speak(`I can't see a circuit or a chip in this picture. ${got.summary}`.trim()) }));
        } else {
          const { seen } = got;
          steps.done(looking, { title: `Read the picture · ${plural(seen.parts.length, 'part')}`, items: seen.parts.slice(0, 20).map((x) => ({ title: `${x.ref} ${x.value || 'value not readable'}` })) });
          const kind = got.design ?? p.kind;
          const clear = !seen.unclear.length && !seen.parts.some((x) => x.sure === 'guess');
          const base = proposeElectronics(p.said, [], kind)!;
          const plan = await p.planFor({
            ...base, title: `${kind === 'logic' ? 'Chip design' : 'Circuit'}: ${seen.title}`, autoStart: clear, notes: [...seen.unclear.slice(0, 5).map((u) => `Not clear in the picture: ${u}`), ...base.notes],
            jobs: base.jobs.map((j) => ({ ...j, input: { ...j.input, brief: [p.said.trim(), got.brief].filter(Boolean).join('\n\n'), seen } })), intro: readBack(seen, clear),
          });
          const made = await db.rpc<{ plan?: { id: string }; error?: string }>('aro_job_plan_create', {
            p_user: uid,
            p_plan: { title: plan.title, summary: plan.summary, notes: plan.notes, jobs: plan.jobs, conversation_id: typeof p.conversationId === 'string' ? p.conversationId.slice(0, 128) : null },
            p_approve: clear,
          }).catch((e) => (console.warn('plan creation failed', e), null));
          if (made?.plan) {
            controller.enqueue(sseFrame({ meta: { servedBy: 'aro', model: 'orchestrator', traceId, routed: 'aro-electronics', plan: made.plan.id } }));
            controller.enqueue(sseFrame({ plan: made.plan }));
            controller.enqueue(sseFrame({ delta: plan.intro + planBlock(made.plan.id) }));
          } else controller.enqueue(sseFrame({ delta: await p.speak(made?.error ?? 'I could not start the design just now. Try again in a moment.') }));
        }
      } catch (err) {
        for (const x of paid) await refund(db, uid, x.model, x.via).catch(() => {});
        console.error('ai-router: a design from a picture failed', err instanceof Error ? err.message : err);
        steps.failOpen();
        controller.enqueue(sseFrame({ error: err instanceof ProviderError ? err.message : 'The picture could not be read just now. Try again in a moment.' }));
      } finally {
        stopPings();
        try { controller.enqueue(SSE_DONE); controller.close(); } catch { /* the reader left */ }
      }
    },
  });
  return new Response(stream, { headers: SSE_HEADERS });
}

/**
 * The first earlier picture that can still be used: a finished picture of ARO's (its file) or a photo sent before (its
 * data). 'making' while ARO's newest one isn't finished; null when there is none. Plans are read as the user, so
 * another person's plan id finds nothing.
 */
async function pictureToEdit(db: Db, uid: string, meant: EarlierPicture[], text: string, full = false): Promise<{ path: string } | { data: string } | 'making' | null> {
  for (const p of meant.slice(0, 4)) {
    if (p.kind === 'photo') return { data: p.data };
    const plan = await db.rpc<any>('aro_job_plan_get', { p_user: uid, p_plan: p.planId }).catch(() => null);
    const jobs = (Array.isArray(plan?.jobs) ? plan.jobs : []).filter((j: any) => j.engine === 'image.generate' || j.engine === 'image.best');
    const done = jobs.filter((j: any) => j.state === 'completed' && typeof j.output?.storage_path === 'string' && j.output.storage_path.startsWith(`${uid}/`));
    if (done.length) {
      // An edit is about one megapixel: the small copy of a very large picture is enough, and quick to look at.
      const { storage_path, thumbnail_path } = done[whichPicture(text, done.length)].output;
      return { path: !full && typeof thumbnail_path === 'string' && thumbnail_path === storage_path.replace(/image\.png$/, 'preview.jpg') ? thumbnail_path : storage_path };
    }
    if (jobs.some((j: any) => !['completed', 'failed', 'cancelled', 'waiting_for_user_approval'].includes(j.state))) return 'making';
  }
  return null;
}

/** A picture that is already in the chat, for a poster. */
const MADE_BEFORE = /\b(?:this|that|my|our) (?:photo(?:graph)?|picture|image|pic|logo)\b(?! (?:studio|shop|store|business|booth|exhibition|gallery|editing|framing|printing|design|class|frame))|\b(?:photo|picture|image|pic|logo) (?:that |which )?(?:you|we|i) (?:just |have |already )?(?:made|drew|created|generated|sent|gave|did)\b|\b(?:last|previous|earlier|first) (?:photo|picture|image)\b/i;

/** Photos from a message, kept in the user's own folder: their paths, or what to tell the user. */
async function storePhotos(storage: StorageApi, uid: string, photos: string[]): Promise<string[] | string> {
  const paths: string[] = [];
  for (const data of photos) {
    const bytes = data ? decodeBase64(data) : null, type = bytes ? sniffImage(bytes) : null;
    if (!bytes || !type) return 'I could not read that photo. Send it as a PNG, JPEG or WebP image.';
    if (bytes.length > MAX_PHOTO_BYTES) return 'That photo is larger than 6 MB. Send a smaller copy (a phone photo at normal quality is fine).';
    const path = `${uid}/images/inputs/${crypto.randomUUID()}.${type.split('/')[1].replace('jpeg', 'jpg')}`;
    try {
      await storage.upload('aro-assets', path, bytes, type);
    } catch (err) {
      console.error('ai-router: storing a photo failed', err instanceof Error ? err.message : err);
      return 'I could not store the photo just now. Try again in a moment.';
    }
    paths.push(path);
  }
  return paths;
}

function decodeBase64(data: string): Uint8Array | null {
  try {
    const bin = atob(data.replace(/^data:[^,]*,/, ''));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

const MAX_MESSAGES = 200;
const MAX_TOTAL_CHARS = 400_000;
const DEFAULT_ARO_MAX_TOKENS = 2048;
/** No new continuation round of a long answer after this long (the function must finish in time). */
const CONTINUE_DEADLINE_MS = 100_000;
/** Room kept for the chat template and tokenizer differences. */
const CONTEXT_MARGIN_TOKENS = 256;
const MAX_CACHED_ANSWER_CHARS = 20_000;
/** Room kept in ARO's context for web results (~12k characters). */
const WEB_CONTEXT_TOKENS = 4_500;
const PAGES_TO_READ = 2;

/** The user's 3D models (GLB files in their Library), newest first, for a showcase film. Never blocks a chat. */
async function libraryAssets(db: Db, user: string, kind: 'model3d' | 'audio'): Promise<LibraryModel[]> {
  try {
    const list = await db.rpc<{ id: string; title: string }[]>('aro_asset_list', { p_user: user, p_filter: { kind, limit: 20 } });
    return (Array.isArray(list) ? list : []).filter((a: any) => typeof a?.id === 'string' && a.has_file !== false).map((a) => ({ id: a.id, title: String(a.title ?? '') }));
  } catch (err) {
    console.warn(`ai-router: the ${kind} assets could not be listed`, err instanceof Error ? err.message : err);
    return [];
  }
}

/** The user's Library files a message names ("my cv.pdf"), for a browser upload. Never blocks a chat. */
async function libraryFilesNamed(db: Db, user: string, names: string[]): Promise<{ id: string; name: string }[]> {
  if (!names.length) return [];
  try {
    const found: LibraryModel[] = [];
    for (const name of names.slice(0, 5)) {
      const query = name.replace(/\.[a-z0-9]{1,5}$/i, '').slice(0, 80);
      const list = await db.rpc<any[]>('aro_asset_list', { p_user: user, p_filter: { query, limit: 10 } });
      for (const a of Array.isArray(list) ? list : []) {
        if (typeof a?.id === 'string' && a.has_file !== false && !found.some((f) => f.id === a.id)) found.push({ id: a.id, title: String(a.title ?? '') });
      }
    }
    return matchLibraryFiles(names, found);
  } catch (err) {
    console.warn('ai-router: Library files could not be looked up', err instanceof Error ? err.message : err);
    return [];
  }
}

function errorResponse(message: string, status: number, retryAfter?: number): Response {
  const response = jsonResponse({ error: message }, status);
  if (retryAfter) response.headers.set('retry-after', String(retryAfter));
  return response;
}

export async function handleRequest(req: Request, deps: RouterDeps): Promise<Response> {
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
  const plainDb = deps.db === undefined ? dbFromEnv(env) : deps.db;
  const db = plainDb && Number(body?.attempt) > 1 ? startedOnce(plainDb, user.uid, body.conversationId) : plainDb;

  // The app calls this when the user opens a chat or starts typing: it starts ARO's model worker if it is asleep,
  // so the message that follows does not wait for a cold start. Throttled and free when a worker is already up.
  if (body?.action === 'warm') {
    const warmed = await warmAro(env, deps.fetchImpl ?? fetch).catch(() => 'failed' as const);
    return jsonResponse({ warm: warmed });
  }

  if (body?.action === 'overview') {
    if (!db) return errorResponse("Plans aren't set up on the server yet.", 503);
    try {
      const admin = isAdmin(user.uid, env);
      const [data, allowance] = await Promise.all([
        overview(db, user.uid),
        admin ? Promise.resolve(null) : db.rpc('aro_token_check', { p_user: user.uid }).catch(() => null),
      ]);
      return jsonResponse({ ...(data as Record<string, unknown>), allowance, is_admin: admin });
    } catch (err) {
      return errorResponse(err instanceof Error ? err.message : 'Database error', 502);
    }
  }

  // What the user has used: today, this month and day by day (credits, requests, tokens, areas).
  if (body?.action === 'usage') {
    if (!db) return errorResponse("Plans aren't set up on the server yet.", 503);
    try {
      const days = Number.isInteger(body.days) ? body.days : 30;
      const admin = isAdmin(user.uid, env);
      const [usage, allowance, resources] = await Promise.all([
        db.rpc('aro_user_usage', { p_user: user.uid, p_days: days }),
        admin ? Promise.resolve(null) : db.rpc('aro_token_check', { p_user: user.uid }).catch(() => null),
        // What tool calls used (stage 4 metering); null where it isn't set up yet.
        db.rpc('aro_resource_usage', { p_user: user.uid, p_days: days }).catch(() => null),
      ]);
      return jsonResponse({ usage, allowance, resources, is_admin: admin });
    } catch (err) {
      console.error('usage failed:', err instanceof Error ? err.message : err);
      return errorResponse("Couldn't load your usage. Try again shortly.", 502);
    }
  }

  const provider = body?.provider;
  if (!isProviderId(provider)) {
    return errorResponse(`provider must be one of: ${PROVIDER_LIST_TEXT}`, 400);
  }

  if (body.action === 'listModels') {
    try {
      const capability: Capability = body.capability === 'vision' ? 'vision' : 'chat';
      const apiKey = await keyForRequest(db, user.uid, provider, body.apiKey, env);
      // free: the listed models the provider marks free (the app shows a Free badge and a "Free only" filter).
      const { models, free } = await listModelsWithFree(provider, apiKey, capability, deps.fetchImpl, deps.env);
      return jsonResponse({ models, free });
    } catch (err) {
      return providerErrorResponse(err);
    }
  }

  // Chatting is the service itself: ARO AI is for adults who have accepted its terms.
  if (deps.requireTerms && db) {
    const needed = await serviceTermsNeeded(db, user.uid);
    if (needed) return jsonResponse(needed, 403);
  }

  const parsed = parseMessages(body.messages);
  if (typeof parsed === 'string') return errorResponse(parsed, 400);
  // Plan cards from earlier turns are app widgets, not words: the model sees a short note instead.
  // Fulfulde in Adlam goes to the model in Latin letters, and the answer comes back in Adlam (_shared/adlam.ts).
  const latin = (t: string) => (isAdlam(t) ? adlamToLatin(t) : t);
  const messages: ChatMessage[] = parsed.map((m) =>
    m.role === 'assistant' && typeof m.content === 'string' && m.content.includes('```aro-plan') ? { ...m, content: stripPlanBlocks(m.content) } : m
  ).map((m) =>
    m.role === 'system' ? m : { ...m, content: typeof m.content === 'string' ? latin(m.content) : m.content.map((p) => (p.type === 'text' ? { ...p, text: latin(p.text) } : p)) }
  );
  const lastSent = [...parsed].reverse().find((m) => m.role === 'user');
  const adlam = !!lastSent && isAdlam(splitDocuments(textOf(lastSent.content)).request);

  // Rate limits for every provider; the GPU budget only for ARO's own models.
  let limits: GateResult;
  try {
    limits = await gate(db, user.uid, provider === 'aro', await hasFreeAccess(db, user, env));
  } catch (err) {
    return providerErrorResponse(err);
  }

  // ARO in every language (docs/LANGUAGES.md): a message that isn't English is read into English once. ARO's tools look
  // at the English (`said`); the model that answers always gets the user's own words.
  const newest = [...messages].reverse().find((m) => m.role === 'user');
  const newestText = newest ? textOf(newest.content) : '';
  // Files attached to the message are material, not the user's words.
  const newestRequest = splitDocuments(newestText).request;
  let foreign = null as ForeignReading | null;
  // The language the user set for everything ARO says (Settings).
  const chosen: AnswerLanguage | null = answerLanguage(body.answer_in);
  let said = newestText;
  let languageEndpoints: Endpoint[] = [];
  const languageCall = (from: Endpoint[]): LanguageCallOptions => ({
    fetchImpl: deps.fetchImpl,
    allLanguages: !limitedLanguages(env).size,
    ...(adlam ? { known: 'Fulfulde' } : {}),
    onUsage: (t, endpoint, ms) => {
      logUsage(db, {
        traceId: crypto.randomUUID(), userId: user.uid, surface: 'chat', provider: endpoint.provider, aroModel: provider === 'aro' ? 'aro-1.5' : undefined,
        model: endpoint.model, servedBy: endpoint.servedBy, usage: t.usage, latencyMs: ms,
      }, env, deps.fetchImpl).catch(() => {});
    },
    ...(from.some((e) => e.provider !== 'aro') ? { timeoutMs: 8_000 } : {}),
  });
  const readLanguage = async (from: Endpoint[]) => {
    languageEndpoints = from;
    foreign = await readForeign(from, newestRequest, languageCall(from));
    if (foreign) said = foreign.english;
  };
  if (provider === 'aro' && db && (adlam || chosen || looksForeign(newestRequest))) {
    try {
      const funded = await withoutUnfundedRunpod(aroEndpoints('text', 'aro-1.5', env), env, deps.fetchImpl);
      if (funded.endpoints.length) await readLanguage(funded.endpoints);
    } catch (err) {
      console.warn('ai-router: the message could not be read into English', err instanceof Error ? err.message : err);
    }
  }
  const script = (text: string) => (adlam ? inAdlam(text) : text);
  /** One of ARO's own replies, in the user's language. */
  const speak = async (text: string): Promise<string> => {
    const language = chosen ? (chosen === 'en' ? '' : ANSWER_LANGUAGES[chosen]) : foreign && !foreign.weak ? foreign.language : '';
    return language ? script((await localize(languageEndpoints, [text], language, languageCall(languageEndpoints)))[0]!) : text;
  };
  /** A plan with the user's own words in it, and its texts in their language. */
  const planFor = async <P extends PlanProposal>(plan: P): Promise<P> => {
    if (!chosen && (!foreign || foreign.weak)) return plan;
    // A chosen language is for what ARO says, not for what it makes: the work itself stays in the language of the request.
    const own = foreign && !foreign.weak ? inOwnWords(plan, newestRequest, foreign) : plan;
    if (chosen === 'en') return own;
    const told = await localizePlan(languageEndpoints, own, chosen ? ANSWER_LANGUAGES[chosen] : foreign!.language, languageCall(languageEndpoints));
    return adlam
      ? {
        ...told, intro: script(told.intro), summary: script(told.summary), notes: told.notes.map(script),
        jobs: told.jobs.map((j) => ({ ...j, title: script(j.title) })),
      }
      : told;
  };
  const reply = async (text: string, meta: Record<string, unknown>) => orchestratorStream(await speak(text), meta);

  // About a job that is already running: answered from the job board at once, and a change goes to that job (docs/SEVERAL_JOBS.md).
  if (provider === 'aro' && db && body.orchestrate !== false) {
    const answer = await askDesk(db, user.uid, said, newestRequest);
    if (answer) return reply(answer, { traceId: crypto.randomUUID(), routed: 'job-desk' });
  }

  // ARO 3D: "turn this photo into a 3D model" becomes a plan to approve. This runs before model routing,
  // which would otherwise send a photo to the Vision capability.
  if (provider === 'aro' && db && body.orchestrate !== false) {
    const last = [...messages].reverse().find((m) => m.role === 'user');
    const photo = last && Array.isArray(last.content) ? last.content.find((p) => p.type === 'image') : undefined;
    const found3d = last ? propose3d(said, !!photo) : null;
    if (found3d) {
      const meta = { traceId: crypto.randomUUID(), routed: 'aro-3d' };
      if ('reply' in found3d) return reply(found3d.reply, meta);
      const where = territoryProblem('3d.from_image', requestCountry(req, body.country));
      if (where) return reply(where, meta);
      const storage = deps.storage !== undefined ? deps.storage : storageFromEnv(env, deps.fetchImpl);
      const bytes = photo && photo.type === 'image' ? decodeBase64(photo.data) : null;
      const type = bytes ? sniffImage(bytes) : null;
      if (!storage) return reply("ARO 3D isn't set up on this server yet.", meta);
      if (!bytes || !type) return reply('I could not read that photo. Send it as a PNG, JPEG or WebP image.', meta);
      if (bytes.length > MAX_PHOTO_BYTES) return reply('That photo is larger than 6 MB. Send a smaller copy (a phone photo at normal quality is fine).', meta);
      const path = `${user.uid}/3d/photos/${crypto.randomUUID()}.${type.split('/')[1].replace('jpeg', 'jpg')}`;
      try {
        await storage.upload('aro-assets', path, bytes, type);
      } catch (err) {
        console.error('ai-router: storing the 3D photo failed', err instanceof Error ? err.message : err);
        return reply('I could not store the photo just now. Try again in a moment.', meta);
      }
      const proposal = await planFor(found3d);
      const jobs = proposal.jobs.map((j) => ({ ...j, input: { ...j.input, image_storage_path: path } }));
      const created = await db.rpc<{ plan?: { id: string }; error?: string }>('aro_job_plan_create', {
        p_user: user.uid,
        p_plan: {
          title: proposal.title, summary: proposal.summary, notes: proposal.notes, jobs,
          conversation_id: typeof body.conversationId === 'string' ? body.conversationId.slice(0, 128) : null,
        },
        p_approve: false,
      }).catch((e) => (console.warn('plan creation failed', e), null));
      if (!created?.plan) return reply(created?.error ?? 'I could not prepare the 3D plan just now. Try again in a moment.', meta);
      return orchestratorStream(proposal.intro, { ...meta, plan: created.plan.id }, created.plan);
    }

    // ARO Clips: "make 3 shorts from my podcast" becomes a plan for the newest video the user uploaded, to approve.
    const asked = last ? said : '';
    if (clipsEnabled(env) && wantsClips(asked)) {
      const meta = { traceId: crypto.randomUUID(), routed: 'aro-clips' };
      const where = territoryProblem('video.clips', requestCountry(req, body.country));
      if (where) return reply(where, meta);
      const videos = await db.rpc<Record<string, any>[]>('aro_asset_list', { p_user: user.uid, p_filter: { kind: 'video', limit: 30 } })
        .catch((e) => (console.warn('ai-router: the videos could not be listed', e instanceof Error ? e.message : e), []));
      const foundClips = proposeClips(asked, Array.isArray(videos) ? videos : [], crypto.randomUUID());
      if ('reply' in foundClips) return reply(foundClips.reply, meta);
      const clips = await planFor(foundClips);
      const created = await db.rpc<{ plan?: { id: string }; error?: string }>('aro_job_plan_create', {
        p_user: user.uid,
        p_plan: {
          title: clips.title, summary: clips.summary, notes: clips.notes, jobs: clips.jobs,
          conversation_id: typeof body.conversationId === 'string' ? body.conversationId.slice(0, 128) : null,
        },
        p_approve: false,
      }).catch((e) => (console.warn('plan creation failed', e), null));
      if (!created?.plan) return reply(created?.error ?? 'I could not prepare the clips plan just now. Try again in a moment.', meta);
      return orchestratorStream(clips.intro, { ...meta, plan: created.plan.id }, created.plan);
    }

    // A browser task ("fill in the application at https://… for me"): a plan to approve, run in the browser on the
    // user's own computer (aro-jobs/browser_engine.ts), or in ARO's cloud browser when none is connected. The user's
    // computers are looked up only for such a request.
    const browserAsk = last ? browserTaskRequest(said) : null;
    if (browserAsk) {
      const reg = await BridgeRegistry.load(db, user.uid).catch(() => null);
      const hasBrowser = !!reg?.tools.some((t) => t.remoteName === 'browser_navigate');
      const foundTask = proposeBrowserTask(browserAsk, hasBrowser, !hasBrowser && !!cloudFromEnv(env), await libraryFilesNamed(db, user.uid, namedFiles(browserAsk.goal)));
      if (foundTask) {
        const meta = { traceId: crypto.randomUUID(), routed: 'aro-browser' };
        if ('reply' in foundTask) return reply(foundTask.reply, meta);
        const task = await planFor(foundTask);
        const created = await db.rpc<{ plan?: { id: string }; error?: string }>('aro_job_plan_create', {
          p_user: user.uid,
          p_plan: {
            title: task.title, summary: task.summary, notes: task.notes, jobs: task.jobs,
            conversation_id: typeof body.conversationId === 'string' ? body.conversationId.slice(0, 128) : null,
          },
          p_approve: false,
        }).catch((e) => (console.warn('plan creation failed', e), null));
        if (!created?.plan) return reply(created?.error ?? 'I could not prepare the browser plan just now. Try again in a moment.', meta);
        return orchestratorStream(task.intro, { ...meta, plan: created.plan.id }, created.plan);
      }
    }

    // "Simulate this circuit" with a picture: ARO Vision reads it, code checks the reading, and the design begins from that.
    const circuitPhotos = last && Array.isArray(last.content) ? last.content.filter((p) => p.type === 'image') : [];
    const drawn = circuitPhotos.length ? designFromPicture(said) : null;
    if (drawn && await db.rpc<{ id: string }[]>('aro_engine_list', {}).then((l) => !!l?.some((e) => e.id === 'electronics.design'), () => false)) {
      const circuit = await preparePictures(circuitPhotos);
      if (typeof circuit === 'string') return jsonResponse({ error: circuit }, 400);
      return designFromPictures({ db, uid: user.uid, admin: limits.admin === true, env, fetchImpl: deps.fetchImpl, pictures: circuit, kind: drawn, said, conversationId: body.conversationId, planFor, speak });
    }

    // ARO Image: "draw…", "make a logo…", or a photo with "remove the background" starts a plan at once (the price is in
    // the reply); chat shows only a placeholder and then the picture.
    const photos = last && Array.isArray(last.content) ? last.content.filter((p) => p.type === 'image') : [];
    // Posters, flyers and covers are words first: ARO's own code draws them (docs/POSTERS.md), and a change goes to the one made last.
    // Only while it is switched on; otherwise the request goes on to ARO Image, as before.
    const inChat = typeof body.conversationId === 'string' ? body.conversationId.slice(0, 128) : null, posterText = last ? textOf(last.content) : '';
    const orchestrated = !!last && body.orchestrate !== false, attached = photos.length > 0;
    // "Put the picture you made on a flyer for my shop": a picture from earlier in this chat.
    const recalled = orchestrated && !attached && MADE_BEFORE.test(said) && (posterRequest(said, true) || (!!inChat && posterChange(said, true)));
    const aboutPoster = orchestrated && (recalled || posterRequest(said, attached) || (!!inChat && posterChange(said, attached)));
    if (aboutPoster && await db.rpc<{ id: string }[]>('aro_engine_list', {}).then((l) => !!l?.some((e) => e.id === 'poster.make'), () => false)) {
      const withPictures = attached ? Math.min(photos.length, MAX_POSTER_PICTURES) : recalled ? 1 : 0;
      const found = proposePoster(posterText, withPictures) ?? proposePosterChange(said, inChat ? await db.rpc<LastMade[]>('aro_job_list', { p_user: user.uid, p_filter: { conversation_id: inChat, limit: 8 } }).catch(() => undefined) ?? undefined : undefined, withPictures);
      if (found) {
        const meta = { traceId: crypto.randomUUID(), routed: 'aro-poster' };
        if ('reply' in found) return reply(found.reply, meta);
        let onIt: string[] = [];
        if (withPictures) {
          const storage = deps.storage !== undefined ? deps.storage : storageFromEnv(env, deps.fetchImpl);
          if (!storage) return reply("Pictures can't be put on a poster on this server yet.", meta);
          const from = recalled ? await pictureToEdit(db, user.uid, earlierPictures(parsed), said, true) : null;
          if (from === 'making') return reply('That picture is still being made. Ask again when it shows.', meta);
          if (recalled && !from) return reply("I don't have that picture in this chat any more. Attach it and tell me again what should be on the poster.", meta);
          const stored = from && 'path' in from ? [from.path] : await storePhotos(storage, user.uid, from && 'data' in from ? [from.data] : photos.slice(0, MAX_POSTER_PICTURES).map((p) => (p.type === 'image' ? p.data : '')));
          if (typeof stored === 'string') return reply(stored, meta);
          onIt = stored;
        }
        const poster = await planFor(found);
        const created = await db.rpc<{ plan?: { id: string }; error?: string }>('aro_job_plan_create', {
          p_user: user.uid, p_approve: true,
          p_plan: { title: poster.title, summary: poster.summary, notes: poster.notes, jobs: onIt.length ? poster.jobs.map((j) => ({ ...j, input: { ...j.input, photo_paths: onIt } })) : poster.jobs, conversation_id: inChat },
        }).catch((e) => (console.warn('plan creation failed', e), null));
        if (!created?.plan) return reply(created?.error ?? 'I could not start the poster just now. Try again in a moment.', meta);
        return orchestratorStream(poster.intro, { ...meta, plan: created.plan.id }, created.plan);
      }
    }
    const canDraw = !!last && imageEnabled(env);
    // "Now make it look like the 1990s": no photo in this message, so the picture meant is one from earlier.
    const meant = canDraw && !photos.length ? followUpEdit(said, earlierPictures(parsed)) : null;
    const source = Array.isArray(meant) ? await pictureToEdit(db, user.uid, meant, said) : null;
    const foundPicture = canDraw && meant !== 'missing' && source !== 'making'
      ? proposeImage(said, photos.length || (source ? 1 : 0), !!source, imageEnabled(env, true)) : null;
    if (canDraw && !photos.length && (meant === 'missing' || source === 'making' || (Array.isArray(meant) && !source && namesOwnPhoto(said)))) {
      return reply(source === 'making'
        ? 'That picture is still being made. Ask again when it shows.'
        : "I don't have that photo in this chat any more. Attach it and tell me again what to change.", { traceId: crypto.randomUUID(), routed: 'aro-image' });
    }
    if (foundPicture) {
      const meta = { traceId: crypto.randomUUID(), routed: 'aro-image' };
      if ('reply' in foundPicture) return reply(foundPicture.reply, meta);
      const storage = deps.storage !== undefined ? deps.storage : storageFromEnv(env, deps.fetchImpl);
      if (!storage) return reply("ARO Image isn't set up on this server yet.", meta);
      const from = source === 'making' ? null : source;
      const referencePaths: string[] = from && 'path' in from ? [from.path] : [];
      const stored = await storePhotos(storage, user.uid, from && 'data' in from ? [from.data] : photos.slice(0, MAX_REFERENCES).map((p) => (p.type === 'image' ? p.data : '')));
      if (typeof stored === 'string') return reply(stored, meta);
      referencePaths.push(...stored);
      const start = (picture: PlanProposal) => db.rpc<{ plan?: { id: string }; error?: string }>('aro_job_plan_create', {
        p_user: user.uid,
        p_plan: {
          title: picture.title, summary: picture.summary, notes: picture.notes,
          jobs: picture.jobs.map((j) => (referencePaths.length ? { ...j, input: { ...j.input, reference_paths: referencePaths } } : j)),
          conversation_id: typeof body.conversationId === 'string' ? body.conversationId.slice(0, 128) : null,
        },
        p_approve: picture.autoStart === true,
      }).catch((e) => (console.warn('plan creation failed', e), null));
      let picture = await planFor(foundPicture);
      let created = await start(picture);
      if (!created?.plan && picture.jobs.some((j) => j.engine === 'image.best')) {
        // The best quality can't start (switched off, or too few credits): the standard one instead.
        const usual = proposeImage(said, 0, false, false);
        if (usual && !('reply' in usual)) created = await start(picture = await planFor(usual));
      }
      if (!created?.plan) return reply(created?.error ?? 'I could not start the image just now. Try again in a moment.', meta);
      return orchestratorStream(picture.intro, { ...meta, plan: created.plan.id }, created.plan, 'image');
    }
  }

  // Pictures (docs/VISION_GATEWAY.md): checked before anything is counted, then kept apart from the text until the
  // answer starts, when they go to the model itself or ARO Vision reads them for it.
  let asked = askedPictures(messages);
  if (asked?.earlier && foreign && asksAboutPicture(said)) asked = { ...asked, about: true };
  if (asked?.earlier && !asked.about && provider === 'aro') asked = null;
  let pictures: Picture[] = [];
  if (asked) {
    const checked = await preparePictures(asked.parts);
    if (typeof checked === 'string') {
      if (!asked.earlier) return jsonResponse({ error: checked }, 400);
      asked = null;
    } else {
      pictures = checked;
      asked = { ...asked, parts: checked.map(partOf) };
    }
  }

  let endpoints: Endpoint[];
  let aro: AroResolution | undefined;
  try {
    if (provider === 'aro') {
      const textOnly = withoutPictures(messages);
      aro = await resolveAro(db, user.uid, body.model, asked ? withPictures(textOnly, asked) : foreign ? [...textOnly, { role: 'user', content: said }] : textOnly, env, limits.admin === true);
      endpoints = aro.endpoints;
      // No credit on the GPU account: answer at once instead of waiting for a worker that never starts.
      const funded = await withoutUnfundedRunpod(endpoints, env, deps.fetchImpl);
      if (funded.dropped) {
        if (db) {
          await pauseService(db, env, deps.fetchImpl ?? fetch, 'aro', `the RunPod balance ($${(funded.balance ?? 0).toFixed(2)}) is too low to run ARO 1.5`, {
            balance_usd: funded.balance,
          });
        }
        if (!funded.endpoints.length) {
          if (db) await refund(db, user.uid, aro.aroModel, aro.authorization.via).catch(() => {});
          throw new ProviderError(ARO_OFFLINE_MESSAGE, 503, false);
        }
        endpoints = funded.endpoints;
      }
    } else {
      endpoints = resolveEndpoints(provider, body.model, await keyForRequest(db, user.uid, provider, body.apiKey, env), 'chat', env);
    }
  } catch (err) {
    return providerErrorResponse(err);
  }

  // Another provider's model answers: that model reads the message too (ARO's own ran before its tools, above).
  if (provider !== 'aro') {
    await readLanguage(endpoints);
    if (asked?.earlier && foreign && asksAboutPicture(said)) asked = { ...asked, about: true };
  }

  // Nigerian languages: verified facts + no-invention rules, so ARO doesn't make up
  // words or classifications (see _shared/languages.ts). Translation always gets the rules.
  const spokenCode = foreign ? codeOf(foreign.language) : null;
  const languages = aro ? [...new Set([...languagesIn(messages), ...languagesIn([{ role: 'user', content: said }]), ...(spokenCode ? [spokenCode] : [])])].filter((c) => c !== chosen) : [];
  let grounding = aro
    ? (languages.length ? languageGrounding(languages) : aro.aroModel === 'aro-translate' ? LANGUAGE_RULES : '')
    : '';
  const into = aro ? sentenceTranslationInto(said) : null;
  if (into && endpoints[0]?.servedBy === 'aro' && limitedLanguages(env).has(into)) {
    // ARO 1.5 invents text when writing whole sentences in these languages: decline honestly. A larger cloud model may
    // try (LANGUAGE_RULES still tell it to warn and not to make words up).
    grounding = `${grounding ? `${grounding}\n\n` : ''}${sentenceTranslationDirective(into)}`;
  }
  let finalMessages: ChatMessage[] = aro
    ? [
      { role: 'system', content: grounding ? `${aro.systemPrompt}\n\n${grounding}` : aro.systemPrompt },
      ...messages.filter((m) => m.role !== 'system'),
    ]
    : messages;
  // Voice and fast typing leave misheard words ("report" for "repo"): read them by context.
  finalMessages = withSystemBlock(finalMessages, SPOKEN_INPUT_RULE);
  // Not when the user wants answers from their own documents only.
  if (body.knowledge !== 'strict') finalMessages = withSystemBlock(finalMessages, ONE_ASSISTANT_RULE);
  finalMessages = withSystemBlock(finalMessages, LANGUAGE_RULE);
  if (chosen) finalMessages = withSystemBlock(finalMessages, chosenLanguageBlock(chosen));
  // A language ARO's model reads badly stays one, whatever it answers in: it must not guess.
  if (foreign && (!chosen || (foreign.weak && chosen === 'en'))) finalMessages = withSystemBlock(finalMessages, answerIn(foreign));
  // Conversation memory: the part of a long chat already compacted is replaced by its notes, so ARO remembers the
  // start of the conversation with any model (docs/MEMORY_AND_COMPACTION.md).
  const convMemory = await applyMemory(finalMessages, db, user.uid, body.conversationId);
  finalMessages = withoutPictures(convMemory.messages);
  const thinking = body.thinkingEnabled === true;

  // Web mode: the user turned on "Web", or asked to search online / not to rely on training.
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const lastUserText = lastUser ? textOf(lastUser.content) : '';
  const web = body.webSearch === true || (body.webSearch !== false && (wantsWeb(lastUserText) || wantsWeb(said)));

  // Knowledge Base: passages from the user's own documents that clear the confidence threshold.
  // "strict" = only my documents (no answer without them); "off" skips retrieval.
  const knowledgeMode: 'auto' | 'strict' | 'off' = body.knowledge === 'strict' ? 'strict' : body.knowledge === 'off' ? 'off' : 'auto';
  let kb: Retrieval = { documents: 0, passages: [], searched: false };
  const kbStarted = Date.now();
  // The Knowledge Base, connected tools and memory are independent reads: start them together, so a reply waits
  // for the slowest one instead of all three in turn.
  const kbRead = db && knowledgeMode !== 'off' && lastUserText.trim()
    ? retrieve(db, user.uid, lastUserText, { env, fetchImpl: deps.fetchImpl })
      .catch((e) => (console.warn('knowledge retrieval failed', e), kb))
      .then((r) => ({ r, ms: Date.now() - kbStarted }))
    : Promise.resolve({ r: kb, ms: 0 });
  const connsRead = db && lastUserText.trim()
    ? listToolConnections(db, user.uid).catch(() => [] as Connection[])
    : Promise.resolve(null);
  // "Open corebridge ai and fix the login": code work happens in ARO Code, so chat offers to open the repository there.
  const openRead = db && asksToOpen(said)
    ? repoToOpen(db, env, user.uid, said, null, deps.fetchImpl, deps.listRepos).catch(() => null)
    : Promise.resolve(null);
  const memoryRead = db
    ? db.rpc<{ enabled: boolean; memories: string[] }>('aro_memory_context', { p_user: user.uid, p_terms: searchTerms(lastUserText), p_limit: 8 })
      .catch(() => null)
    : Promise.resolve(null);
  // What ARO Vision read in this chat's earlier pictures, so later questions still know them.
  const seenRead: Promise<PictureAnalysis[]> = VisionGateway.earlier(db, user.uid, body.conversationId, asked?.about ? pictures.map((p) => p.hash) : []);
  // "Let's continue the sensor board": the visual project it is about, only for apps that can open it.
  const visualRead = db && body.studioHints === true && body.visualProjects === true && !pictures.length && mayRecall(said)
    ? db.rpc<VisualProject[]>('aro_visual_list', { p_user: user.uid, p_archived: false }).catch(() => [] as VisualProject[])
    : Promise.resolve([] as VisualProject[]);
  // "My interview is tomorrow, what should I improve?": what they practised in Live Practice, only for apps that can open it.
  const saidBefore = messages.filter((m) => m.role === 'user').map((m) => textOf(m.content)).slice(0, -1);
  const practiceRead = db && body.studioHints === true && body.practiceSessions === true && !pictures.length
    ? practiceMemory(db, user.uid, [...saidBefore, said], typeof body.conversationId === 'string' ? body.conversationId : null)
      .catch((e) => (console.warn('practice recall failed', e), null))
    : Promise.resolve(null);
  // "Can I run a BME280 from 5 V?": the real part, its pins and what the maker's data sheet says (docs/PARTS_LIBRARY.md).
  const partsStarted = Date.now();
  const partsRead: Promise<{ help: PartHelp | null; ms: number }> = db && knowledgeMode !== 'strict' && !body.discussion
    ? partsInMessage(db, said, saidBefore, !!aboutElectronics(said), { fetchImpl: deps.fetchImpl, timeoutMs: 8_000 })
      .catch((e) => (console.warn('parts lookup failed', e instanceof Error ? e.message : e), null)).then((help) => ({ help, ms: Date.now() - partsStarted }))
    : Promise.resolve({ help: null, ms: 0 });
  const [kbDone, connsDone, memoryDone, openAsk, seenBefore, visuals, practised, partsDone] = await Promise.all([kbRead, connsRead, memoryRead, openRead, seenRead, visualRead, practiceRead, partsRead]);
  const parts = partsDone.help;
  if (seenBefore.length) finalMessages = withSystemBlock(finalMessages, earlierBlock(seenBefore, asksAboutPicture(said)));
  kb = kbDone.r;
  const kbMs = kbDone.ms;

  // Connected tools (docs/ARO_CONNECT.md, phase C): servers the user names are read from (reading only); a popular
  // service they name that isn't connected gets a Connect button.
  let toolServers: Connection[] = [];
  let missing: CatalogEntry[] = [];
  let mailNote = '';
  if (connsDone) {
    const conns = connsDone;
    toolServers = mentionedServers(said, conns, STUDIO_LIMITS.chat.servers);
    missing = notConnected(said, conns);
    mailNote = mailHint(said, conns);
  }
  const passages = kb.passages;
  const strict = knowledgeMode === 'strict';
  if (passages.length) finalMessages = withSystemBlock(finalMessages, knowledgeBlock(passages, strict));

  // Long-term memory (only when the user turned it on): explicit remember/forget, then what's relevant now.
  const command = parseMemoryCommand(said);
  let memory: { enabled: boolean; memories: string[] } = { enabled: false, memories: [] };
  memory = memoryDone ?? memory;
  const memoryEvents: { saved?: string[]; forgotten?: string[] } = {};
  if (command && db) {
    if (!memory.enabled) {
      finalMessages = withSystemBlock(finalMessages, MEMORY_OFF_NOTE);
    } else if (command.type === 'remember') {
      const r = await db.rpc<{ saved: boolean; reason?: string }>('aro_memory_add', { p_user: user.uid, p_kind: command.kind, p_content: command.content, p_source: 'explicit' })
        .catch(() => null);
      if (r?.saved) memoryEvents.saved = [command.content];
      finalMessages = withSystemBlock(finalMessages, r?.saved || r?.reason === 'duplicate'
        ? `The user asked you to remember: "${command.content}". It is saved in their memory. Confirm in one short sentence.`
        : 'The user asked you to remember something but saving failed. Say so briefly and suggest trying again.');
    } else {
      const removed = await db.rpc<string[]>('aro_memory_forget', { p_user: user.uid, p_text: command.content }).catch(() => []) ?? [];
      memoryEvents.forgotten = removed;
      finalMessages = withSystemBlock(finalMessages, removed.length
        ? `You removed these from the user's memory: ${removed.map((m) => `"${m}"`).join(', ')}. Confirm in one short sentence.`
        : `Nothing in the user's memory matched "${command.content}". Tell them, and that they can see everything in Settings → Memory.`);
    }
  }
  const remembered = memory.enabled ? memory.memories.filter((m) => !memoryEvents.forgotten?.includes(m)) : [];
  if (remembered.length) finalMessages = withSystemBlock(finalMessages, memoryBlock(remembered));

  // Built-in product knowledge: questions about ARO or the app get verified help articles,
  // plus the user's live plan data for plan questions (ARO only: other providers aren't ARO).
  const help = aro ? matchHelp(said) : [];
  let liveHelp = false;
  if (help.length) {
    const overviewData = db && help.some((a) => a.id === 'plans')
      ? await overview(db, user.uid).then((o) => o as Overview).catch(() => null)
      : null;
    liveHelp = !!overviewData;
    finalMessages = withSystemBlock(finalMessages, helpBlock(help, overviewData));
  }

  const metaExtra0: Record<string, unknown> = {};
  // "Compact this conversation" / "/compact": fold everything but the last few messages into the memory now.
  let compactedNow = 0;
  if (asksToCompact(said)) {
    const before = convMemory.recent.slice(0, -1);
    compactedNow = await compactConversation(before, convMemory.memory, {
      db, user: user.uid, conversationId: body.conversationId, endpoint: endpoints[0], fetchImpl: deps.fetchImpl, force: true,
    });
    finalMessages = withSystemBlock(finalMessages, compactedNow
      ? `The user asked to compact this conversation, and ${compactedNow} older messages were just folded into its memory ` +
        'notes. Say so in one sentence, then list the main points the notes keep, briefly. Nothing was deleted from the chat.'
      : 'The user asked to compact this conversation, but it is still short (or saving failed), so nothing was compacted. ' +
        'Say so in one sentence.');
  }
  // ARO Discuss (docs/ARO_DISCUSS.md): the user's own text, pinned in the system prompt on every turn, so summaries
  // and context fitting never drop it. On ARO's small window a long text becomes an outline plus matching passages.
  const discussion = parseDiscussion(body.discussion);
  if (discussion) {
    const window = aro ? Math.min(aroContextTokens(env), limits.context_tokens ?? Infinity) : Infinity;
    const budgetChars = Number.isFinite(window) ? Math.floor(window * 0.4 * 3) : discussion.text.length;
    finalMessages = withSystemBlock(finalMessages, discussionBlock(discussion, lastUserText, budgetChars));
    metaExtra0.discussion = { approach: discussion.approach, version: discussion.version, partial: discussion.text.length > budgetChars };
  }

  // Chat mode (one tap in the composer): Brainstorm, Teach me or Short answers. A discussion's approach replaces it.
  const mode = discussion ? undefined : parseChatMode(body.mode);
  if (mode) finalMessages = withSystemBlock(finalMessages, CHAT_MODES[mode].instructions);
  const modeCap = mode ? CHAT_MODES[mode].maxTokens : undefined;

  // ARO: cap the answer length by plan and keep the conversation inside the context window.
  // Past 70% of the window, older messages are condensed into a summary instead of being dropped.
  let maxTokens: number | undefined;
  let aroInputBudget: number | undefined;
  let trimmed = 0;
  let summarized = 0;
  const pictureRoom = asked ? Math.max(pictures.length * IMAGE_TOKENS, REPORT_TOKENS) : 0;
  if (aro) {
    maxTokens = Math.min(limits.max_output_tokens ?? DEFAULT_ARO_MAX_TOKENS, modeCap ?? Infinity);
    const webRoom = web ? WEB_CONTEXT_TOKENS : 0;
    // The model's window, or the plan's cap if smaller.
    const windowTokens = Math.min(aroContextTokens(env), limits.context_tokens ?? Infinity);
    const inputBudget = windowTokens - maxTokens - CONTEXT_MARGIN_TOKENS - webRoom - pictureRoom;
    aroInputBudget = inputBudget;
    const condensed = await condenseConversation(finalMessages, inputBudget, { db, userId: user.uid, endpoint: endpoints[0], fetchImpl: deps.fetchImpl });
    finalMessages = condensed.messages;
    summarized = condensed.summarized;
    const fit = fitToContext(finalMessages, inputBudget);
    finalMessages = fit.messages;
    trimmed = fit.droppedMessages + (fit.truncated ? 1 : 0);
  } else if (modeCap) {
    maxTokens = modeCap;
  }

  const traceId = crypto.randomUUID();
  // An admin hears about trouble with ARO's model server, or a low balance, before it stops anybody.
  const trouble = aro && db && limits.admin ? await modelTrouble(db) : null;
  const metaExtra: Record<string, unknown> = aro
    ? {
      traceId,
      aroModel: aro.aroModel,
      routed: aro.routed,
      ...(trouble || aro.notice ? { notice: trouble ?? aro.notice } : {}),
      ...(trimmed ? { trimmed } : {}),
      ...(summarized ? { summarized } : {}),
      ...(languages.length ? { languages } : {}),
      ...(foreign ? { language: foreign.language } : {}),
      usage: {
        plan: aro.authorization.plan,
        via: aro.authorization.via,
        limit: aro.authorization.limit ?? null,
        remaining: aro.authorization.remaining ?? null,
        credits: aro.authorization.credits ?? null,
      },
    }
    : { traceId };
  Object.assign(metaExtra, metaExtra0);
  if (kb.documents) metaExtra.knowledge = { documents: kb.documents, passages: passages.length, strict };
  if (memory.enabled) metaExtra.memory = { used: remembered.length };
  if (help.length) metaExtra.help = help.map((a) => a.id);

  // Date answers depend on today's date: never cached.
  // Answers built from the user's own documents or memories are personal: never cached. Those with a data sheet are checked against it each time.
  // ARO Verified: the user asked for the answer to be fact-checked.
  const verify = body.verify === true;
  if (verify) metaExtra.verify = true;
  const useCache = aro !== undefined && !asked && !parts && !seenBefore.length && !discussion && !web && !verify && !toolServers.length && !missing.length && !mentionsDate(said) && !passages.length && !remembered.length && !command && !liveHelp &&
    body.cache !== false && !placeOf(body.place) && cacheable(finalMessages, thinking);
  const key = useCache ? await cacheKey(`${aro!.aroModel}\n${aro!.systemPrompt}`, finalMessages) : '';
  const logBase = {
    traceId, userId: user.uid, surface: 'chat' as const, provider, aroModel: aro?.aroModel,
  };

  // Orchestrator: requests that need background work get a plan to approve instead of an answer.
  const orchestrate = aro && db && !strict && !discussion && body.orchestrate !== false;
  // "a video of my car model": the user's 3D models are looked up only when the request speaks of one
  const showcase = !!orchestrate && showcaseEnabled(env);
  // The user's own model and song are looked up only when the request names them (a showcase film or music video).
  const [models, songs] = await Promise.all([
    showcase && OWN_MODEL.test(said) ? libraryAssets(db!, user.uid, 'model3d') : Promise.resolve([]),
    showcase && (MUSIC_VIDEO.test(said) || OWN_SONG.test(said)) ? libraryAssets(db!, user.uid, 'audio') : Promise.resolve([]),
  ]);
  // Only while they are switched on: otherwise the request goes on to ARO Video or the answer, as before.
  const films = !!orchestrate && filmRequest(said) && await db!.rpc<{ id: string }[]>('aro_engine_list', {}).then((l) => !!l?.some((e) => e.id === 'explain.film'), () => false);
  const boards = !!orchestrate && boardRequest(said) && await db!.rpc<{ id: string }[]>('aro_engine_list', {}).then((l) => !!l?.some((e) => e.id === 'electronics.board'), () => false);
  const drawIt = !!orchestrate && !pictures.length && typeof body.conversationId === 'string' && siliconOf(said);
  const silicon = !!orchestrate && (drawIt || designRequest(said) === 'logic') && await db!.rpc<{ id: string }[]>('aro_engine_list', {}).then((l) => !!l?.some((e) => e.id === 'electronics.chip'), () => false);
  // "Now a white background, and slower": only when a film is the last thing that was made in this conversation, and no code since.
  const lastAnswer = [...messages].reverse().find((m) => m.role === 'assistant');
  const refilm = orchestrate && !films && typeof body.conversationId === 'string' && !pictures.length && filmChange(said) && !/```(?!aro-plan)/.test(lastAnswer ? textOf(lastAnswer.content) : '')
    ? proposeFilmChange(said, await db!.rpc<LastMade[]>('aro_job_list', { p_user: user.uid, p_filter: { conversation_id: body.conversationId.slice(0, 128), limit: 1 } }).then((l) => l?.[0], () => undefined))
    : null;
  // "Now draw its silicon": only when a finished chip design is the last thing that was made here.
  const drawn = drawIt && silicon
    ? proposeSilicon(await db!.rpc<LastMade[]>('aro_job_list', { p_user: user.uid, p_filter: { conversation_id: body.conversationId!.slice(0, 128), limit: 1 } }).then((l) => l?.[0], () => undefined))
    : null;
  const foundPlan = drawn ?? refilm ?? (orchestrate
    ? proposePlan(foreign ? [said, ...(lastUserText.match(/```document\n[\s\S]*?\n```/g) ?? [])].join('\n\n') : lastUserText, { animation3d: cloudBlenderEnabled(env), voice: voiceEnabled(env), showcase, models, songs, films, boards, silicon })
    : null);
  /** This user's plan doesn't include what they asked to be made: told first, and then answered in words. */
  let notIncluded = '';
  if (foundPlan) {
    const proposal = await planFor(foundPlan);
    const created = await db!.rpc<{ plan?: { id: string }; error?: string; reason?: string; plan_id?: string }>('aro_job_plan_create', {
      p_user: user.uid,
      p_plan: {
        title: proposal.title, summary: proposal.summary, notes: proposal.notes, jobs: proposal.jobs,
        conversation_id: typeof body.conversationId === 'string' ? body.conversationId.slice(0, 128) : null,
      },
      p_approve: proposal.autoStart === true,
    }).catch((e) => (console.warn('plan creation failed', e), null));
    if (created?.plan) {
      // No model ran: the request is given back.
      await refund(db!, user.uid, aro!.aroModel, aro!.authorization.via).catch((e) => console.error('ai-router: refund failed', e));
      metaExtra.plan = created.plan.id;
      const planStream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(sseFrame({ meta: { servedBy: 'aro', model: 'orchestrator', ...metaExtra } }));
          new StepTracker((f) => controller.enqueue(f)).record('plan', `Made a plan · ${plural(proposal.jobs.length, 'step')}`, {
            detail: proposal.title,
            items: proposal.jobs.map((j) => ({ title: j.title })),
          });
          controller.enqueue(sseFrame({ plan: created.plan }));
          controller.enqueue(sseFrame({ delta: proposal.intro + planBlock(created.plan!.id) }));
          controller.enqueue(SSE_DONE);
          controller.close();
        },
      });
      return new Response(planStream, { headers: SSE_HEADERS });
    }
    if (created?.reason === 'plan' && created.error) {
      notIncluded = created.error;
      if (created.plan_id) await db!.rpc('aro_job_plan_cancel', { p_user: user.uid, p_plan: created.plan_id }).catch((e) => console.warn('ai-router: plan not cancelled', e));
      finalMessages = withSystemBlock(finalMessages, 'The user asked for something to be made that their ARO plan does not include. ARO has already told them so. Answer the subject itself in words, fully, and do not say that anything was made.');
    }
  }

  // The reader's connection dropped, or they pressed Stop: the model stops too, and an unanswered message is given back.
  const gone = new AbortController();
  const stream = new ReadableStream<Uint8Array>({
    cancel: () => gone.abort(new DOMException('The reader left', 'AbortError')),
    async start(raw) {
      let finished = () => {};
      deps.background?.(new Promise<void>((resolve) => { finished = resolve; }));
      const controller = patientWriter(raw, gone);
      let answered = false;
      const started = Date.now();
      // Ends before the platform ends the worker, so that nothing is cut off without a word.
      const outOfTime = new AbortController();
      const clock = setTimeout(() => outOfTime.abort(new DOMException('Out of time', 'TimeoutError')), timeInWorker(deps.bootedAt, started, deps.workerWallMs));
      let firstWord: (awake: boolean) => void = () => {};
      // Reading a picture, searching the web or a slow first token can take a while: keep the connection busy.
      const stopPings = keepAlive(raw);
      let served: Endpoint | undefined;
      let usage: Usage | undefined;
      const steps = new StepTracker((f) => controller.enqueue(f));
      try {
        if (notIncluded) controller.enqueue(sseFrame({ delta: `${notIncluded}\n\n` }));
        // What ARO already did before the answer started: the user's documents, memories, help articles.
        if (kb.documents > 0 && (kb.searched || passages.length)) {
          const titles = [...new Set(passages.map((p) => p.title))];
          steps.record('docs', passages.length
            ? `Searched your documents · ${plural(passages.length, 'passage')} from ${plural(titles.length, 'document')}`
            : 'Searched your documents · nothing relevant', { ms: kbMs, items: titles.map((title) => ({ title })) });
        }
        if (memoryEvents.forgotten?.length) steps.record('memory', `Removed ${plural(memoryEvents.forgotten.length, 'memory', 'memories')}`);
        if (command?.type === 'remember' && memoryEvents.saved?.length) steps.record('memory', 'Saved to memory', { items: memoryEvents.saved.map((title) => ({ title })) });
        if (remembered.length) steps.record('memory', `Recalled ${plural(remembered.length, 'memory', 'memories')}`, { items: remembered.map((title) => ({ title })) });
        if (help.length) steps.record('help', 'Checked ARO help', { items: help.map((a) => ({ title: a.title })) });

        // "Only my documents" and nothing relevant found: say so instead of letting the model guess.
        if (strict && !passages.length) {
          controller.enqueue(sseFrame({ meta: { servedBy: 'knowledge', model: 'knowledge-base', ...metaExtra } }));
          controller.enqueue(sseFrame({ delta: kb.documents ? notFoundMessage(kb.documents) : EMPTY_KB_MESSAGE }));
          if (aro && db) await refund(db, user.uid, aro.aroModel, aro.authorization.via).catch((e) => console.error('ai-router: refund failed', e));
          answered = true;
          return;
        }
        const hit = useCache ? await cacheGet(db, key) : null;
        if (hit !== null) {
          answered = true;
          served = endpoints[0];
          controller.enqueue(sseFrame({ meta: { servedBy: 'aro', model: served.model, ...metaExtra, cached: true } }));
          controller.enqueue(sseFrame({ delta: script(hit) }));
          await logUsage(db, { ...logBase, model: served.model, servedBy: 'aro', latencyMs: Date.now() - started, status: 'cache_hit' }, env, deps.fetchImpl);
          return;
        }

        // A long spoken message is read once on its own first, so ARO answers what was meant, all of it
        // (docs/UNDERSTANDING_MESSAGES.md). Not for ARO Discuss, where the text itself is the subject.
        if (!discussion && (looksSpoken(lastUserText) || looksSpoken(said))) {
          controller.enqueue(sseFrame({ status: 'Working out what you mean…' }));
          const reading = steps.start('think', 'Working out what you mean');
          const context = messages.filter((m) => m.role === 'user' || m.role === 'assistant').slice(-5, -1)
            .map((m) => `${m.role === 'user' ? 'User' : 'ARO'}: ${textOf(m.content).slice(0, 700)}`).join('\n');
          const read = await understand(endpoints, lastUserText, {
            fetchImpl: deps.fetchImpl, context: context || undefined, timeoutMs: 12_000,
            onUsage: (t, endpoint, ms) => {
              logUsage(db, { ...logBase, model: endpoint.model, servedBy: endpoint.servedBy, usage: t.usage, latencyMs: ms }, env, deps.fetchImpl).catch(() => {});
            },
          });
          if (read) {
            steps.done(reading, { title: `Understood: ${read.meaning}`, items: read.requests.map((title) => ({ title })) });
            finalMessages = withSystemBlock(finalMessages, readingBlock(read));
          } else {
            steps.done(reading, { title: 'Read your message' });
          }
        }

        // ARO Discuss, Verify: the user's own claims are checked against fresh sources before ARO answers, and the
        // verdicts are given to the model to use as they are (never upgraded).
        let textCheck: Awaited<ReturnType<typeof verifyAnswer>> | undefined;
        if (discussion?.approach === 'verify' && discussion.check) {
          controller.enqueue(sseFrame({ status: 'Checking the claims in your text…' }));
          const checking = steps.start('verify', 'Checking the claims in your text');
          const checkers = endpoints.some((e) => e.kind === 'openai' || e.kind === 'anthropic')
            ? endpoints
            : env('ARO_MODEL_BASE_URL') ? aroEndpoints('text', 'aro-1.5', env).slice(0, 1) : [];
          const checkStarted = Date.now();
          textCheck = await verifyAnswer("(The user submitted their own text and asked for its claims to be checked.)", discussion.text.slice(0, 12_000), {
            endpoints: checkers,
            web: { env, fetchImpl: deps.fetchImpl },
            fetchImpl: deps.fetchImpl,
            documents: [],
          });
          await logUsage(db, { ...logBase, model: checkers[0]?.model ?? endpoints[0].model, servedBy: checkers[0]?.servedBy ?? endpoints[0].servedBy, latencyMs: Date.now() - checkStarted, status: textCheck ? 'ok' : 'error' }, env, deps.fetchImpl);
          if (textCheck) {
            const supported = textCheck.claims.filter((c) => c.verdict === 'supported').length;
            steps.done(checking, {
              title: textCheck.claims.length
                ? `Checked ${plural(textCheck.claims.length, 'claim')} in your text · ${supported} supported`
                : 'Checked your text · no factual claims to check',
              items: textCheck.sources,
            });
          } else {
            steps.fail(checking, { title: "Couldn't check your text this time" });
          }
          finalMessages = withSystemBlock(finalMessages, `FACT-CHECK OF THE USER'S TEXT (computed by ARO from fetched sources; use these verdicts exactly):\n${factCheckLines(textCheck)}`);
        }

        // Deterministic offloading: arithmetic and dates are computed by exact tools, not by the model.
        const computed = await computeForChat(finalMessages, endpoints, deps.fetchImpl, undefined, foreign ? said : undefined);
        if (computed.block) {
          if (computed.results.length) {
            controller.enqueue(sseFrame({ status: `Computed ${computed.results.length} exact value(s)` }));
            steps.record('compute', `Worked out ${plural(computed.results.length, 'exact value')}`, { items: computed.results.map((title) => ({ title })) });
          }
          metaExtra.computed = computed.results;
          finalMessages = withSystemBlock(finalMessages, computed.block);
        }

        if (toolServers.length) {
          const names = toolServers.map((c) => c.login).join(', ');
          controller.enqueue(sseFrame({ status: `Reading from ${names}…` }));
          finalMessages = withSystemBlock(finalMessages, await readConnectedTools(db!, env, user.uid, toolServers, lastUserText, endpoints, deps, steps, metaExtra));
        }
        if (openAsk) {
          const ev = openRepoEvent(openAsk);
          metaExtra.openRepo = ev;
          steps.record('connect', openAsk.kind === 'open' ? `Found ${openAsk.repo.owner}/${openAsk.repo.name}` : `Found ${openAsk.repos.length} repositories called ${openAsk.name}`);
          finalMessages = withSystemBlock(finalMessages, openAsk.kind === 'open'
            ? `The user asked to open their repository ${openAsk.repo.owner}/${openAsk.repo.name}. Code work happens in ARO Code, and the app ` +
              `shows an "Open in ARO Code" button under your answer that takes the request there. In one or two sentences, say so. ` +
              "Don't claim you opened, read or changed anything in it."
            : `The user asked to open "${openAsk.name}", and more than one of their repositories has that name ` +
              `(${openAsk.repos.map((r) => `${r.owner}/${r.name}`).join(', ')}). The app shows a button for each; ask which one in one sentence.`);
        }
        // Electronics: for this message only, so the next question about something else gets an ordinary answer. The
        // tools are named only when they are switched on (aro_engines).
        const electronics = strict || discussion ? null : aboutElectronics(said) ?? (parts ? 'circuit' : null);
        if (electronics) {
          const engines = db && body.orchestrate !== false ? await db.rpc<{ id: string }[]>('aro_engine_list', {}).catch(() => []) : [];
          finalMessages = withSystemBlock(finalMessages, electronicsBlock(electronics, !!engines?.some((e) => e.id === 'electronics.design'), !!engines?.some((e) => e.id === 'electronics.board'), !!engines?.some((e) => e.id === 'electronics.chip')));
        }
        if (parts) {
          finalMessages = withSystemBlock(finalMessages, partsBlock(parts));
          const known = parts.found.filter((f) => f.parts.length).map((f) => f.asked).join(', ');
          steps.record('docs', parts.sheets.length ? `Read the data sheet${parts.sheets.length > 1 ? 's' : ''} of ${parts.sheets.map((s) => s.name).join(' and ')}` : `Looked up ${known} in the parts library`, {
            ms: partsDone.ms, items: [...parts.sheets.map((s) => ({ title: `${s.name} data sheet`, url: s.url })), ...parts.closed.map((c) => ({ title: `${c.name}: ${c.why}`, url: c.url }))],
          });
        }
        // They want something a studio does (an app, a song, a video) or talk about it: a button takes them there.
        // Only for apps that show the button (studioHints), and not when this message already offers a repository.
        const mayHint = body.studioHints === true && !openAsk && !discussion && !strict && !help.length;
        const visual = mayHint ? recallVisual(said, visuals ?? [], messages.filter((m) => m.role === 'user').length <= 1) : null;
        if (visual) {
          metaExtra.studio = recallHint(visual);
          steps.record('memory', `Found your project ${visual.name}`);
          finalMessages = withSystemBlock(finalMessages, recallBlock(visual));
        }
        // Asked from inside a Studio ("Ask ARO"): ARO knows where, and doesn't send them to where they already are.
        const place = placeOf(body.place);
        if (place && place !== 'chat') finalMessages = withSystemBlock(finalMessages, placeBlock(place));
        const pointed = mayHint && !visual ? studioHint([...saidBefore, said], body.practice === true) : null;
        const found = pointed?.studio === place ? null : pointed;
        // Something to be made goes first ("build an interview app").
        const practice = mayHint && !visual && found?.want !== 'make' ? practised : null;
        if (practice) {
          const button = !practice.follow || found?.studio === 'practice' ? practiceHint(practice) : null;
          if (button) metaExtra.studio = button;
          steps.record('memory', `Found your practice ${practice.session.title}`);
          finalMessages = withSystemBlock(finalMessages, practiceBlock(practice, button));
        }
        // An app from before ARO Vision has no button for it, so nothing is said about one.
        const hint = practice || (found?.studio === 'vision' && body.visualProjects !== true) ? null : found;
        if (hint) {
          metaExtra.studio = hint;
          finalMessages = withSystemBlock(finalMessages, studioBlock(hint));
        }
        if (mailNote) {
          steps.record('connect', 'Your mailbox isn\'t connected');
          finalMessages = withSystemBlock(finalMessages, mailNote);
        }
        if (missing.length) {
          for (const e of missing) steps.record('connect', `${e.label.replace(/\s*\(.*\)$/, '')} isn't connected`);
          metaExtra.connect = missing.map((e) => ({ catalog: e.id, label: e.label.replace(/\s*\(.*\)$/, ''), auth: e.auth }));
          finalMessages = withSystemBlock(finalMessages, connectHint(missing));
        }

        let sources: SearchResult[] = [];
        if (web) {
          controller.enqueue(sseFrame({ status: 'Searching the web…' }));
          const found = await webContext(lastUserText, finalMessages, endpoints, env, deps.fetchImpl, steps);
          sources = found.results;
          controller.enqueue(sseFrame({ status: found.status, web: { query: found.query, sources } }));
          metaExtra.web = { query: found.query, provider: found.provider, sources: sources.map(({ title, url }) => ({ title, url })) };
          finalMessages = withSystemBlock(finalMessages, found.block);
        }

        // Pictures: to the model itself when it sees, else ARO Vision (or another model on the user's key) reads them first.
        let pictureNote = '';
        const textMessages = finalMessages;
        let gateway: VisionGateway | null = null;
        let capability: VisionCapability | undefined;
        const lookStarted = Date.now();
        const readThem = async () => {
          const looking = steps.start('vision', pictures.length === 1 ? 'Looking at the picture' : `Looking at ${pictures.length} pictures`);
          let reading: Reading;
          try {
            reading = await gateway!.read(pictures, asked!.question);
          } catch (err) {
            steps.fail(looking, { title: "Couldn't read the picture" });
            await gateway!.record({ route: 'failed', capability: capability!, pictures: pictures.length, ms: Date.now() - lookStarted });
            throw new ProviderError(
              `The ${pictures.length === 1 ? 'picture' : 'pictures'} couldn't be read just now, so your question wasn't answered. Try again in a moment. ` +
                `(${err instanceof Error ? err.message.slice(0, 300) : 'no reason given'})`,
              err instanceof ProviderError ? err.status : 502, false,
            );
          }
          steps.done(looking, {
            title: `${reading.by} looked at ${reading.read === 1 ? 'the picture' : `${reading.read} pictures`}`,
            items: reading.reports.flatMap((r) => (r ? [{ title: r.summary.slice(0, 160) }] : [])),
          });
          if (aroInputBudget) aroInputBudget += pictureRoom;
          finalMessages = withReading(withSystemBlock(textMessages, REPORT_RULE), asked!, reading);
          if (aroInputBudget) finalMessages = fitToContext(finalMessages, aroInputBudget).messages;
          metaExtra.vision = { route: 'read', reader: reading.by, pictures: pictures.length, read: reading.read, reused: reading.cached };
          if (!aro) {
            pictureNote = `\n\n_${endpoints[0]!.model} can't see pictures, so ${reading.by} looked at ` +
              `${reading.read === 1 ? 'the picture' : `the ${reading.read} pictures`} for it._`;
          }
          await gateway!.record({ route: 'read', capability: capability!, pictures: pictures.length, reading, ms: Date.now() - lookStarted });
          controller.enqueue(sseFrame({ status: 'Preparing the answer…' }));
        };
        if (asked) {
          gateway = new VisionGateway(endpoints[0]!, {
            db, user: user.uid, admin: limits.admin === true, env, fetchImpl: deps.fetchImpl, conversationId: body.conversationId, surface: 'chat', traceId,
            onStatus: (status) => controller.enqueue(sseFrame({ status })),
            log: (c) => logUsage(db, {
              ...logBase, provider: c.endpoint.provider, aroModel: c.endpoint.provider === 'aro' ? 'aro-vision' : undefined,
              model: c.endpoint.model, servedBy: c.endpoint.servedBy, usage: c.usage, latencyMs: c.latencyMs, status: c.status,
            }, env, deps.fetchImpl),
          });
          let plan = await gateway.plan(pictures);
          capability = plan.capability;
          // Earlier pictures the message doesn't ask about are not read again: the notes on them are enough.
          if (plan.route !== 'native' && !asked.about) asked = null;
          else if (plan.route === 'unavailable') {
            await gateway.record({ route: 'unavailable', capability, pictures: pictures.length, ms: Date.now() - lookStarted });
            throw new ProviderError(plan.message, 400, false);
          } else if (plan.route === 'read') {
            try {
              await readThem();
            } catch (err) {
              // Nobody could read it, and ARO doesn't know this model: it may see pictures after all.
              if (capability.state !== 'unknown') throw err;
              plan = { route: 'native', capability };
            }
          }
          if (asked && plan.route === 'native') {
            controller.enqueue(sseFrame({ status: 'Looking at the picture…' }));
            if (aroInputBudget) aroInputBudget += pictureRoom;
            finalMessages = withPictures(withSystemBlock(textMessages, NATIVE_RULE), asked);
            metaExtra.vision = { route: 'native', pictures: pictures.length };
          }
        }

        let answer = '';
        const send = (frame: Uint8Array) => {
          answered = true;
          firstWord(true);
          controller.enqueue(frame);
        };
        const streamOptions: StreamOptions = {
          adlam: adlam && !foreign?.weak,
          maxTokens,
          onText: (text) => { if (answer.length <= MAX_REVIEWED_ANSWER_CHARS) answer += text; },
          // Long answers continue automatically instead of stopping mid-sentence ("Short answers" mode stays short).
          continueRounds: mode === 'short' ? 0 : limits.admin ? ADMIN_CONTINUE_ROUNDS : CONTINUE_ROUNDS,
          fit: aroInputBudget ? (m) => fitToContext(m, aroInputBudget!).messages : undefined,
          deadline: started + CONTINUE_DEADLINE_MS,
          onContinue: (round) => steps.record('continue', round === 1 ? 'Kept writing the long answer' : `Kept writing the long answer (part ${round + 1})`),
        };
        let result: Awaited<ReturnType<typeof streamWithFallback>> | undefined;
        const modelFetch = fetchUntil(deps.fetchImpl ?? fetch, gone.signal, outOfTime.signal);
        firstWord = watchWaking(endpoints[0], steps, deps.fetchImpl);
        try {
          result = await streamWithFallback(endpoints, finalMessages, thinking, modelFetch, send, metaExtra, streamOptions);
          if (asked && hasPictures(finalMessages)) {
            await gateway!.record({ route: 'native', capability: capability!, pictures: pictures.length, ms: Date.now() - lookStarted });
          }
        } catch (firstError) {
          let err = firstError;
          // The model refused the picture itself (never a key, limit or server problem): ARO Vision reads it, and the
          // same model answers.
          if (!answered && asked && hasPictures(finalMessages) && gateway!.refused(err)) {
            const plan = await gateway!.plan(pictures);
            capability = plan.capability;
            if (plan.route === 'unavailable') throw new ProviderError(plan.message, 400, false);
            if (aroInputBudget) aroInputBudget -= pictureRoom;
            await readThem();
            try {
              result = await streamWithFallback(endpoints, finalMessages, thinking, modelFetch, send, metaExtra, streamOptions);
              err = undefined;
            } catch (again) {
              err = again;
            }
          }
          if (err !== undefined) {
            // A free model whose host is down (OpenRouter's "DEGRADED function", a 503): another free model on the
            // same key answers instead, and the answer says so. Paid models never switch.
            const failed = (err as { endpoint?: Endpoint }).endpoint ?? endpoints[0];
            const backups = !answered && provider !== 'aro' && err instanceof ProviderError && err.hostDown
              ? await freeBackups(failed, hasPictures(finalMessages) ? 'vision' : 'chat', deps.fetchImpl ?? fetch, env)
              : [];
            if (!backups.length) throw err;
            controller.enqueue(sseFrame({ status: `${failed.model} isn't answering right now. Trying ${backups[0].model}, also free…` }));
            try {
              result = await streamWithFallback(backups, finalMessages, thinking, modelFetch, send, metaExtra, streamOptions);
            } catch (backupErr) {
              console.warn(`ai-router: free backups failed too: ${(backupErr as Error).message}`);
              throw err;
            }
            controller.enqueue(sseFrame({ delta: `\n\n_${failed.model} isn't answering right now, so ${result.endpoint.model}, also free, answered instead._` }));
          }
        }
        served = result!.endpoint; // every failure above has thrown
        usage = result!.usage;
        if (pictureNote) controller.enqueue(sseFrame({ delta: pictureNote }));
        if (foreign?.weak) controller.enqueue(sseFrame({ delta: WEAK_NOTE }));
        if (sources.length) controller.enqueue(sseFrame({ delta: sourcesMarkdown(sources) }));
        await logUsage(db, { ...logBase, model: served.model, servedBy: served.servedBy, usage, latencyMs: Date.now() - started }, env, deps.fetchImpl);

        // Citation check: every [Kn] must exist and be backed by its passage.
        if (passages.length) {
          const check = verifyCitations(answer, passages, strict);
          controller.enqueue(sseFrame({ citations: check }));
          const extra = citationNote(check) + knowledgeSources(passages, check.cited);
          if (extra) controller.enqueue(sseFrame({ delta: extra }));
        }

        // Figures quoted from a data sheet have to stand on the page that was named.
        if (parts?.sheets.length) {
          const extra = sheetLinks(parts, answer) + quoteNote(wrongQuotes(answer, parts.sheets));
          if (extra) controller.enqueue(sseFrame({ delta: extra }));
        }

        if (textCheck !== undefined) {
          controller.enqueue(sseFrame({ verification: textCheck, verified: 'user_text' }));
          controller.enqueue(sseFrame({ delta: verificationMarkdown(textCheck).replace('**ARO Verified', '**ARO Verified, your text').replace('this answer couldn\'t', 'your text couldn\'t') }));
        }
        // ARO Discuss, Develop: the suggested edits whose original words really are in the user's text.
        if (discussion) {
          const suggestions = parseSuggestions(answer, discussion.text);
          if (suggestions.length) controller.enqueue(sseFrame({ suggestions }));
        }

        // ARO Verified: check the answer's key claims against fresh sources (and the documents it used).
        if (verify && worthVerifying(answer)) {
          controller.enqueue(sseFrame({ status: 'Checking the answer against sources…' }));
          const checking = steps.start('verify', 'Checking the answer against sources');
          const checkers = served.kind === 'openai' || served.kind === 'anthropic'
            ? [served]
            : env('ARO_MODEL_BASE_URL') ? aroEndpoints('text', 'aro-1.5', env).slice(0, 1) : [];
          const verifyStarted = Date.now();
          const verification = await verifyAnswer(lastUserText, answer, {
            endpoints: checkers,
            web: { env, fetchImpl: deps.fetchImpl },
            fetchImpl: deps.fetchImpl,
            documents: passages.map((p) => ({ title: `${p.title} (part ${p.part})`, url: `kb:${p.docId}#${p.part}`, text: p.content })),
          });
          await logUsage(db, { ...logBase, model: checkers[0]?.model ?? served.model, servedBy: checkers[0]?.servedBy ?? served.servedBy, latencyMs: Date.now() - verifyStarted, status: verification ? 'ok' : 'error' }, env, deps.fetchImpl);
          if (verification) {
            const supported = verification.claims.filter((c) => c.verdict === 'supported').length;
            steps.done(checking, {
              title: verification.claims.length
                ? `Checked ${plural(verification.claims.length, 'claim')} · ${supported} supported · ${verification.confidence} confidence`
                : 'Checked the answer · nothing to check',
              items: verification.sources,
            });
          } else {
            steps.fail(checking, { title: "Couldn't check the answer this time" });
          }
          controller.enqueue(sseFrame({ verification }));
          controller.enqueue(sseFrame({ delta: verificationMarkdown(verification) }));
        }

        // Second check for long code answers: a fresh-context review; its findings are appended to the answer.
        let review: Review | null = null;
        if (body.review !== false && codeLines(answer) >= CODE_REVIEW_MIN_LINES && (served.kind === 'openai' || served.kind === 'anthropic')) {
          controller.enqueue(sseFrame({ status: 'Double-checking the code…' }));
          const checkingCode = steps.start('review', 'Double-checking the code');
          const reviewStarted = Date.now();
          review = await runReview([served], CODE_ANSWER_REVIEW_SYSTEM, `The question:\n${lastUserText.slice(0, 6_000)}\n\nThe answer to review:\n${answer}`, {
            fetchImpl: deps.fetchImpl,
            maxTokens: 900,
          });
          if (review) {
            const blockers = review.issues.filter((i) => i.severity === 'blocker').length;
            steps.done(checkingCode, {
              title: !review.issues.length
                ? 'Double-checked the code · no problems found'
                : blockers
                ? `Double-checked the code · ${plural(blockers, 'problem')} to fix`
                : `Double-checked the code · ${plural(review.issues.length, 'note')}`,
            });
            await logUsage(db, { ...logBase, model: served.model, servedBy: served.servedBy, usage: review.usage, latencyMs: Date.now() - reviewStarted }, env, deps.fetchImpl);
            controller.enqueue(sseFrame({ review: { verdict: review.verdict, issues: review.issues } }));
            if (review.issues.length) controller.enqueue(sseFrame({ delta: reviewMarkdown(review) }));
          } else {
            steps.fail(checkingCode, { title: "Couldn't double-check the code this time" });
          }
        }
        // Memory: durable facts/preferences the user just stated about themselves (memory on only).
        if (memory.enabled && !command && hasMemoryCue(lastUserText)) {
          const proposed = await extractMemories(served, lastUserText, deps.fetchImpl);
          const saved: string[] = [];
          for (const m of proposed) {
            const r = await db!.rpc<{ saved: boolean }>('aro_memory_add', { p_user: user.uid, p_kind: m.kind || kindOf(m.content), p_content: m.content, p_source: 'auto' })
              .catch(() => null);
            if (r?.saved) saved.push(m.content);
          }
          if (saved.length) {
            memoryEvents.saved = saved;
            steps.record('memory', 'Saved to memory', { items: saved.map((title) => ({ title })) });
          }
        }
        if (memoryEvents.saved?.length || memoryEvents.forgotten?.length) controller.enqueue(sseFrame({ memory: memoryEvents }));

        // A long conversation: fold its oldest messages into this chat's memory, so the next answers remember them.
        if (compactedNow) {
          steps.record('memory', `Compacted ${plural(compactedNow, 'earlier message', 'earlier messages')} into this chat's memory`);
        } else if (answer.trim()) {
          const folded = await compactConversation([...convMemory.recent, { role: 'assistant', content: answer }], convMemory.memory, {
            db, user: user.uid, conversationId: body.conversationId, endpoint: served, fetchImpl: deps.fetchImpl,
          });
          if (folded) steps.record('memory', `Compacted ${plural(folded, 'earlier message', 'earlier messages')} into this chat's memory`);
        }

        if (useCache && !review?.issues.length && served.servedBy === 'aro' && answer.trim() && answer.length <= MAX_CACHED_ANSWER_CHARS) {
          await cachePut(db, key, aro!.aroModel, answer);
        }
      } catch (err) {
        let message = err instanceof Error ? err.message : 'Unknown streaming error';
        if (message === KEY_REFUSED && db) {
          // Looked at now, not only at the next round of the watch. What it says is for admins alone.
          const found = await watchModel(db, env, deps.fetchImpl).catch(() => null);
          if (found && limits.admin) message = found;
        }
        firstWord(false);
        steps.failOpen();
        // Nothing was answered: give the request (or credits) back, before anything else that could go wrong.
        if (aro && db && !answered) {
          await refund(db, user.uid, aro.aroModel, aro.authorization.via).catch((e) =>
            console.error('ai-router: refund failed', e)
          );
        }
        // The time was up. Half an answer is kept and can be continued; without a word the message is asked again:
        // by the app itself when it knows how (comesBack), else by the user.
        if (outOfTime.signal.aborted && answered) controller.enqueue(sseFrame({ delta: MORE_NOTICE }));
        else if (outOfTime.signal.aborted && body.comesBack === true) controller.enqueue(sseFrame({ again: true }));
        else controller.enqueue(sseFrame({ error: outOfTime.signal.aborted ? STILL_WAKING : message }));
        const failed = served ?? (err as { endpoint?: Endpoint }).endpoint ?? endpoints[0];
        await logUsage(db, { ...logBase, model: failed.model, servedBy: failed.servedBy, usage, latencyMs: Date.now() - started, status: 'error' }, env, deps.fetchImpl);
      } finally {
        clearTimeout(clock);
        firstWord(false);
        stopPings();
        controller.enqueue(SSE_DONE);
        controller.close();
        finished();
      }
    },
  });

  return new Response(stream, { headers: SSE_HEADERS });
}

/** Answers with at least this many lines inside code blocks get a second, fresh-context check. */
export const CODE_REVIEW_MIN_LINES = 30;
const MAX_REVIEWED_ANSWER_CHARS = 60_000;
const CODE_ANSWER_REVIEW_SYSTEM = 'You double-check an assistant\'s answer that contains code, before the user relies on it. ' +
  'Look for real bugs: code that would not run or compile, wrong logic, wrong API usage, missing imports, security problems, ' +
  'or code that does not do what the question asked. Answer by calling submit_review.\n' + REVIEW_RULES;

/** Lines inside ``` fenced code blocks. */
export function codeLines(text: string): number {
  let inside = false, count = 0;
  for (const line of text.split('\n')) {
    if (/^\s*```/.test(line)) inside = !inside;
    else if (inside && line.trim()) count++;
  }
  return count;
}

export function reviewMarkdown(review: Review): string {
  const lines = review.issues.map((i) => `- ${i.severity === 'blocker' ? '**Must fix:**' : 'Note:'} ${i.file ? `\`${i.file}\` — ` : ''}${i.problem}`);
  return `\n\n---\n**Second check** — a review of the code above found:\n${lines.join('\n')}`;
}

/** Room kept in ARO's window for a picture, and for a report on pictures. */
const IMAGE_TOKENS = 800;
const REPORT_TOKENS = 5_500;

const EMPTY_KB_MESSAGE = 'Your Knowledge Base is empty, so there is nothing to answer from yet. Add documents in ' +
  'Knowledge Base, or turn off "Only my documents" to get a general answer.';

const REPEAT_WINDOW = 400;
const REPEAT_NOTICE = '\n\n[Stopped: this answer started repeating itself, so it is probably unreliable. ' +
  "For languages ARO doesn't know well, please check with a native speaker.]";

/** True when the end of the text is one short word or chunk repeated many times ("ọkụ ọkụ ọkụ …"). */
export function isRepeating(text: string): boolean {
  return /(\S{1,20}?)(?:[\s,.;:!?-]*\1){15,}[\s,.;:!?-]*\S{0,20}$/u.test(text);
}

export interface StreamOptions {
  maxTokens?: number;
  /** The user writes in Adlam: the model's Fulfulde is sent in that script. */
  adlam?: boolean;
  /** Called with each piece of answer text (not thinking), as the model wrote it. */
  onText?: (text: string) => void;
  /**
   * Extra rounds when an answer is cut by the max-tokens cap: the model continues from its last word,
   * streamed into the same answer. 0 = never continue.
   */
  continueRounds?: number;
  /** Shrinks a continuation request to the model's window (ARO's is small). */
  fit?: (messages: ChatMessage[]) => ChatMessage[];
  /** No new continuation round after this time (epoch ms): the request must end in time. */
  deadline?: number;
  /** Called when a continuation round starts (1, 2, …). */
  onContinue?: (round: number) => void;
  now?: () => number;
}

/** Long answers continue automatically for this many extra rounds. */
export const CONTINUE_ROUNDS = 4;
/** Admins: as many rounds as fit in the request's time. */
export const ADMIN_CONTINUE_ROUNDS = 20;
/** How much of the answer so far a continuation request shows the model (its tail). */
const CONTINUE_TAIL_CHARS = 12_000;
export const CONTINUE_PROMPT = 'Your previous answer was cut off by the length limit. Continue it exactly from where it stopped: ' +
  'do not repeat anything, do not add an introduction, a summary or a closing; just keep writing from the last word ' +
  '(inside the same code block, table or list if you were in one).';
export const MORE_NOTICE = '\n\n_[This answer is long. Say **continue** to get the rest.]_';

/**
 * Tries each endpoint in order. Moves to the next one only if the current
 * one failed before producing any output, so users never see two answers
 * glued together. When an answer is cut by the length cap, the same model
 * continues it (up to `continueRounds` times) into the same stream, so long
 * answers arrive whole. Returns the endpoint that answered and its token usage.
 */
export async function streamWithFallback(
  endpoints: Endpoint[],
  messages: ChatMessage[],
  thinking: boolean,
  fetchImpl: typeof fetch | undefined,
  emit: (frame: Uint8Array) => void,
  metaExtra: Record<string, unknown> = {},
  options: StreamOptions = {},
): Promise<{ endpoint: Endpoint; usage?: Usage; continued?: number; cut?: boolean }> {
  let lastError: unknown;
  const now = options.now ?? Date.now;
  for (const [index, endpoint] of endpoints.entries()) {
    let started = false;
    let usage: Usage | undefined;
    const addUsage = (u: { input: number; output: number; cached?: number; costUsd?: number }) => {
      const cost = u.costUsd === undefined && usage?.costUsd === undefined ? undefined : (usage?.costUsd ?? 0) + (u.costUsd ?? 0);
      usage = {
        input: (usage?.input ?? 0) + u.input, output: (usage?.output ?? 0) + u.output, cached: (usage?.cached ?? 0) + (u.cached ?? 0),
        ...(cost === undefined ? {} : { costUsd: cost }),
      };
    };
    const meta = () => sseFrame({ meta: { servedBy: endpoint.servedBy, model: endpoint.model, ...metaExtra } });
    try {
      let tail = '';
      let answer = '';
      let round = 0;
      let request = messages;
      const adlam = options.adlam ? new AdlamStream() : null;
      /** What the converter still holds back, before anything else is sent. */
      const rest = () => {
        const text = adlam?.end();
        if (text) emit(sseFrame({ delta: text }));
      };
      while (true) {
        let stop: string | undefined;
        try {
          for await (const event of streamChat(endpoint, request, { thinking: thinking && round === 0, fetchImpl, maxTokens: options.maxTokens })) {
            if (event.type === 'usage') {
              addUsage(event);
              continue;
            }
            if (event.type === 'stop') {
              stop = event.reason;
              continue;
            }
            if (!started) {
              started = true;
              emit(meta());
            }
            if (event.type === 'content') {
              tail = (tail + event.text).slice(-REPEAT_WINDOW);
              if (isRepeating(tail)) {
                // The model is stuck repeating itself: stop and say so instead of streaming filler.
                rest();
                emit(sseFrame({ delta: REPEAT_NOTICE }));
                return { endpoint, usage, continued: round };
              }
              answer += event.text;
              options.onText?.(event.text);
            }
            const text = event.type === 'content' && adlam ? adlam.push(event.text) : event.text;
            if (text) emit(sseFrame(event.type === 'thinking' ? { thinking: text } : { delta: text }));
          }
        } catch (err) {
          // A continuation that fails keeps what was already written and says how to get the rest.
          if (round === 0) throw err;
          console.warn(`ai-router: continuation ${round} failed: ${(err as Error).message}`);
          rest();
          emit(sseFrame({ delta: MORE_NOTICE }));
          return { endpoint, usage, continued: round - 1, cut: true };
        }
        if (stop !== 'length' || !answer.trim() || !options.continueRounds) break;
        if (round >= options.continueRounds || (options.deadline && now() > options.deadline)) {
          rest();
          emit(sseFrame({ delta: MORE_NOTICE }));
          return { endpoint, usage, continued: round, cut: true };
        }
        round++;
        emit(sseFrame({ status: 'Continuing the answer…' }));
        options.onContinue?.(round);
        request = [
          ...messages,
          { role: 'assistant', content: answer.slice(-CONTINUE_TAIL_CHARS) },
          { role: 'user', content: CONTINUE_PROMPT },
        ];
        if (options.fit) request = options.fit(request);
      }
      if (!started) emit(meta());
      rest();
      return { endpoint, usage, continued: round };
    } catch (err) {
      lastError = err;
      if (err && typeof err === 'object') (err as { endpoint?: Endpoint }).endpoint = endpoint;
      const canRetry = !started && canTryNext(err) && index < endpoints.length - 1;
      if (!canRetry) throw err;
      console.warn(`ai-router: ${endpoint.servedBy} failed, trying next endpoint: ${(err as Error).message}`);
    }
  }
  throw lastError;
}

/** Appends text to the one system message (Qwen/ARO's chat template expects a single system message, first). */
export function withSystemBlock(messages: ChatMessage[], text: string): ChatMessage[] {
  const sys = messages.findIndex((m) => m.role === 'system' && typeof m.content === 'string');
  return sys >= 0
    ? messages.map((m, i) => (i === sys ? { ...m, content: `${m.content}\n\n${text}` } : m))
    : [{ role: 'system', content: text }, ...messages];
}

interface WebContext {
  query: string;
  provider: string;
  results: SearchResult[];
  block: string;
  status: string;
}

/**
 * Searches the web for the user's request and reads the top pages. Never
 * throws: if the web can't be reached, the model is told so and answers
 * from its own knowledge, saying that it couldn't search.
 */
export async function webContext(
  lastUserText: string,
  messages: ChatMessage[],
  endpoints: Endpoint[],
  env: (name: string) => string | undefined,
  fetchImpl?: typeof fetch,
  steps?: StepTracker,
): Promise<WebContext> {
  const searching = steps?.start('search', 'Searching the web');
  const query = await searchQuery(lastUserText, messages, endpoints, fetchImpl);
  try {
    const { provider, results } = await webSearch(query, { env, fetchImpl }, 5);
    if (searching) {
      steps!.done(searching, {
        title: results.length ? `Searched the web · ${plural(results.length, 'result')}` : 'Searched the web · no results',
        detail: query,
        items: results.map((r) => ({ title: r.title || siteOf(r.url), url: r.url })),
      });
    }
    if (!results.length) {
      return {
        query, provider, results,
        block: `${WEB_INSTRUCTIONS}\n\nWeb search for "${query}" returned no results. Tell the user, then answer from your own knowledge and say so.`,
        status: 'No web results found',
      };
    }
    const toRead = results.slice(0, PAGES_TO_READ);
    const reading = steps?.start('read', `Reading ${plural(toRead.length, 'page')}`, toRead.map((r) => siteOf(r.url)).join(', '));
    const pages = (await Promise.allSettled(
      toRead.map((r) => readPage(r.url, { env, fetchImpl }, 5_000)),
    )).flatMap((p) => (p.status === 'fulfilled' ? [p.value] : [])) as Page[];
    if (reading) {
      const read = { title: pages.length ? `Read ${plural(pages.length, 'page')}` : "Couldn't open the pages; used the search snippets", items: pages.map((p) => ({ title: p.title || siteOf(p.url), url: p.url })) };
      if (pages.length) steps!.done(reading, read);
      else steps!.fail(reading, read);
    }
    return {
      query, provider, results,
      block: `${WEB_INSTRUCTIONS}\n\nSearch: "${query}"\n\n${formatResults(results, pages)}`,
      status: `Read ${results.length} web results`,
    };
  } catch (err) {
    console.warn('web search failed:', err instanceof Error ? err.message : err);
    steps?.failOpen();
    return {
      query, provider: 'none', results: [],
      block: 'The user asked for an answer based on a web search, but the web search failed just now. ' +
        'Tell them you could not search the web this time, then answer from your own knowledge and say so clearly.',
      status: "Couldn't reach the web",
    };
  }
}

/** The search query: the user's words, or (for follow-ups like "search it online") a query written by the model. */
async function searchQuery(
  text: string,
  messages: ChatMessage[],
  endpoints: Endpoint[],
  fetchImpl?: typeof fetch,
): Promise<string> {
  const heuristic = searchQueryFrom(text);
  const earlier = messages.filter((m) => m.role === 'user').length > 1;
  const vague = heuristic.split(/\s+/).length < 4 || /\b(it|this|that|these|those|above|the (error|issue|problem|bug))\b/i.test(heuristic);
  if (!earlier || !vague) return heuristic;
  try {
    const recent = messages.filter((m) => m.role !== 'system').slice(-6)
      .map((m) => `${m.role}: ${textOf(m.content).slice(0, 1_500)}`).join('\n');
    let out = '';
    const ask: ChatMessage[] = [
      { role: 'system', content: 'Write ONE web search query (at most 12 words) that finds what the user needs. Reply with the query only.' },
      { role: 'user', content: `Conversation:\n${recent}\n\nSearch query:` },
    ];
    for await (const event of streamChat(endpoints[0], ask, { maxTokens: 40, fetchImpl })) {
      if (event.type === 'content') out += event.text;
    }
    out = out.replace(/^["'`\s]+|["'`\s]+$/g, '').split('\n')[0].slice(0, 200);
    return out.length >= 3 ? out : heuristic;
  } catch {
    return heuristic;
  }
}

export function parseMessages(raw: unknown): ChatMessage[] | string {
  if (!Array.isArray(raw) || raw.length === 0) return 'messages must be a non-empty array';
  if (raw.length > MAX_MESSAGES) return `Too many messages (max ${MAX_MESSAGES})`;

  let totalChars = 0;
  const messages: ChatMessage[] = [];
  for (const item of raw) {
    const role = item?.role;
    if (role !== 'user' && role !== 'assistant' && role !== 'system') return `Invalid message role: ${role}`;

    if (typeof item.content === 'string') {
      totalChars += item.content.length;
      messages.push({ role, content: item.content });
      continue;
    }
    if (!Array.isArray(item.content)) return 'Message content must be a string or an array of parts';

    const parts: ContentPart[] = [];
    for (const part of item.content) {
      if (part?.type === 'text' && typeof part.text === 'string') {
        totalChars += part.text.length;
        parts.push({ type: 'text', text: part.text });
      } else if (part?.type === 'image' && typeof part.data === 'string' && typeof part.mimeType === 'string') {
        if (!/^image\/(png|jpe?g|webp|gif)$/.test(part.mimeType)) return `Unsupported image type: ${part.mimeType}`;
        parts.push({ type: 'image', mimeType: part.mimeType, data: part.data });
      } else {
        return 'Invalid message part';
      }
    }
    messages.push({ role, content: parts });
  }

  // Attached documents stay whole in the newest message; older ones are cut back to their start when the
  // conversation would otherwise be too long, so a chat with a few long files goes on working.
  if (totalChars > MAX_TOTAL_CHARS) {
    for (let i = 0; i < messages.length - 1 && totalChars > MAX_TOTAL_CHARS; i++) {
      const m = messages[i];
      if (typeof m.content === 'string') {
        const short = shortenDocuments(m.content);
        totalChars -= m.content.length - short.length;
        m.content = short;
      } else {
        for (const part of m.content) {
          if (part.type !== 'text') continue;
          const short = shortenDocuments(part.text);
          totalChars -= part.text.length - short.length;
          part.text = short;
        }
      }
    }
  }
  if (totalChars > MAX_TOTAL_CHARS) return 'Conversation is too long — start a new chat.';
  return messages;
}

/** Characters of an earlier attached document kept once the conversation runs long. */
export const EARLIER_DOCUMENT_CHARS = 4_000;

/** Cuts each ```document block (first line: the file name) down to its start, with a note saying so. */
export function shortenDocuments(text: string): string {
  return text.replace(/```document\n([^\n]*)\n([\s\S]*?)\n```/g, (whole, name: string, body: string) => {
    if (body.length <= EARLIER_DOCUMENT_CHARS) return whole;
    return '```document\n' + name + '\n' + body.slice(0, EARLIER_DOCUMENT_CHARS) +
      '\n[Only the start of this earlier attachment is kept here: ask the user to attach it again for the rest.]\n```';
  });
}

function providerErrorResponse(err: unknown): Response {
  if (err instanceof GateError) return errorResponse(err.message, 429, err.gate.retry_after_s);
  if (err instanceof ProviderError) return errorResponse(err.message, err.status >= 400 ? err.status : 502);
  return errorResponse(err instanceof Error ? err.message : 'Unknown error', 500);
}

