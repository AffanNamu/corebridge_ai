// electronics.chip (docs/CHIP_LAYOUT.md): the drawn silicon of a digital design that ARO has finished and tested.
//
//   read    the report of electronics.design, from the user's own Library or from the job before this one. Only a design that passed
//           all of its tests is drawn, so nothing here asks a model.
//   check   the machine turns the code into cells, places and connects them, and measures the result (chip_runner.py).
//   done    a report, the pictures, and a package with the layout. A layout with a fault is "not finished" and has no layout file.

import { CHIP_KEEP, CHIP_RESULT, CHIP_SECONDS, type ChipDesign, chipFiles, chipMet, chipOf, chipReport, type ChipResult, judgeChip } from '../_shared/electronics/chip_design.ts';
import { kept } from '../_shared/electronics/board_design.ts';
import { filmOfChip } from '../_shared/explain/from_chip.ts';
import { problems as filmProblems } from '../_shared/explain/scene.ts';
import { isJobId, runSandbox, SandboxError, type SandboxOutcome, sandboxResult } from '../_shared/sandbox.ts';
import type { JobContext, JobEngine, JobInput, StepResult } from './engines.ts';

const BUCKET = 'aro-assets', MAX_TRIES = 2;
const NOT_SET_UP = "The chip layout tools aren't set up on this server yet.";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

interface State { design?: ChipDesign; sandbox_job?: string; tries?: number; since?: number }

const folder = (job: { id: string; userId: string }) => `${job.userId}/electronics/${job.id}`;
const wait = (ctx: JobContext, max: number) => Math.max(0, Math.min(max, ctx.timeLeft() - 12_000));

export const electronicsChip: JobEngine = {
  id: 'electronics.chip',
  firstStep: 'read',
  validate(input) {
    const from = input.from_assets;
    return from === undefined || (Array.isArray(from) && from.length === 1 && UUID.test(String(from[0]))) ? null : 'Choose one finished chip design.';
  },
  async step(job, ctx): Promise<StepResult> {
    if (!ctx.boards || !ctx.storage || !ctx.db) return { kind: 'fail', message: NOT_SET_UP };
    const s = job.stepState as State;
    return s.design ? await check(job, s as State & { design: ChipDesign }, ctx) : await read(job, ctx);
  },
};

/** The whole report, read again from the user's own Library: the copy that comes with the job is cut short. */
async function read(job: JobInput, ctx: JobContext): Promise<StepResult> {
  const id = job.sources?.[0]?.asset_id ?? (Array.isArray(job.input.from_assets) ? job.input.from_assets[0] : null);
  if (!id) return { kind: 'fail', message: 'There is no finished chip design to draw.' };
  const a = await ctx.db!.rpc<{ title: string; text: string | null; source?: string; meta: Record<string, any> | null } | null>('aro_asset_get', { p_user: job.userId, p_id: id });
  const checks = a?.meta?.checks;
  if (!a?.text || a.source !== 'job' || checks?.kind !== 'logic') return { kind: 'fail', message: 'That is not a digital chip design made by ARO. Design the chip first; then its silicon can be drawn.' };
  if (!checks.passed) return { kind: 'fail', message: 'The design has not passed all of its tests yet, so no silicon was drawn. Its report says what is still open.' };
  const got = chipOf(a.text, clip(a.title, 80));
  if ('problem' in got) return { kind: 'fail', message: got.problem };
  return { kind: 'continue', step: 'check', stepState: { design: got.design, tries: 0 }, state: 'processing', stage: 'Turning the code into cells', progress: 0.05 };
}

/** The tools take their time and say nothing on the way, so the stage follows the clock: it names what usually happens then. */
const STAGES: [minutes: number, stage: string][] = [[0, 'Turning the code into cells'], [1.5, 'Placing the cells'], [3, 'Drawing the wires'], [10, 'Checking the silicon'], [13, 'Taking its picture']];

