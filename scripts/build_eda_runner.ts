// Copies ARO's electronics checkers (the .py files of supabase/functions/_shared/electronics) into TypeScript, because
// an edge function only ships TypeScript. Run: deno run -A scripts/build_eda_runner.ts

const dir = new URL('../supabase/functions/_shared/electronics/', import.meta.url);

export function wrap(py: string, from: string, name: string): string {
  return `// Made by scripts/build_eda_runner.ts from ${from}: change that file, not this one.\n\n` +
    `export const ${name} = ${JSON.stringify(py.split('\n'), null, 1)}.join('\\n');\n`;
}

if (import.meta.main) {
  for (const [from, to, name] of [['eda_runner.py', 'runner.ts', 'EDA_RUNNER'], ['schematic.py', 'schematic.ts', 'SCHEMATIC'], ['pcb_runner.py', 'board_runner.ts', 'PCB_RUNNER'], ['board_studio.py', 'board_studio.ts', 'BOARD_STUDIO'], ['chip_runner.py', 'chip_runner.ts', 'CHIP_RUNNER'], ['chip_studio.py', 'chip_studio.ts', 'CHIP_STUDIO']]) {
    await Deno.writeTextFile(new URL(to, dir), wrap(await Deno.readTextFile(new URL(from, dir)), from, name));
  }
  // The program that photographs a poster (docs/POSTERS.md).
  const poster = new URL('../supabase/functions/_shared/poster/', import.meta.url);
  await Deno.writeTextFile(new URL('poster_runner.ts', poster), wrap(await Deno.readTextFile(new URL('poster_runner.py', poster)), 'poster_runner.py', 'POSTER_RUNNER'));
}
