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

const model = (name: string) => ({ decision: 'first', model: read(`ref_${name}.py`), open: [] });

export const PLAN = JSON.parse(read('plan.json')) as Record<string, any>;
export const CHIP_BRIEF = 'Design a 4 × 4 matrix multiplier for signed int8 numbers for a small AI accelerator, 100 MHz. No overflow, not even when every number is -128.';
/** A sign fault in the first block, then a result that is ready two cycles too early, which no test sees. */
export const CHIP_TURNS: Turn[] = [
  ['submit_architecture', PLAN],
  ['submit_block', block('mac_pe', swap("acc + ACC_W'(product)", "acc + ACC_W'($unsigned(product))"))],
  ['submit_reference', model('mac_pe')],
  ['submit_block', { ...block('mac_pe'), correction: 'The product was widened without its sign, so a negative product was added as a large positive number. It is now widened as a signed number.' }],
  ['submit_block', block('systolic', swap('2*N - 1)) state <= FINISH', '2*N - 3)) state <= FINISH'))],
  ['submit_reference', model('systolic')],
  ['submit_reference', { decision: 'stands', model: '', reason: 'The contract says "Exactly 9 cycles after the last one done is high". The design raises done after 7.' }],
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
  ['submit_reference', model('mac_pe')],
  ['submit_block', { ...whole, test_bench: thousand(whole.test_bench) }],
  ['submit_reference', model('systolic')],
  ['submit_optimised_version', { code: whole.code, change: 'Nothing yet.' }],
  ['submit_optimised_version', { code: read('systolic_fast.sv'), change: 'The product of each processing element is now kept in a register, so the multiplication and the addition no longer share one clock cycle.' }],
];

/** A contract that was read wrongly: the code, its tests and its rules all say that up wins when both buttons are pressed. Only a model from another turn differs. */
export const MISREAD_BRIEF = 'Design a volume counter in Verilog from 0 to 15 with an up and a down button. When both are pressed it stays where it is.';
const HEAD = 'module volume (\n  input  logic       clk,\n  input  logic       rst_n,\n  input  logic       up,\n  input  logic       down,\n  output logic [3:0] q\n);';
const volume = (both: 'up' | 'stay'): Record<string, any> => {
  const only = both === 'up' ? 'up' : 'up && !down', less = both === 'up' ? 'down' : 'down && !up';
  return {
    code: `${HEAD}\n  always_ff @(posedge clk) begin\n    if (!rst_n) q <= '0;\n    else if (${only}) begin if (q != 4'd15) q <= q + 4'd1; end\n    else if (${less}) begin if (q != 4'd0) q <= q - 4'd1; end\n  end\nendmodule\n`,
    test_bench: `\`timescale 1ns/1ps
module tb_volume;
  logic clk = 0, rst_n = 0, up = 0, down = 0;
  logic [3:0] q;
  int seed = 1, want = 0, bad = 0;
  volume u (.*);
  always #5 clk = ~clk;
  task check(string name, logic [3:0] w); if (q === w) $display("ARO_CHECK PASS %s", name); else $display("ARO_CHECK FAIL %s (expected %0d, got %0d) at %0t", name, w, q, $time); endtask
  initial begin
    repeat (3) @(negedge clk);
    check("R1 zero after reset", 0); rst_n = 1;
    up = 1; repeat (20) @(negedge clk); check("R1 stops at 15", 15);
    up = 0; down = 1; repeat (20) @(negedge clk); check("R1 stops at 0", 0);
    down = 0; up = 1; repeat (3) @(negedge clk); down = 1; @(negedge clk); check("R2 both buttons", ${both === 'up' ? 4 : 3});
    down = 0; up = 0; repeat (3) @(negedge clk); check("R1 stays without a button", ${both === 'up' ? 4 : 3});
    want = q;
    for (int t = 0; t < 200; t++) begin
      up = $random(seed); down = $random(seed); @(negedge clk);
      if (${only}) begin if (want < 15) want++; end else if (${less}) begin if (want > 0) want--; end
      if (q !== want[3:0]) bad++;
    end
    if (bad == 0) $display("ARO_CHECK PASS R1 R2 200 random cases"); else $display("ARO_CHECK FAIL R1 R2 200 random cases (%0d wrong) at %0t", bad, $time);
    $display("ARO_END"); $finish;
  end
endmodule
`,
    rules: `module fv_volume(input logic clk, input logic rst_n, input logic up, input logic down);\n  logic [3:0] q;\n  volume u (.*);\n  logic started = 0;\n  always_ff @(posedge clk) begin\n    started <= 1;\n    if (!started) assume (!rst_n);\n    if (started) begin\n` +
      `      R1_reset: assert ($past(rst_n) || q == 0);\n      R1_never_wraps: assert (!($past(q) == 15 && $past(rst_n)) || q >= 14);\n      R2_both: assert (!($past(rst_n) && $past(up) && $past(down)) || q == ${both === 'up' ? "($past(q) == 15 ? 4'd15 : $past(q) + 4'd1)" : '$past(q)'});\n    end\n  end\nendmodule\n`,
    rule_list: [{ name: 'R1_reset', text: 'Zero after a reset', requirement: 'R1' }, { name: 'R1_never_wraps', text: 'Never jumps from 15 to 0', requirement: 'R1' }, { name: 'R2_both', text: 'What happens with both buttons', requirement: 'R2' }], notes: 'A counter that stops at both ends.',
  };
};
const VOLUME = `class Reference:
    def reset(self):
        self.q = 0

    def outputs(self, i):
        return {"q": self.q}

    def clock(self, i):
        if i["up"] != i["down"]:
            self.q = min(15, max(0, self.q + (1 if i["up"] else -1)))
`;
export const MISREAD_TURNS: Turn[] = [
  ['submit_architecture', {
    title: 'Volume counter', summary: 'A counter from 0 to 15 with an up and a down button.', clock_mhz: 50, assumptions: [],
    requirements: [{ text: 'Counts from 0 to 15 with up and down and stops at both ends', source: 'user' }, { text: 'Stays where it is when both buttons are pressed', source: 'user' }],
    blocks: [{ name: 'volume', purpose: 'The counter.', behaviour: 'At each rising edge: rst_n low sets q to 0. up alone adds 1 and stops at 15, down alone takes 1 away and stops at 0. With both or none q stays.', header: HEAD, uses: [] }],
  }],
  ['submit_block', volume('up')],
  // The first model has a mistake in its code; ARO's harness finds it before anything is said about the design.
  ['submit_reference', { decision: 'first', model: VOLUME.replace('i["up"] !=', 'i["plus"] !='), open: [] }],
  ['submit_reference', { decision: 'corrected', model: VOLUME, reason: 'The input is called up.', open: ['How long a button has to be pressed'] }],
  ['submit_reference', { decision: 'stands', model: '', reason: 'The contract says "With both or none q stays." The design counts up when both are pressed.' }],
  ['submit_block', { ...volume('stay'), correction: 'Up won when both buttons were pressed. Now the counter stays.' }],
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
