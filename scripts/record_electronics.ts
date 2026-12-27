// Records what the real chip and circuit tools say about the known designs of supabase/functions/tests/electronics_world.ts,
// for tests/electronics_test.ts. Run it after a change of _shared/electronics/eda_runner.py:
//   python3 infra/sandbox/image/fetch_eda.py /opt/aro-eda      (once; ngspice, g++ and Pillow are needed too)
//   deno run -A scripts/build_eda_runner.ts && ARO_EDA_BIN=/opt/aro-eda/bin deno run -A scripts/record_electronics.ts [folder for the reports]
import { electronicsDesign } from '../supabase/functions/aro-jobs/electronics_engine.ts';
import { CHIP_BRIEF, CHIP_TURNS, FILTER_BRIEF, FILTER_TURNS, type Kept, MISREAD_BRIEF, MISREAD_TURNS, runEngine, SPEC_BRIEF, SPEC_TURNS, type Turn, world } from '../supabase/functions/tests/electronics_world.ts';

const python = Deno.env.get('ARO_PYTHON') ?? 'python3';

async function record(name: string, kind: string, brief: string, turns: Turn[]): Promise<Kept[]> {
  const kept: Kept[] = [];
  const w = world(turns, async (files, command, keep) => {
    const dir = await Deno.makeTempDir();
    for (const [path, text] of Object.entries(files)) await Deno.writeTextFile(`${dir}/${path}`, text);
    const out = await new Deno.Command('bash', { args: ['-c', command.replace('python3', python)], cwd: dir }).output();
    const all: Kept = {};
    for (const path of keep) all[path] = await Deno.readTextFile(`${dir}/${path}`).catch(() => '');
    if (!all['aro-result.json']) throw new Error(new TextDecoder().decode(out.stderr));
    // The picture is large and not needed to play the results back; a short stand-in marks that there was one.
    kept.push({ ...all, ...(all['aro-plot.txt'] ? { 'aro-plot.txt': btoa('\x89PNG\r\n\x1a\nplot') } : {}) });
    return all;
  });
  const { end, stages } = await runEngine(electronicsDesign, w.ctx, { kind, brief });
  console.log(stages.join('\n'), '\n', end.kind, end.message ?? end.output.summary);
  if (Deno.args[0] && end.kind === 'done') {
    await Deno.writeTextFile(`${Deno.args[0]}/${name}.md`, end.asset.version.text);
    for (const p of w.pictures) await Deno.writeFile(`${Deno.args[0]}/${name}.${p.path.split('.').pop()}`, p.bytes);
  }
  return kept;
}

const [chip, filter, misread] = await Promise.all([record('chip', 'logic', CHIP_BRIEF, CHIP_TURNS), record('filter', 'circuit', FILTER_BRIEF, FILTER_TURNS), record('misread', 'logic', MISREAD_BRIEF, MISREAD_TURNS)]);
// After the others: the time each design takes on the FPGA tools is part of the result.
const spec = await record('spec', 'logic', SPEC_BRIEF, SPEC_TURNS);
await Deno.writeTextFile(new URL('../supabase/functions/tests/fixtures/electronics.json', import.meta.url), JSON.stringify({ chip, filter, misread, spec }, null, 1) + '\n');
