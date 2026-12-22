// aro-practice: practising a real conversation by voice with an avatar, before it happens (docs/LIVE_CONVERSATIONS.md).
//
// POST JSON { action, ... }, Firebase sign-in:
//   options   {}                                         → { scenarios, difficulties, styles }
//   list      {}                                         → { sessions }
//   get       { id }                                     → { session }   (with progress since the practice before it)
//   prepare   { scenario?, messages?: [{ role, text }], conversation_id?, project_id?, notes?, documents?: [{ name, text }] }
//                → { setup, brief }     (what ARO understood from the preparation; nothing is stored)
//   start     { setup, brief?, keep_transcript?, chat_id?, project_id?, from?: { id, again: same|difficult|harder } }  → { session }
//   turn      { id, turn_id, kind?: start|answer|silence|repeat|resume|close, text?, cut?, speech_ms?, heard_ms?, seconds? }  → SSE:
//                say { text } (more words) | done { text, ended } | error
//   finish    { id, seconds? }                           → { session }   (with the feedback)
//   update    { id, title?, keep_transcript? }           → { session }
//   export    { id }                                     → { markdown }
//   delete    { id }                                     → { deleted }
//
// The apps turn speech into text and text into speech; sound and camera pictures never come here.

import { canTryNext } from '../_shared/aro.ts';
import { aroThinkers } from '../_shared/aro_thinkers.ts';
import { gate, GateError, type GateResult, logUsage } from '../_shared/cost.ts';
import { type Db, dbFromEnv } from '../_shared/db.ts';
import { refund } from '../_shared/entitlements.ts';
import type { VerifiedUser } from '../_shared/firebase-auth.ts';
import { hasFreeAccess } from '../_shared/free_access.ts';
import { CORS_HEADERS, errorResponse, jsonResponse, keepAlive, SSE_DONE, SSE_HEADERS, sseFrame } from '../_shared/http.ts';
import { streamChat } from '../_shared/llm/chat_stream.ts';
import { talkStream } from '../_shared/llm/talk_stream.ts';
import { type ChatMessage, ProviderError, type StreamEvent } from '../_shared/llm/types.ts';
import { feedbackPrompt, hardQuestions, readFeedback, tooShort, withoutWords } from '../_shared/practice/feedback.ts';
import { heardOf, type Kind, mayEnd, partnerPrompt, SpokenStream } from '../_shared/practice/partner.ts';
import { hasMaterial, materialOf, preparePrompt, PROJECT_TEXTS, type ProjectMaterial, readPreparation } from '../_shared/practice/prepare.ts';
import { earlierOf, type PracticeCard, progressOf } from '../_shared/practice/progress.ts';
import { DIFFICULTIES, type Difficulty, PARTNERS, SCENARIOS, scenarioOf, STYLES } from '../_shared/practice/scenarios.ts';
import { type Brief, briefOf, type Feedback, type Session, setupOf, speakingOf, titleOf } from '../_shared/practice/session.ts';
import { sessionText } from '../_shared/practice/export.ts';
import { serviceTermsNeeded } from '../_shared/terms.ts';

