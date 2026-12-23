// Records what KiCad says about the known boards of supabase/functions/tests/board_world.ts, for tests/board_engine_test.ts. Run it
// after a change of _shared/electronics/pcb_runner.py, on a computer with KiCad 10, Freerouting and Java (docs/BOARDS.md):
//   deno run -A scripts/build_eda_runner.ts && ARO_JAVA=… ARO_FREEROUTING=… deno run -A scripts/record_boards.ts [folder for the reports]
import { electronicsBoard } from '../supabase/functions/aro-jobs/board_engine.ts';
import { type Kept, runEngine, type Turn } from '../supabase/functions/tests/electronics_world.ts';
import { BOARD_FIXTURE, boardWorld, SENSOR_BRIEF, SENSOR_TURNS, SUPPLY_BRIEF, SUPPLY_TURNS } from '../supabase/functions/tests/board_world.ts';

const python = Deno.env.get('ARO_PYTHON') ?? '/usr/bin/python3', { parts } = JSON.parse(await Deno.readTextFile(BOARD_FIXTURE));

async function record(name: string, brief: string, turns: Turn[]): Promise<Kept[]> {
  const kept: Kept[] = [];
  const w = await boardWorld(turns, parts, async (files, command) => {
    const dir = await Deno.makeTempDir();
    for (const [path, text] of Object.entries(files)) await Deno.writeTextFile(`${dir}/${path}`, text);
    const out = await new Deno.Command('bash', { args: ['-c', command.replace('python3', python)], cwd: dir }).output();
    const all: Kept = {};
    for await (const f of Deno.readDir(`${dir}/board`)) if (f.name === 'result.json' || f.name.endsWith('.b64')) all[`board/${f.name}`] = await Deno.readTextFile(`${dir}/board/${f.name}`);
    if (!all['board/result.json']) throw new Error(new TextDecoder().decode(out.stderr));
    // Pictures and packages are large and not needed to play the results back; short stand-ins mark that there were some.
    kept.push(Object.fromEntries(Object.entries(all).map(([k, v]) => [k, k.endsWith('.0.b64') ? btoa(k.includes('sheet') ? '\x89PNG\r\n\x1a\nsheet' : 'PK\x03\x04files') : v])));
    return all;
  });
  const { end, stages } = await runEngine(electronicsBoard, w.ctx, { brief }, 'parts');
  console.log(stages.join('\n'), '\n', end.kind, end.message ?? end.output.summary);
  if (Deno.args[0] && end.kind === 'done') {
    await Deno.writeTextFile(`${Deno.args[0]}/${name}.md`, end.asset.version.text);
    for (const p of w.pictures) await Deno.writeFile(`${Deno.args[0]}/${name}-${p.path.split('/').pop()}`, p.bytes);
  }
  return kept;
}

const [supply, sensor] = await Promise.all([record('supply', SUPPLY_BRIEF, SUPPLY_TURNS), record('sensor', SENSOR_BRIEF, SENSOR_TURNS)]);
await Deno.writeTextFile(BOARD_FIXTURE, JSON.stringify({ source: 'Parts: KiCad symbol library 10.0.9, CC BY-SA 4.0 with exception (THIRD_PARTY_NOTICES.md)', parts, supply, sensor }, null, 1) + '\n');
