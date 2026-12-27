// The engineering package of a finished design (docs/ELECTRONICS_AND_CHIPS.md): the report's code as files, with the commands that
// run every check again on the user's own computer. Made from the report itself, so it holds what the report says and nothing else.

const LICENCES = 'The tools are free: OSS CAD Suite (https://github.com/YosysHQ/oss-cad-suite-build) holds all of them for chips, and https://ngspice.sourceforge.io for circuits.';

/** The named code blocks of a report: "**mac_pe.sv**" and the block under it. */
export function codeFiles(report: string): Record<string, string> {
  const files: Record<string, string> = {};
  for (const m of report.matchAll(/^\*\*((?:optimised\/)?[A-Za-z_]\w*\.sv)\*\*\n\n```systemverilog\n([\s\S]*?)\n```$/gm)) files[m[1]] = `${m[2]}\n`;
  return files;
}

/** The changes ARO made to its own wrong versions: "**corrections/01_mac_pe.patch**" and the block under it. */
export function patches(report: string): Record<string, string> {
  return Object.fromEntries([...report.matchAll(/^\*\*(corrections\/\d\d_\w+\.patch)\*\*\n\n```diff\n([\s\S]*?)\n```$/gm)].map((m) => [m[1], `${m[2]}\n`]));
}

/** The independent models: "**ref_mac_pe.py**" and the block under it. */
const models = (report: string): Record<string, string> =>
  Object.fromEntries([...report.matchAll(/^\*\*(ref_\w+\.py)\*\*\n\n```python\n([\s\S]*?)\n```$/gm)].map((m) => [`reference/${m[1]}`, `${m[2]}\n`]));

const contains = (code: string, name: string) => new RegExp(`\\b${name}\\s*(?:#\\s*\\(|\\w+\\s*\\()`).test(code.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/.*$/gm, ' '));

/** run.sh corrections: goes back from the finished design, one correction at a time, and runs the final tests and rules on each wrong version. */
const AGAIN = `if [ "\${1:-}" = corrections ]; then
  rm -rf build/was && mkdir -p build/was/rtl && cp rtl/*.sv build/was/rtl/
  bad=0
  for id in $(ls corrections | cut -c1-2 | sort -ru); do
    for p in corrections/"$id"_*.patch; do
      if ! patch -R -s -d build/was/rtl -p1 < "$p"; then echo "$p can't be taken back here"; exit 1; fi
    done
    first="$(ls corrections/"$id"_*.patch | head -1)"
    b="$(sed -n '1s/^# Correction [0-9]*, \\([A-Za-z0-9_]*\\), .*/\\1/p' "$first")"; how="$(sed -n '1s/.*shown by: //p' "$first")"
    echo "== Correction $id taken back ($b)"
    log="build/was/$id.log"
    seen=""
    if iverilog -g2012 -s "tb_$b" -o "build/was/$id.vvp" build/was/rtl/*.sv "tests/tb_$b.sv" > "$log" 2>&1; then
      vvp -N "build/was/$id.vvp" >> "$log" 2>&1 || true
      if grep "ARO_CHECK FAIL" "$log" || ! grep -q "ARO_END" "$log"; then seen="the tests"; fi
    else seen="the tests (it can't be compiled)"; fi
    if [ -z "$seen" ] && [ -f "formal/$b.sby" ]; then
      sed "s|^rtl/|build/was/rtl/|" "formal/$b.sby" > "build/was/$id.sby"
      if ! sby -f -d "build/was/\${id}_proof" "build/was/$id.sby" >> "$log" 2>&1; then
        if grep "failed assertion" "$log" | head -3; then seen="the proof"; fi
      fi
    fi
    if [ -n "$seen" ]; then echo "The wrong version is seen by $seen."
    elif [ "$how" = test ] || [ "$how" = proof ]; then echo "NOT seen, other than the report says."; bad=1
    else echo "Seen by neither tests nor proofs. The report says: $how."; fi
  done
  exit $bad
fi

`;

