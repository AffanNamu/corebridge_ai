// The world of the electronics tests: a model that is played by known designs (some with a fault on purpose), and the
// sandbox either as recorded results of the real tools (fixtures/electronics.json) or the real tools themselves
// (scripts/record_electronics.ts, which makes that recording).

import type { Endpoint } from '../_shared/llm/types.ts';

const HERE = new URL('../../../infra/sandbox/tests/electronics/', import.meta.url);
const read = (name: string) => Deno.readTextFileSync(new URL(name, HERE));

export type Turn = [tool: string, args: Record<string, any>];
/** What the sandbox kept: file name to text. */
export type Kept = Record<string, string>;

const words = (label: string) => label.replace(/^R\d_/, '').replaceAll('_', ' ');
const block = (name: string, edit = (s: string) => s): Record<string, any> => {
  const code = edit(read(`${name}.sv`)), rules = read(`fv_${name}.sv`);
  return {
    code, rules, test_bench: read(`tb_${name}.sv`), notes: `The block ${name}.`,
    rule_list: [...rules.matchAll(/(\w+)\s*:\s*assert/g)].map((m) => ({ name: m[1], text: words(m[1]), requirement: m[1].slice(0, 2) })),
  };
};
const swap = (from: string, to: string) => (s: string) => {
  if (!s.includes(from)) throw new Error(`"${from}" is not in the design`);
  return s.replace(from, to);
};

export const PLAN = JSON.parse(read('plan.json')) as Record<string, any>;
export const CHIP_BRIEF = 'Design a 4 × 4 matrix multiplier for signed int8 numbers for a small AI accelerator, 100 MHz. No overflow, not even when every number is -128.';
/** A sign fault in the first block, then a result that is ready two cycles too early, which no test sees. */
export const CHIP_TURNS: Turn[] = [
  ['submit_architecture', PLAN],
  ['submit_block', block('mac_pe', swap("acc + ACC_W'(product)", "acc + ACC_W'($unsigned(product))"))],
  ['submit_block', { ...block('mac_pe'), correction: 'The product was widened without its sign, so a negative product was added as a large positive number. It is now widened as a signed number.' }],
  ['submit_block', block('systolic', swap('2*N - 1)) state <= FINISH', '2*N - 3)) state <= FINISH'))],
  ['submit_block', { ...block('systolic'), correction: 'The state machine waited two clock cycles too few before it said that the result is ready. It now waits until the last product is added.' }],
];

/** A specification of many pages, as an engineer pastes it: 1,000 random cases, an optimised version, and things no tool here can do. */
export const SPEC_BRIEF = read('specification.md');
const SPEC_PLAN = {
  ...PLAN,
  requirements: [...PLAN.requirements, { text: 'The result agrees with an independent reference model for 1,000 random matrix pairs', source: 'user' }],
  deliverables: [
    ['The SystemVerilog sources', 'code'], ['Self-checking test benches', 'test_bench'], ['Waveforms of one multiplication', 'waveforms'], ['Formal proofs of the control', 'proof'], ['Timing with the critical path', 'critical_path'],
    ['FPGA resources', 'resources'], ['An optimised version next to the first one', 'optimised_version'], ['A power estimate', 'power'], ['A package with the commands to repeat every step', 'source_package'], ['A layout for a chip factory', 'chip_layout'], ['An animation of how it works', 'animation'],
  ].map(([text, kind]) => ({ text, kind })),
};
const thousand = (s: string) => swap("$sformatf(\"R1 R3 random matrices %0d%s\", t, (t % 2) ? \" with pauses\" : \"\")", '"R1 R3 random matrices"')(s)
  .replace('    $display("ARO_END");', `    wrong = 0;
    for (int t = 0; t < 1000; t++) begin
      foreach (a[i, j]) begin a[i][j] = $signed(8'($random(seed))); b[i][j] = $signed(8'($random(seed))); end
      multiply("", t % 2);
      if (bad != 0) wrong++;
    end
    if (wrong == 0) $display("ARO_CHECK PASS R6 1000 random matrix pairs"); else $display("ARO_CHECK FAIL R6 1000 random matrix pairs (%0d wrong) at %0t", wrong, $time);
    $display("ARO_END");`)
  .replace('waited, seed;', 'waited, seed, wrong;').replace('    if (bad == 0) $display', '    if (name == "") begin end else if (bad == 0) $display');
const whole = block('systolic');
/** The finished design, then a version that is no better, then one that is faster. */
export const SPEC_TURNS: Turn[] = [
  ['submit_architecture', SPEC_PLAN],
  ['submit_block', block('mac_pe')],
  ['submit_block', { ...whole, test_bench: thousand(whole.test_bench) }],
  ['submit_optimised_version', { code: whole.code, change: 'Nothing yet.' }],
  ['submit_optimised_version', { code: read('systolic_fast.sv'), change: 'The product of each processing element is now kept in a register, so the multiplication and the addition no longer share one clock cycle.' }],
];