export interface PracticeDeps {
  verify: (req: Request) => Promise<VerifiedUser | null>;
  env?: (name: string) => string | undefined;
  fetchImpl?: typeof fetch;
  db?: Db | null;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  requireTerms?: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isId = (v: unknown): v is string => typeof v === 'string' && UUID.test(v);
const KINDS: Kind[] = ['start', 'answer', 'silence', 'repeat', 'resume', 'close'];
const SPOKEN_TOKENS = 260;
const TIMEOUT_MS = 45_000;
const THINK_TIMEOUT_MS = 100_000;
/** A short wait for the per-minute limit is a pause in the conversation, not an error. */
const MAX_WAIT_S = 12;
/** One of the day's looks at ARO's stronger model pays for this many answers in a row. */
const TURNS_PER_COUNT = 12;
/** People answer quickly when they talk. One of so many answers counts against the messages a minute and an hour. */
const TURNS_PER_REQUEST = 3;

class Refused extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

async function call<T extends Record<string, unknown>>(db: Db, fn: string, args: Record<string, unknown>): Promise<T> {
  const out = await db.rpc<T & { error?: string }>(fn, args);
  if (out?.error) throw new Refused(out.error, /not found/i.test(out.error) ? 404 : 400);
  return out;
}

async function load(db: Db, user: string, id: unknown): Promise<Session> {
  if (!isId(id)) throw new Refused('Which conversation? Its id is missing.');
  const s = await db.rpc<Session | null>('aro_practice_get', { p_user: user, p_id: id });
  if (!s) throw new Refused('This conversation was not found.', 404);
  return { ...s, brief: briefOf(s.brief) };
}

/** What got better since the last practice of the same conversation. Not worth an error when it can't be read. */
async function withProgress(db: Db, user: string, s: Session): Promise<Session> {
  if (!s.feedback || s.feedback.short) return s;
  try {
    const cards = earlierOf(s, await db.rpc<PracticeCard[]>('aro_practice_list', { p_user: user }) ?? []);
    if (!cards.length) return s;
    const earlier = await Promise.all(cards.map((c) => db.rpc<Session | null>('aro_practice_get', { p_user: user, p_id: c.id })));
    return { ...s, progress: progressOf(s, earlier.filter((e) => e !== null)) };
  } catch (err) {
    console.warn('practice progress failed:', err instanceof Error ? err.message : err);
    return s;
  }
}

/** The project's own words and the texts in it. Pictures, sound and files without text stay out. */
async function projectMaterial(db: Db, user: string, id: string): Promise<ProjectMaterial> {
  const [projects, assets] = await Promise.all([
    db.rpc<{ id: string; name: string; description: string | null }[]>('aro_project_list', { p_user: user }),
    db.rpc<{ id: string; preview: string | null }[]>('aro_asset_list', { p_user: user, p_filter: { project_id: id, limit: 60 } }),
  ]);
  const project = projects?.find((p) => p.id === id.toLowerCase());
  if (!project) throw new Refused('This project was not found.', 404);
  const texts = await Promise.all((assets ?? []).filter((a) => a.preview?.trim()).slice(0, PROJECT_TEXTS)
    .map((a) => db.rpc<{ title: string; text: string | null } | null>('aro_asset_get', { p_user: user, p_id: a.id })));
  return { name: project.name, description: project.description ?? '', documents: texts.flatMap((t) => (t?.text?.trim() ? [{ name: t.title, text: t.text }] : [])) };
}

const ms = (v: unknown, max = 600_000): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(Math.min(v, max)) : undefined);

export async function handleRequest(req: Request, deps: PracticeDeps): Promise<Response> {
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
  if (!db) return errorResponse("Practice conversations aren't set up on this server yet.", 503);
  const uid = user.uid;
  const all: Deps = { ...deps, env, db, user };

  try {
    switch (body?.action) {
      case 'options':
        return jsonResponse({
          scenarios: SCENARIOS.map(({ id, name, about, asks, minutes, partner, user }) => ({ id, name, about, asks, minutes, partner, user })),
          difficulties: Object.entries(DIFFICULTIES).map(([id, d]) => ({ id, name: d.name })), styles: Object.entries(STYLES).map(([id, s]) => ({ id, name: s.name })),
        });
      case 'list':
        return jsonResponse({ sessions: await db.rpc('aro_practice_list', { p_user: uid }) });
      case 'get':
        return jsonResponse({ session: await withProgress(db, uid, await load(db, uid, body.id)) });
      case 'update': {
        const s = await load(db, uid, body.id);
        await call(db, 'aro_practice_update', {
          p_user: uid, p_id: s.id, p: { ...(typeof body.title === 'string' ? { title: body.title } : {}), ...(typeof body.keep_transcript === 'boolean' ? { keep_transcript: body.keep_transcript } : {}) },
        });
        return jsonResponse({ session: await withProgress(db, uid, await load(db, uid, s.id)) });
      }
      case 'export': {
        const s = await load(db, uid, body.id);
        return jsonResponse({ title: s.title, markdown: sessionText(s, scenarioOf(s.setup.scenario)!, PARTNERS[s.setup.partner]?.name ?? 'Partner') });
      }
      case 'delete':
        if (!isId(body.id)) throw new Refused('Which conversation?');
        return jsonResponse({ deleted: await db.rpc<boolean>('aro_practice_delete', { p_user: uid, p_id: body.id }) });
      case 'prepare':
        return await prepare(body, all);
      case 'start':
        return await start(body, all);
      case 'turn':
        return await turn(body, all);
      case 'finish':
        return await finish(body, all);
      default:
        return errorResponse('Unknown action.', 400);
    }
  } catch (err) {
    if (err instanceof GateError) return errorResponse(err.message, 429);
    if (err instanceof Refused || err instanceof ProviderError) return errorResponse(err.message, err.status);
    console.error('aro-practice failed:', err instanceof Error ? err.message : err);
    return errorResponse('Something went wrong. Try again.', 500);
  }
}

