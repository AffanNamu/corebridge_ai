// The Skills Registry and the one tool executor (docs/ARO_SKILLS_PLATFORM.md section 3, stage 2): every tool ARO Code
// and Workspace define has an entry for its surface, every job engine and method skill is listed, catalogue lines stay
// short, and runTool keeps tool behaviour while adding surface checks, a size cap and metering.

import { handoverTool } from '../_shared/handover.ts';
import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { allSkills, availableOn, catalogueLines, manifestForTool, skillEntry } from '../_shared/registry/index.ts';
import { runTool, type ToolMeterEvent } from '../_shared/registry/executor.ts';
import { PARALLEL_TOOL } from '../aro-agent/helpers.ts';
import { DOCS_TOOL, OTHER_REPO_TOOL, READ_SKILL_TOOL, SANDBOX_TOOLS, TOOL_DEFINITIONS, ToolRunner } from '../aro-agent/tools.ts';
import { ASK_TOOL, PLAN_TOOL } from '../aro-agent/plan.ts';
import { createState } from '../aro-agent/state.ts';
import { CALC_TOOLS } from '../_shared/calc.ts';
import { FIREBASE_TOOLS, SUPABASE_TOOLS } from '../_shared/integrations/service/tools.ts';
import { CONNECT_TOOL } from '../_shared/integrations/connect_check.ts';
import { FIND_TOOLS } from '../_shared/mcp.ts';
import { CLOUD_ANIMATION_TOOL, CLOUD_BLENDER_RESULT_TOOL, CLOUD_BLENDER_TOOL } from '../aro-studio/cloud_blender.ts';
import { CHECK_CALL_TOOL } from '../aro-studio/handler.ts';
import { PART_TOOL } from '../_shared/parts/help.ts';
import { LIVE_ENGINES } from '../aro-jobs/engines.ts';
import { SKILLS } from '../_shared/skills/index.ts';
import { GitHubSource } from '../_shared/integrations/source/github.ts';
import { fakeRepo, githubFetch } from './agent_harness.ts';

const CODE_TOOLS = [...TOOL_DEFINITIONS, ...SANDBOX_TOOLS, DOCS_TOOL, READ_SKILL_TOOL, PLAN_TOOL, ASK_TOOL, ...CALC_TOOLS, ...SUPABASE_TOOLS, ...FIREBASE_TOOLS, CONNECT_TOOL, FIND_TOOLS, PARALLEL_TOOL, OTHER_REPO_TOOL, PART_TOOL];
const STUDIO_TOOLS = [CLOUD_BLENDER_TOOL, CLOUD_ANIMATION_TOOL, CLOUD_BLENDER_RESULT_TOOL, CHECK_CALL_TOOL, CONNECT_TOOL, FIND_TOOLS, PART_TOOL];

Deno.test('every tool ARO Code and Workspace define has a live entry for its surface', () => {
  for (const t of CODE_TOOLS) {
    const e = skillEntry(t.name);
    assert(e, `no registry entry for ARO Code tool ${t.name}`);
    assert(availableOn(e, 'code'), `${t.name} is not available in ARO Code`);
  }
  for (const t of STUDIO_TOOLS) {
    const e = skillEntry(t.name);
    assert(e, `no registry entry for Workspace tool ${t.name}`);
    assert(availableOn(e, 'studio'), `${t.name} is not available in Workspace`);
  }
  // Nothing in the table that no agent defines (a stale entry would advertise a tool that doesn't exist).
  const defined = new Set([...CODE_TOOLS, ...STUDIO_TOOLS, handoverTool('code')].map((t) => t.name));
  for (const e of allSkills().filter((x) => x.kind === 'capability' && !x.surfaces.includes('jobs') && !x.surfaces.includes('visual'))) {
    assert(defined.has(e.name), `registry entry ${e.name} has no tool behind it`);
  }
});

Deno.test('the 15 visual skills are in the registry with what they need, and only ARO Vision may use them', () => {
  const visual = allSkills().filter((e) => e.surfaces.includes('visual'));
  assertEquals(visual.length, 15);
  for (const e of visual) {
    assertEquals([e.surfaces, e.status], [['visual'], 'preview'], e.name);
    assert(e.inputs?.length && e.needs && e.access?.length && e.safety && e.verify, e.name);
    for (const d of e.dependsOn ?? []) assert(skillEntry(d), `${e.name} needs ${d}`);
  }
});

Deno.test('job engines and method skills are listed; engines waiting for a live run are preview', () => {
  for (const id of Object.keys(LIVE_ENGINES)) {
    const e = skillEntry(id);
    assert(e, `no registry entry for job engine ${id}`);
    assert(e.surfaces.includes('jobs'));
  }
  for (const id of ['3d.from_image', 'image.generate', 'video.blender', 'video.clips']) assertEquals(skillEntry(id)?.status, 'preview', id);
  for (const s of SKILLS) {
    const e = skillEntry(s.name);
    assertEquals(e?.kind, 'method');
    assertEquals(e?.tools, ['read_skill']);
  }
  // Classes match what the code does: merging can't be undone, cloud builds cost money, reads are reads.
  assertEquals(skillEntry('merge_pull_request')?.permission, 'destructive');
  assertEquals(skillEntry('cloud_blender')?.permission, 'financial');
  assertEquals(skillEntry('read_file')?.permission, 'read');
  assertEquals(skillEntry('supabase_query')?.permission, 'read');
  assertEquals(skillEntry('supabase_apply_sql')?.permission, 'destructive');
});

