// Living projects: jobs build on each other's results, results remember what they were made from,
// and editing an item can re-make everything made from it. Plus the Release Kit.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest as assets } from '../aro-assets/handler.ts';
import { handleRequest as jobs } from '../aro-jobs/handler.ts';
import { type JobEngine, researchReport, testEcho, textDocument } from '../aro-jobs/engines.ts';
import { proposePlan } from '../_shared/orchestrator.ts';
import { releaseKit, validateReleaseKit } from '../_shared/kits.ts';
import type { Endpoint } from '../_shared/llm/types.ts';
import { testDb, type TestDb } from './pg.ts';

const pg = { sanitizeResources: false, sanitizeOps: false };
const ARO: Endpoint = { provider: 'aro', kind: 'openai', baseUrl: 'https://aro.example/v1', apiKey: 'k', model: 'aro-1.5', servedBy: 'aro' };
const ENGINES: Record<string, JobEngine> = { 'test.echo': testEcho, 'research.report': researchReport, 'text.document': textDocument };

/** A fake ARO that answers by document kind and records every prompt. */
function fakeAro() {
  const prompts: { system: string; user: string }[] = [];
  const state = { lyrics: 'Rise up over Kano' };
  const fetchImpl = (async (_u: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const system = body.messages[0].content as string;
    const user = body.messages[1].content as string;
    prompts.push({ system, user });
    const text = system.includes('song lyrics') ? `# Sunrise\n\n[Chorus]\n${state.lyrics}`
      : system.includes('release copy') ? '# Sunrise: release copy\n\n## Captions\n- TikTok: Rise up!'
      : system.includes('lyric video') ? '# Video plan\n\n## Clips\n- Clip 1'
      : '# Document\n\nText.';
    return Response.json({ choices: [{ message: { role: 'assistant', content: text } }] });
  }) as typeof fetch;
  return { fetchImpl, prompts, setLyrics: (l: string) => (state.lyrics = l) };
}