interface Deps extends PracticeDeps {
  env: (name: string) => string | undefined;
  db: Db;
  user: VerifiedUser;
}

/** The user's limits. A wait of a few seconds is taken here, so a lively conversation doesn't break off. */
async function limitsOf(deps: Deps, inTheTalk = false): Promise<GateResult> {
  const free = await hasFreeAccess(deps.db, deps.user, deps.env);
  if (inTheTalk) return { allowed: true, admin: free };
  try {
    return await gate(deps.db, deps.user.uid, true, free);
  } catch (err) {
    const wait = err instanceof GateError ? err.gate.retry_after_s : undefined;
    if (!wait || wait > MAX_WAIT_S) throw err;
    await (deps.sleep ?? ((t: number) => new Promise((r) => setTimeout(r, t))))(wait * 1000 + 250);
    return await gate(deps.db, deps.user.uid, true, free);
  }
}

/** ARO's answer in pieces, from the first of its models that works. Nothing is charged when none does. */
async function* think(deps: Deps, admin: boolean, prompt: { system: string; user: string }, opt: { counted: boolean; tokens: number; timeout: number; about: string; spoken?: boolean }): AsyncGenerator<string> {
  const { db, env } = deps;
  const uid = deps.user.uid;
  const paid: { model: string; via?: string }[] = [];
  const endpoints = await aroThinkers(db, uid, admin, env, deps.fetchImpl, true, opt.counted, opt.about, paid);
  const traceId = crypto.randomUUID();
  let any = false;
  const messages: ChatMessage[] = [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }];
  try {
    if (opt.spoken) {
      for await (const text of talkStream(endpoints, messages, {
        fetchImpl: deps.fetchImpl, maxTokens: opt.tokens, totalMs: opt.timeout,
        log: (c) => logUsage(db, {
          traceId, userId: uid, surface: 'chat', provider: c.endpoint.provider, aroModel: 'aro-1.5', model: c.endpoint.model, servedBy: c.endpoint.servedBy, usage: c.usage, latencyMs: c.ms, status: c.status,
        }, env, deps.fetchImpl),
      })) {
        any = true;
        yield text;
      }
      return;
    }
    for (const [i, e] of endpoints.entries()) {
      const started = Date.now();
      let usage: Extract<StreamEvent, { type: 'usage' }> | undefined;
      let status: 'ok' | 'error' = 'ok';
      try {
        for await (const ev of streamChat(e, messages, {
          fetchImpl: deps.fetchImpl, maxTokens: opt.tokens, signal: AbortSignal.timeout(opt.timeout),
        })) {
          if (ev.type === 'usage') usage = ev;
          if (ev.type === 'content' && ev.text) { any = true; yield ev.text; }
        }
        if (!any) throw new ProviderError(`${e.model} returned nothing.`, 502, true);
        return;
      } catch (err) {
        status = 'error';
        if (any || i === endpoints.length - 1 || !canTryNext(err)) throw err;
      } finally {
        await logUsage(db, {
          traceId, userId: uid, surface: 'chat', provider: e.provider, aroModel: 'aro-1.5', model: e.model, servedBy: e.servedBy, usage, latencyMs: Date.now() - started, status,
        }, env, deps.fetchImpl);
      }
    }
  } catch (err) {
    if (!any) for (const p of paid) await refund(db, uid, p.model, p.via).catch(() => {});
    throw err;
  }
}

async function written(parts: AsyncGenerator<string>): Promise<string> {
  let out = '';
  for await (const p of parts) out += p;
  return out;
}

async function terms(deps: Deps): Promise<Response | null> {
  if (!deps.requireTerms) return null;
  const needed = await serviceTermsNeeded(deps.db, deps.user.uid);
  return needed ? jsonResponse(needed, 403) : null;
}

