// Copies ARO's electronics checkers (supabase/functions/_shared/electronics/eda_runner.py and pcb_runner.py) into TypeScript, because
// an edge function only ships TypeScript. Run: deno run -A scripts/build_eda_runner.ts

const dir = new URL('../supabase/functions/_shared/electronics/', import.meta.url);

export function wrap(py: string, from: string, name: string): string {
  return `// Made by scripts/build_eda_runner.ts from ${from}: change that file, not this one.\n\n` +
    `export const ${name} = ${JSON.stringify(py.split('\n'), null, 1)}.join('\\n');\n`;
}

if (import.meta.main) {
  for (const [from, to, name] of [['eda_runner.py', 'runner.ts', 'EDA_RUNNER'], ['pcb_runner.py', 'board_runner.ts', 'PCB_RUNNER']]) {
    await Deno.writeTextFile(new URL(to, dir), wrap(await Deno.readTextFile(new URL(from, dir)), from, name));
  }
}