export const FILTER_BRIEF = 'Design and simulate a 1 kHz low-pass filter for a 5 V signal.';
const filter = (farads: string) => ({
  title: '1 kHz low-pass filter', summary: 'A resistor and a capacitor. Above 1 kHz the capacitor shorts the signal more and more.',
  netlist: `V1 in 0 PULSE(0 5 0 1u 1u 5m 10m) AC 1\nR1 in out 1k\nC1 out 0 ${farads}`,
  analyses: [
    { title: 'Frequency response', command: 'ac dec 50 10 100k', measures: [{ name: 'fc', what: 'when vdb(out)=-3' }], plot: ['vdb(out)'] },
    { title: 'Step', command: 'tran 5u 10m', measures: [{ name: 'vmax', what: 'max v(out)' }], plot: ['v(in)', 'v(out)'] },
  ],
  needs: [
    { measure: 'fc', text: 'Cut-off frequency of 1 kHz', min: 850, max: 1150, unit: 'Hz', source: 'user' },
    { measure: 'vmax', text: 'The full signal passes at low frequency', min: 4.9, max: 5.1, unit: 'V', source: 'aro' },
  ],
  parts: [
    { ref: 'R1', what: 'Metal film resistor, 1%', watts: 0.125, volts: 200 },
    { ref: 'C1', what: 'Film capacitor, 5%', volts: 50 },
  ],
  assumptions: ['The stage after it takes almost no current.'],
});
/** The wrong capacitor first. */
export const FILTER_TURNS: Turn[] = [['submit_circuit', filter('220n')], ['submit_circuit', { ...filter('160n'), correction: 'The capacitor was too large, so the cut-off frequency was too low.' }]];

export const ARO: Endpoint = { provider: 'aro', kind: 'openai', baseUrl: 'https://aro.example/v1', apiKey: 'k', model: 'aro-1.5', servedBy: 'aro' };

/** The model and the sandbox behind one fetch. `tools` runs a sandbox job, or plays back what it once gave. */
export function world(turns: Turn[], tools: (files: Record<string, string>, command: string, keep: string[]) => Promise<Kept> | Kept) {
  const asked: { system: string; user: string }[] = [], jobs: Record<string, string>[] = [], pictures: { path: string; bytes: Uint8Array }[] = [];
  let status: unknown;
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.startsWith(ARO.baseUrl!)) {
      const messages = JSON.parse(String(init!.body)).messages as { role: string; content: string }[];
      asked.push({ system: messages[0].content, user: messages[messages.length - 1].content });
      const turn = turns[asked.length - 1];
      if (!turn) throw new Error('the model was asked once too often');
      return Response.json({
        choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [{ id: `c${asked.length}`, type: 'function', function: { name: turn[0], arguments: JSON.stringify(turn[1]) } }] } }],
        usage: { prompt_tokens: 1, completion_tokens: 1 },
      });
    }
    if (url.includes('/status/')) return Response.json(status);
    if (!url.startsWith('https://sandbox.example/')) throw new Error(`unexpected request: ${url}`);
    const job = JSON.parse(String(init!.body)).input;
    jobs.push(job.files);
    const changes = await tools(job.files, job.command, job.keep_changes);
    status = { id: 'abcdefgh-1', status: 'COMPLETED', output: { ok: true, exit_code: 0, timed_out: false, output: '', kept: { changes } } };
    return Response.json({ id: 'abcdefgh-1', status: 'IN_QUEUE' });
  }) as typeof fetch;
  const sandboxEnv: Record<string, string> = { SANDBOX_URL: 'https://sandbox.example/v2/sb1', SANDBOX_API_KEY: 'k' };
  const ctx: any = {
    endpoints: [ARO], fetchImpl, timeLeft: () => 300_000, sandbox: { env: (n: string) => sandboxEnv[n], fetchImpl, sleep: () => Promise.resolve() },
    storage: { upload: (_bucket: string, path: string, bytes: Uint8Array) => { pictures.push({ path, bytes }); return Promise.resolve(); } },
  };
  return { ctx, asked, jobs, pictures };
}

/** Runs an engine to its end, saving and loading its state between the steps as the job runner does. */
export async function runEngine(engine: { step(job: any, ctx: any): Promise<any> }, ctx: any, input: Record<string, unknown>, step = 'design') {
  const stages: string[] = [];
  let job: any = { id: '00000000-0000-4000-8000-000000000001', userId: 'u1', step, stepState: {}, input, sources: [], attempt: 1, maxAttempts: 4 };
  for (let i = 0; i < 60; i++) {
    const r = await engine.step(job, ctx);
    if (r.kind !== 'continue') return { end: r, stages, fixes: job.stepState };
    stages.push(r.stage);
    job = { ...job, step: r.step, stepState: JSON.parse(JSON.stringify(r.stepState)) };
  }
  throw new Error('the job never ended');
}