/** What ARO understands from a chat, notes and documents. The user checks it before the conversation starts. */
async function prepare(body: any, deps: Deps): Promise<Response> {
  let summary = '';
  if (typeof body.conversation_id === 'string' && /^[A-Za-z0-9_-]{6,128}$/.test(body.conversation_id)) {
    // A long chat: its beginning is only in ARO's own summary of it.
    const memory = await deps.db.rpc<{ summary?: string } | null>('aro_conversation_memory_get', { p_user: deps.user.uid, p_conversation: body.conversation_id }).catch(() => null);
    summary = memory?.summary ?? '';
  }
  const project = isId(body.project_id) ? await projectMaterial(deps.db, deps.user.uid, body.project_id) : null;
  const material = materialOf(body, summary, project);
  if (!hasMaterial(material)) {
    throw new Refused(project ? `There is no text in “${project.name}” yet. Add notes or a document, or start without them.` : 'There is nothing to prepare from yet. Add notes or a document, or start without them.');
  }
  const refused = await terms(deps);
  if (refused) return refused;
  const limits = await limitsOf(deps);
  const raw = await written(think(deps, limits.admin === true, preparePrompt(material, body.scenario), { counted: false, tokens: 2_200, timeout: THINK_TIMEOUT_MS, about: 'Prepare a practice conversation.' }));
  return jsonResponse(readPreparation(raw, material, body.scenario));
}

async function start(body: any, deps: Deps): Promise<Response> {
  const refused = await terms(deps);
  if (refused) return refused;
  const uid = deps.user.uid;
  const before = body.from && isId(body.from.id) ? await load(deps.db, uid, body.from.id) : null;
  const setup = setupOf(before ? { ...before.setup, ...(body.setup ?? {}) } : body.setup);
  if (typeof setup === 'string') throw new Refused(setup);
  let brief: Brief = briefOf(body.brief ?? before?.brief);
  if (before) {
    const again = body.from.again;
    const order: Difficulty[] = ['beginner', 'intermediate', 'advanced'];
    if (again === 'harder' && !body.setup?.difficulty) setup.difficulty = order[Math.min(2, order.indexOf(before.setup.difficulty) + 1)];
    const hard = again === 'difficult' ? hardQuestions(before.feedback) : [];
    if (again === 'difficult' && !hard.length) throw new Refused('There are no difficult questions to repeat from that conversation.');
    brief = briefOf({ ...brief, focus: hard, last_time: before.feedback?.improve ?? [] });
  }
  const scenario = scenarioOf(setup.scenario)!;
  const out = await call<{ session: Session }>(deps.db, 'aro_practice_start', {
    p_user: uid,
    p: {
      title: before && before.setup.scenario === setup.scenario ? before.title : titleOf(setup, scenario), setup, brief, keep_transcript: body.keep_transcript !== false,
      ...(before ? { parent_id: before.id } : {}), ...(typeof body.chat_id === 'string' ? { chat_id: body.chat_id } : before?.chat_id ? { chat_id: before.chat_id } : {}),
      ...(isId(body.project_id) ? { project_id: body.project_id } : before?.project_id ? { project_id: before.project_id } : {}),
    },
  });
  return jsonResponse({ session: out.session });
}

async function turn(body: any, deps: Deps): Promise<Response> {
  const { db } = deps;
  const uid = deps.user.uid;
  const kind: Kind = KINDS.includes(body.kind) ? body.kind : 'answer';
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (text.length > 6_000) throw new Refused('That was very long. Say it in parts.');
  if (kind === 'answer' && !text) throw new Refused('Say something first.');
  const s = await load(db, uid, body.id);
  if (s.status !== 'active') throw new Refused('This conversation has ended. Start a new one to practise again.');
  // The same turn again (the connection broke after it was saved): the same words, without a new answer.
  const saved = isId(body.turn_id) ? s.turns.find((t) => t.role === 'partner' && t.turn_id === body.turn_id.toLowerCase()) : undefined;
  if (saved) {
    return stream((send) => {
      send({ type: 'say', text: saved.text });
      send({ type: 'done', text: saved.text, ended: kind === 'close' });
      return Promise.resolve();
    });
  }
  if (kind === 'start' && s.turns.length) throw new Refused('This conversation has already started.');
  const refused = await terms(deps);
  if (refused) return refused;
  const arrived = Date.now();
  const answered = s.turns.filter((t) => t.role === 'partner').length;
  const limits = await limitsOf(deps, answered % TURNS_PER_REQUEST !== 0);
  const scenario = scenarioOf(s.setup.scenario)!;
  const name = PARTNERS[s.setup.partner].name;
  const seconds = ms(body.seconds, 86_400) ?? s.seconds;

  // They interrupted: only what they heard was said.
  const last = s.turns[s.turns.length - 1];
  const cut = heardOf(last, body.cut);
  if (cut) s.turns[s.turns.length - 1] = { ...last, text: cut, data: { ...last.data, cut: true } };

  const prompt = partnerPrompt(s, scenario, kind, text, seconds / 60);
  const counted = answered % TURNS_PER_COUNT !== 0;
  return stream(async (send) => {
    const words = new SpokenStream([name, 'You', 'Partner', 'Interviewer']);
    let first = 0;
    const say = (t: string) => {
      if (!t) return;
      if (!first && t.trim()) first = Date.now() - arrived;
      send({ type: 'say', text: t });
    };
    let broken = false;
    try {
      for await (const piece of think(deps, limits.admin === true, prompt, { counted, tokens: SPOKEN_TOKENS, timeout: TIMEOUT_MS, about: text || 'Go on.', spoken: true })) say(words.add(piece));
      say(words.finish());
    } catch (err) {
      say(words.finish());
      // Half a sentence that was already spoken stays part of the conversation.
      if (!words.text.trim()) throw err;
      broken = true;
    }
    const spoken = words.text.replace(/\s+/g, ' ').trim();
    if (!spoken) throw new ProviderError(`${name} didn't find words. Say it once more.`, 502, true);
    const ended = kind === 'close' || (words.ended && mayEnd(kind, text, seconds / 60, s.setup.minutes));
    const total = Date.now() - arrived;
    await call(db, 'aro_practice_turn', {
      p_user: uid, p_id: s.id,
      p: {
        turn_id: isId(body.turn_id) ? body.turn_id : crypto.randomUUID(), ...(cut ? { cut } : {}), seconds,
        ...(kind === 'start' ? {} : { user: { text: kind === 'repeat' ? '' : text, data: { kind, ...(ms(body.speech_ms) ? { speech_ms: ms(body.speech_ms) } : {}), ...(ms(body.heard_ms, 60_000) ? { heard_ms: ms(body.heard_ms, 60_000) } : {}) } } }),
        partner: { text: spoken, data: { first_ms: first, total_ms: total } },
      },
    });
    send({ type: 'done', text: spoken, ended, first_ms: first, ...(broken ? { cut: true } : {}) });
  });
}

