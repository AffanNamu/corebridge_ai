// Puts supabase/functions/_shared/explain/player.js into player_text.ts, because an Edge Function is deployed without other files.
//   deno run -A scripts/build_explain_player.ts
const dir = new URL('../supabase/functions/_shared/explain/', import.meta.url);
const code = await Deno.readTextFile(new URL('player.js', dir));
if (code.includes('</script')) throw new Error('player.js may not hold </script');
await Deno.writeTextFile(new URL('player_text.ts', dir), `// Made by scripts/build_explain_player.ts from player.js. Don't change it here.\nexport const PLAYER = ${JSON.stringify(code)};\n`);