async function check(job: JobInput, s: State & { design: ChipDesign }, ctx: JobContext): Promise<StepResult> {
  const minutes = s.since ? (Date.now() - s.since) / 60_000 : 0;
  const again = (state: State, stage: string): StepResult => ({ kind: 'continue', step: 'check', stepState: { ...state }, state: 'processing', stage, progress: Math.min(0.95, 0.05 + minutes / 18) });
  let outcome: SandboxOutcome;
  try {
    if (isJobId(s.sandbox_job)) outcome = await sandboxResult(s.sandbox_job, ctx.boards!, wait(ctx, 90_000));
    else {
      if ((s.tries ?? 0) >= MAX_TRIES) return { kind: 'fail', message: 'The chip layout tools could not be run. Try again later.' };
      s.tries = (s.tries ?? 0) + 1;
      outcome = await runSandbox({ mode: 'repo', ...chipFiles(s.design), timeout_seconds: CHIP_SECONDS, keep_changes: CHIP_KEEP }, ctx.boards!, wait(ctx, 90_000));
    }
  } catch (err) {
    if (!(err instanceof SandboxError)) throw err;
    return again({ ...s, sandbox_job: undefined, since: undefined }, 'Trying the tools again');
  }
  if (outcome.state === 'running') {
    const since = outcome.queued ? undefined : s.since ?? Date.now();
    const stage = outcome.queued ? 'Waiting for the chip tools' : [...STAGES].reverse().find(([m]) => minutes >= m)![1];
    return { ...again({ ...s, sandbox_job: outcome.jobId, since }, stage), yield: ctx.timeLeft() < 40_000 } as StepResult;
  }
  const files = outcome.result.kept?.changes ?? {};
  let r: ChipResult;
  try {
    r = JSON.parse(files[CHIP_RESULT] ?? '');
  } catch {
    console.warn('chips: no result', clip(String(outcome.result.output ?? ''), 500));
    return again({ ...s, sandbox_job: undefined, since: undefined }, 'Trying the tools again');
  }
  const v = judgeChip(s.design, r), sheet = kept(files, 'sheet', 'chip'), all = kept(files, 'files', 'chip');
  if (v.passed && !all) return again({ ...s, sandbox_job: undefined, since: undefined }, 'Trying the tools again');
  // The same two names as for a circuit board: the Library finds, exports and deletes them together with the report.
  if (sheet) await ctx.storage!.upload(BUCKET, `${folder(job)}/plot.jpg`, sheet, 'image/jpeg');
  if (sheet && all) await ctx.storage!.upload(BUCKET, `${folder(job)}/board.zip`, all, 'application/zip');
  return finish(job, s.design, r, !!sheet);
}

/** A report without its film is still a report. */
function film(d: ChipDesign, r: ChipResult): Record<string, unknown> {
  try {
    const f = filmOfChip(d, r, judgeChip(d, r));
    return f && !filmProblems(f, true).length ? { film: f } : {};
  } catch (err) {
    console.warn('electronics.chip: no film', err);
    return {};
  }
}

function finish(job: JobInput, d: ChipDesign, r: ChipResult, pictured: boolean): StepResult {
  const v = judgeChip(d, r), met = chipMet(r);
  const slower = v.passed && v.notes.length ? ` It was designed for ${d.mhz} MHz; this process gives ${Math.round(r.mhz!)} MHz.` : '';
  const summary = `${v.passed ? 'Drawn silicon that passes every check of the tools' : `Not finished: ${v.problems[0] ?? 'the layout does not pass every check yet'}`}${v.passed ? ':' : ''} ${met}.${slower} It was not made or measured.`;
  const checks = { passed: v.passed, kind: 'chip', met, tools: r.tools ?? {}, rounds: r.tries?.length ?? 0, open: v.problems.slice(0, 10).map((p) => clip(p, 300)), size: r.chip?.size_um ?? null, cells: r.chip?.transistor_cells ?? r.cells ?? null, clock_mhz: r.mhz ?? null, factory: v.passed };
  return {
    kind: 'done',
    output: { summary, excerpt: summary, checks },
    asset: {
      kind: 'text', title: clip(`${d.title}: chip layout`, 120),
      version: { text: chipReport(d, r, v), mime: 'text/markdown', prompt: clip(d.title, 2_000), meta: { checks, ...film(d, r), ...(pictured ? { poster_path: `${folder(job)}/plot.jpg` } : {}) } },
    },
  };
}