async function finish(body: any, deps: Deps): Promise<Response> {
  const { db } = deps;
  const uid = deps.user.uid;
  const s = await load(db, uid, body.id);
  if (s.status === 'finished' && s.feedback && !s.feedback.short && body.again !== true) return jsonResponse({ session: await withProgress(db, uid, s) });
  if (s.status === 'finished' && !s.turns.length) throw new Refused('The words of this conversation were not kept, so new feedback is not possible.');
  const scenario = scenarioOf(s.setup.scenario)!;
  const seconds = ms(body.seconds, 86_400) ?? s.seconds;
  let feedback: Feedback;
  if (tooShort(s)) {
    feedback = { summary: '', answers: [], scores: [], improve: [], study: [], next: '', speaking: speakingOf(s.turns), short: true };
  } else {
    const refused = await terms(deps);
    if (refused) return refused;
    const limits = await limitsOf(deps);
    const raw = await written(think(deps, limits.admin === true, feedbackPrompt(s, scenario), { counted: false, tokens: 3_600, timeout: THINK_TIMEOUT_MS, about: 'Give feedback on a practice conversation.' }));
    feedback = readFeedback(raw, s, scenario);
    if (!feedback.summary && !feedback.answers.some((a) => a.why)) throw new ProviderError("ARO couldn't write the feedback just now. Your conversation is kept; try again.", 502, true);
  }
  await call(db, 'aro_practice_finish', { p_user: uid, p_id: s.id, p_feedback: s.keep_transcript ? feedback : withoutWords(feedback), p_seconds: seconds });
  return jsonResponse({ session: await withProgress(db, uid, await load(db, uid, s.id)) });
}

function stream(run: (send: (payload: Record<string, unknown>) => void) => Promise<void>): Response {
  return new Response(new ReadableStream<Uint8Array>({
    async start(controller) {
      const stop = keepAlive(controller);
      let open = true;
      // The app may be gone (closed, interrupted); what was said is still saved.
      const send = (payload: Record<string, unknown>) => {
        if (!open) return;
        try { controller.enqueue(sseFrame(payload)); } catch { open = false; }
      };
      try {
        await run(send);
      } catch (err) {
        const mine = err instanceof ProviderError || err instanceof Refused;
        if (!mine) console.error('aro-practice turn failed:', err instanceof Error ? err.message : err);
        send({ type: 'error', message: mine ? (err as Error).message : 'Something went wrong. What you said is not lost; try again.' });
      } finally {
        stop();
        if (open) try { controller.enqueue(SSE_DONE); controller.close(); } catch { /* the app is gone */ }
      }
    },
  }), { headers: SSE_HEADERS });
}
