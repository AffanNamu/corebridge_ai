// Copies ARO's electronics checker (supabase/functions/_shared/electronics/eda_runner.py) into runner.ts, because an
// edge function only ships TypeScript. Run: deno run -A scripts/build_eda_runner.ts

const dir = new URL('../supabase/functions/_shared/electronics/', import.meta.url);

export function wrap(py: string): string {
  return '// Made by scripts/build_eda_runner.ts from eda_runner.py: change that file, not this one.\n\n' +
    `export const EDA_RUNNER = ${JSON.stringify(py.split('\n'), null, 1)}.join('\\n');\n`;
}

if (import.meta.main) {
  await Deno.writeTextFile(new URL('runner.ts', dir), wrap(await Deno.readTextFile(new URL('eda_runner.py', dir))));
}