Deno.test('catalogue lines: only live entries for the surface, one short line each', () => {
  const code = catalogueLines('code');
  assert(code.includes('- read_file: Read a file from the repository.'));
  assert(!code.some((l) => l.startsWith('- cloud_blender:')), 'Workspace tools are not offered in ARO Code');
  const jobs = catalogueLines('jobs');
  assert(jobs.some((l) => l.startsWith('- research.report:')));
  assert(!jobs.some((l) => l.startsWith('- image.generate:')), 'a preview engine is not offered as available');
  for (const l of [...code, ...jobs, ...catalogueLines('studio')]) assert(l.length <= 160, `catalogue line too long: ${l}`);
  assertEquals(catalogueLines('code', { kind: 'method' }).length, SKILLS.length);
  assertEquals(catalogueLines('code', { max: 3 }).length, 3);
});

Deno.test('connected tools get their own entry from ARO Connect, even with a built-in name', () => {
  assertEquals(manifestForTool('mcp_x_delete_repo').permission, 'destructive');
  assertEquals(manifestForTool('mcp_x_list_issues').source, 'private');
  const clash = manifestForTool('read_file', 'write');
  assertEquals(clash.source, 'private');
  assertEquals(clash.permission, 'write');
  assert(clash.surfaces.includes('studio'));
  assertEquals(manifestForTool('read_file').source, 'builtin');
});

Deno.test('runTool: same result, plus metering, errors as results, the size cap and surface checks', async () => {
  const events: ToolMeterEvent[] = [];
  let t = 1000;
  const now = () => (t += 5);
  const call = { id: 'c1', name: 'read_file', args: { path: 'a' } };
  const ok = await runTool({ surface: 'code', meter: (e) => events.push(e), now }, call, () => Promise.resolve({ id: 'c1', name: 'read_file', content: 'hello' }));
  assertEquals(ok, { id: 'c1', name: 'read_file', content: 'hello' });
  assertEquals(events, [{ surface: 'code', tool: 'read_file', permission: 'read', environment: 'service', ok: true, ms: 5, chars: 5, capped: false }]);

  const failed = await runTool({ surface: 'code' }, call, () => Promise.reject(new Error('boom')));
  assertEquals(failed, { id: 'c1', name: 'read_file', content: 'boom', isError: true });

  const big = await runTool({ surface: 'code', maxChars: 200, meter: (e) => events.push(e) }, call, () => Promise.resolve({ id: 'c1', name: 'read_file', content: 'x'.repeat(1000) }));
  assert(big.content.length <= 200);
  assertStringIncludes(big.content, 'more characters not shown');
  assert(events.at(-1)!.capped);

  let ran = false;
  const wrong = await runTool({ surface: 'code' }, { id: 'c2', name: 'cloud_blender', args: {} }, () => { ran = true; return Promise.resolve({ id: 'c2', name: 'cloud_blender', content: '' }); });
  assert(!ran, 'a Workspace tool is never run from ARO Code');
  assertEquals(wrong.isError, true);

  // A meter that throws never breaks the call.
  const safe = await runTool({ surface: 'code', meter: () => { throw new Error('meter down'); } }, call, () => Promise.resolve({ id: 'c1', name: 'read_file', content: 'ok' }));
  assertEquals(safe.content, 'ok');

  // A connected tool that shares a built-in name runs in Workspace.
  let connectedRan = false;
  await runTool({ surface: 'studio', connected: { cls: 'read' } }, call, () => { connectedRan = true; return Promise.resolve({ id: 'c1', name: 'read_file', content: '' }); });
  assert(connectedRan);
});

Deno.test('ARO Code tool calls go through the executor and are metered', async () => {
  const repo = fakeRepo({ 'README.md': '# Hi\n' });
  const state = createState('acme', 'app', 'main', 'direct', 'task');
  const source = GitHubSource.fromToken('t', 'acme', 'app', githubFetch(repo, () => ({})));
  const runner = new ToolRunner(source, state, () => {});
  const events: ToolMeterEvent[] = [];
  runner.meter = (e) => events.push(e);
  const r = await runner.run({ id: 'r1', name: 'read_file', args: { path: 'README.md' } });
  assertStringIncludes(r.content, '# Hi');
  const bad = await runner.run({ id: 'r2', name: 'read_file', args: {} });
  assertEquals(bad.invalid, true);
  assertEquals(events.map((e) => [e.tool, e.ok]), [['read_file', true]], 'an invalid call is not run, so not metered');
});