async function setup() {
  const db = await testDb();
  const aro = fakeAro();
  const pending: Promise<unknown>[] = [];
  const req = (fn: 'jobs' | 'assets', body: Record<string, unknown>) => {
    const r = new Request('http://x', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const verify = () => Promise.resolve({ uid: 'u1' });
    const res = fn === 'jobs'
      ? jobs(r, { verify, db, env: () => undefined, engines: ENGINES, endpointsFor: () => [ARO], fetchImpl: aro.fetchImpl, background: (p) => pending.push(p) })
      : assets(r, { verify, db, env: () => undefined, storage: null });
    return res.then(async (x) => ({ status: x.status, ...(await x.json()) }));
  };
  const settle = async () => {
    while (pending.length) await pending.shift();
  };
  return { db, aro, req, settle };
}

Deno.test({ name: 'release kit: lyrics first, then the copy and the video plan written from those lyrics, all in a new project', ...pg, fn: async () => {
  const { aro, req, settle } = await setup();
  aro.setLyrics('Rise up over Kano');
  const out = await req('jobs', { action: 'kit_submit', kit: 'release', input: { idea: 'An afrobeat song about sunrise in Kano', style: 'afrobeat', languages: ['English', 'Hausa'] } });
  assertEquals(out.status, 200);
  assertEquals(out.plan.jobs.length, 3);
  assertEquals(out.plan.notes.length, 3);
  assertEquals(out.project.name, 'Release: An afrobeat song about sunrise in Kano');
  await settle();
  const plan = (await req('jobs', { action: 'plan_get', plan_id: out.plan.id })).plan;
  assertEquals(plan.jobs.map((j: any) => j.state), ['completed', 'completed', 'completed']);
  const copyPrompt = aro.prompts.find((p) => p.system.includes('release copy'))!;
  assertStringIncludes(copyPrompt.user, 'Rise up over Kano');
  assertStringIncludes(copyPrompt.user, 'Also give the captions in: Hausa');
  // Everything is in the project, and the copy remembers it was made from the lyrics.
  const inProject = (await req('assets', { action: 'asset_list', project_id: out.project.id })).assets;
  assertEquals(inProject.length, 3);
  const lyricsId = plan.jobs[0].asset_id;
  const copy = (await req('assets', { action: 'asset_get', id: plan.jobs[1].asset_id })).asset;
  assertEquals(copy.links.map((l: any) => [l.to_asset, l.to_version]), [[lyricsId, 1]]);
  const lyrics = (await req('assets', { action: 'asset_get', id: lyricsId })).asset;
  assertEquals(lyrics.used_by.length, 2);
  assert(lyrics.used_by.every((u: any) => !u.stale));
} });

Deno.test({ name: 'living projects: edit the lyrics, then update what was made from them (new versions, same items)', ...pg, fn: async () => {
  const { aro, req, settle } = await setup();
  const out = await req('jobs', { action: 'kit_submit', kit: 'release', input: { idea: 'A song about rain in Lagos' } });
  await settle();
  const plan = (await req('jobs', { action: 'plan_get', plan_id: out.plan.id })).plan;
  const [lyricsId, copyId, videoId] = plan.jobs.map((j: any) => j.asset_id);
  // The user edits the lyrics: a new version.
  await req('assets', { action: 'asset_save', asset_id: lyricsId, version: { text: '# Rain\n\n[Chorus]\nRain falls on Lagos tonight' } });
  const edited = (await req('assets', { action: 'asset_get', id: lyricsId })).asset;
  assertEquals(edited.current_version, 2);
  assert(edited.used_by.every((u: any) => u.stale), 'both were made from version 1');
  aro.prompts.length = 0;
  const refresh = await req('jobs', { action: 'refresh_derived', asset_id: lyricsId });
  assertEquals(refresh.status, 200);
  assertEquals(refresh.plan.state, 'approved');
  assertEquals(refresh.plan.jobs.length, 2);
  await settle();
  const copy = (await req('assets', { action: 'asset_get', id: copyId })).asset;
  assertEquals(copy.current_version, 2);
  assertEquals(copy.links.map((l: any) => [l.to_asset, l.to_version]), [[lyricsId, 2]]);
  assertEquals((await req('assets', { action: 'asset_get', id: videoId })).asset.current_version, 2);
  assert(aro.prompts.every((p) => p.user.includes('Rain falls on Lagos tonight')), 'the new lyrics were used');
  const after = (await req('assets', { action: 'asset_get', id: lyricsId })).asset;
  assert(after.used_by.every((u: any) => !u.stale));
  // Nothing made from the release copy: there is nothing to update.
  const nothing = await req('jobs', { action: 'refresh_derived', asset_id: copyId });
  assertEquals(nothing.status, 400);
  assertStringIncludes(nothing.error, 'Nothing ARO made');
} });

Deno.test({ name: 'living projects: updates flow down a chain in order (A → B → C)', ...pg, fn: async () => {
  const { db, req, settle } = await setup();
  const chain = await db.rpc<any>('aro_job_plan_create', {
    p_user: 'u1', p_approve: true,
    p_plan: { title: 'Chain', jobs: [
      { engine: 'text.document', input: { brief: 'song lyrics about dawn', kind: 'lyrics' } },
      { engine: 'text.document', input: { brief: 'release copy', kind: 'release_copy' }, depends_on: [0] },
      { engine: 'text.document', input: { brief: 'an article from the copy', kind: 'article' }, depends_on: [1] },
    ] },
  });
  await req('jobs', { action: 'plan_get', plan_id: chain.plan.id });
  await settle();
  const done = (await req('jobs', { action: 'plan_get', plan_id: chain.plan.id })).plan;
  assertEquals(done.jobs.map((j: any) => j.state), ['completed', 'completed', 'completed']);
  await req('assets', { action: 'asset_save', asset_id: done.jobs[0].asset_id, version: { text: 'new dawn lyrics' } });
  const refresh = await req('jobs', { action: 'refresh_derived', asset_id: done.jobs[0].asset_id });
  assertEquals(refresh.plan.jobs.length, 2);
  assertEquals(refresh.plan.jobs[0].depends_on, []);
  assertEquals(refresh.plan.jobs[1].depends_on, [refresh.plan.jobs[0].id]);
  assertEquals(refresh.plan.jobs.map((j: any) => j.state), ['queued', 'waiting_for_dependency']);
  await settle();
  const c = (await req('assets', { action: 'asset_get', id: done.jobs[2].asset_id })).asset;
  assertEquals(c.current_version, 2);
  assertEquals(c.links[0].to_version, 2, 'C was re-made from the new version of B');
} });

Deno.test('release kit: validated; "make a song" in chat proposes it', () => {
  assertEquals(validateReleaseKit({ idea: 'hi' }), 'Describe the song in a few words.');
  assertEquals(validateReleaseKit({ idea: 'a good song idea', languages: ['a', 'b', 'c', 'd', 'e', 'f'] }), 'Pick up to 5 languages.');
  assertEquals(validateReleaseKit({ idea: 'a good song idea', style: 'afrobeat', languages: ['English'] }), null);
  const kit = releaseKit({ idea: 'a song about my mother', languages: ['Yoruba'] });
  assertStringIncludes(kit.jobs[0].input.brief as string, 'Language of the lyrics: Yoruba');
  const chat = proposePlan('Make an afrobeat song about sunrise in Kano');
  assertEquals(chat?.jobs.length, 3);
  assertEquals(chat?.jobs[1].depends_on, [0]);
  assertStringIncludes(chat!.notes[0], 'Music Studio');
});