function chip(report: string, code: Record<string, string>): Record<string, string> {
  const named = Object.keys(code), blocks = named.filter((n) => /^(?!tb_|fv_)\w+\.sv$/.test(n)).map((n) => n.slice(0, -3)).filter((b) => code[`tb_${b}.sv`]);
  const top = blocks[blocks.length - 1];
  const changed = named.filter((n) => n.startsWith('optimised/')).map((n) => n.slice(10));
  const fixed = patches(report), fixes = Object.keys(fixed);
  const mhz = Number(report.match(/\(needed: ([\d.]+) MHz/)?.[1] ?? 50);
  const out: Record<string, string> = { ...fixed, ...models(report) };
  for (const [name, text] of Object.entries(code)) {
    if (name.startsWith('optimised/')) out[`optimised/rtl/${name.slice(10)}`] = text;
    else out[`${name.startsWith('tb_') ? 'tests' : name.startsWith('fv_') ? 'formal' : 'rtl'}/${name}`] = text;
  }
  // What a block needs: itself and every block inside it.
  const needs = (b: string): string[] => [...new Set([...blocks.filter((x) => x !== b && contains(code[`${b}.sv`], x)).flatMap(needs), b])];
  for (const b of blocks) {
    if (!code[`fv_${b}.sv`]) continue;
    const files = [...needs(b).map((x) => `rtl/${x}.sv`), `formal/fv_${b}.sv`];
    out[`formal/${b}.sby`] = `[options]\nmode prove\ndepth 20\n\n[engines]\nabc pdr\nsmtbmc yices\n\n[script]\nplugin -i slang\nread_slang --top fv_${b} ${files.map((f) => f.split('/')[1]).join(' ')}\nprep -top fv_${b}\n\n[files]\n${files.join('\n')}\n`;
  }
  out['run.sh'] = `#!/usr/bin/env bash
# Runs ARO's checks again. First: source <oss-cad-suite>/environment
#   ./run.sh              the design${changed.length ? '\n#   ./run.sh optimised    the optimised version' : ''}${fixes.length ? '\n#   ./run.sh corrections  puts each mistake ARO corrected back, and shows that the final tests or proofs see it' : ''}
set -euo pipefail
cd "$(dirname "$0")"
mkdir -p build
${fixes.length ? AGAIN : ''}RTL=()
for b in ${blocks.join(' ')}; do
  if [ "\${1:-}" = optimised ] && [ -f "optimised/rtl/$b.sv" ]; then RTL+=("optimised/rtl/$b.sv"); else RTL+=("rtl/$b.sv"); fi
done

echo "== Code check (Verilator)"
verilator --lint-only -Wall -Wno-fatal --timing --top-module ${top} "\${RTL[@]}"

for b in ${blocks.join(' ')}; do
  echo "== Simulation of $b (Icarus Verilog)"
  iverilog -g2012 -s "tb_$b" -o "build/$b.vvp" "\${RTL[@]}" "tests/tb_$b.sv"
  vvp -N "build/$b.vvp" | tee "build/$b.log"
  if grep -q "ARO_CHECK FAIL" "build/$b.log" || ! grep -q "ARO_END" "build/$b.log"; then echo "$b: FAILED"; exit 1; fi
done

echo "== Recording of the signals: build/wave.vcd (open it with gtkwave or surfer)"
printf '\`timescale 1ns/1ps\\nmodule aro_dump; initial begin $dumpfile("build/wave.vcd"); $dumpvars(0, tb_${top}); end endmodule\\n' > build/dump.v
iverilog -g2012 -s tb_${top} -s aro_dump -o build/wave.vvp "\${RTL[@]}" tests/tb_${top}.sv build/dump.v
vvp -N build/wave.vvp > /dev/null

echo "== Gates (Yosys)"
yosys -q -p "plugin -i slang; read_slang --top ${top} \${RTL[*]}; synth -flatten -top ${top}; check; tee -o build/gates.txt stat"

echo "== FPGA: place, route and timing (Yosys, nextpnr)"
yosys -q -p "plugin -i slang; read_slang --top ${top} \${RTL[*]}; synth_ecp5 -top ${top} -json build/chip.json"
nextpnr-ecp5 --85k --speed 6 --package CABGA756 --json build/chip.json --freq ${mhz} --seed 1 --out-of-context --lpf-allow-unconstrained --timing-allow-fail --report build/timing.json 2>&1 | tee build/timing.log | grep -i "max frequency" || true

for f in formal/*.sby; do
  echo "== Proof: $f (SymbiYosys)"
  g="build/$(basename "$f")"
  cp "$f" "$g"
  if [ "\${1:-}" = optimised ]; then
    for o in optimised/rtl/*.sv; do sed -i.bak "s|^rtl/$(basename "$o")$|$o|" "$g"; done
  fi
  sby -f -d "\${g%.sby}_proof" "$g"
done
echo "Done. The logs are in build/."
`;
  const sums = [...report.matchAll(/^\| (\w+\.sv) \| `([0-9a-f]{64})` \|$/gm)].filter((m) => out[`rtl/${m[1]}`]);
  if (sums.length) out['SHA256SUMS'] = sums.map((m) => `${m[2]}  rtl/${m[1]}`).join('\n') + '\n';
  return out;
}

function circuit(report: string): Record<string, string> | null {
  const netlist = report.match(/^## Netlist\n\n```spice\n([\s\S]*?)\n```$/m)?.[1];
  if (!netlist) return null;
  const lines: string[] = [];
  const part = report.slice(report.indexOf('\nAnalyses:\n'), report.indexOf('\n## Record'));
  for (const m of part.matchAll(/^- .*?: `([^`]+)`(?: \((.*)\))?$/gm)) {
    lines.push(m[1]);
    const kind = m[1].split(' ')[0];
    for (const k of (m[2] ?? '').matchAll(/`(\S+) ([^`]+)`/g)) lines.push(kind === 'op' ? `print ${k[2]}` : `meas ${kind} ${k[1]} ${k[2]}`);
  }
  return {
    'circuit.cir': `* ${report.match(/^# (.+)$/m)?.[1] ?? 'Circuit'}\n${netlist}\n.control\n${lines.join('\n')}\nquit\n.endc\n.end\n`,
    ...patches(report),
    'run.sh': '#!/usr/bin/env bash\n# Runs the simulation again with ngspice.\nset -euo pipefail\ncd "$(dirname "$0")"\nngspice -b circuit.cir | tee simulation.log\n' + (Object.keys(patches(report)).length ? `
# The versions ARO corrected, newest first, with the same analyses: compare their figures with the requirements in REPORT.md.
mkdir -p build && cp circuit.cir build/circuit.cir
for p in $(ls -r corrections/*.patch); do
  patch -R -s -d build -p1 < "$p"
  echo "== Before $p"
  ngspice -b build/circuit.cir | tee "build/$(basename "$p" .patch).log"
done
` : ''),
  };
}

/** The files of the package, or null when the text isn't the report of a tested design. */
export function designPackage(report: string): Record<string, string> | null {
  if (!/^\*\*Result: /m.test(report) || !/^## Record$/m.test(report)) return null;
  const code = codeFiles(report);
  const files = Object.keys(code).length ? chip(report, code) : circuit(report);
  if (!files) return null;
  const title = report.match(/^# (.+)$/m)?.[1] ?? 'Design', result = report.match(/^\*\*Result: (.+)\*\*$/m)?.[1] ?? '';
  const known: Record<string, string> = {
    'rtl/': 'the design in SystemVerilog, one file for each block', 'tests/': 'the test benches', 'formal/': 'the rules, and how SymbiYosys proves them', 'reference/': 'the independent model of each block in Python, written from its contract', 'optimised/rtl/': 'the files that differ in the optimised version',
    'corrections/': 'what ARO changed after each of its own mistakes', 'circuit.cir': 'the circuit with its analyses, for ngspice', 'run.sh': 'runs the checks again', 'SHA256SUMS': 'the marks of the design files that were tested (sha256sum -c SHA256SUMS)',
  };
  const readme = [
    `# ${title}`, '', result.charAt(0).toUpperCase() + result.slice(1), '', 'Tested in software only. It was not built or measured. Have an engineer review it before anything is made from it.', '',
    '## What is in here', '', '- `REPORT.md`: requirements, results, what was not checked',
    ...Object.entries(known).filter(([k]) => Object.keys(files).some((f) => f.startsWith(k))).map(([k, v]) => `- \`${k}\`: ${v}`), '- `result-sheet.png`: the result on one page, when there is one',
    ...(/^\| Circuit diagram.*the same circuit/m.test(report) ? ['- `circuit.sch`: the circuit diagram, for xschem (https://xschem.sourceforge.io); it needs no library'] : []), '',
    '## Run it again', '', LICENCES, '', '```', 'bash run.sh', '```', '',
  ].join('\n');
  return { 'README.md': readme, 'REPORT.md': report, ...files };
}
