// Puts stage.js and player.js of supabase/functions/_shared/explain into player_text.ts, because an Edge Function is deployed without other files.
//   deno run -A scripts/build_explain_player.ts
const dir = new URL('../supabase/functions/_shared/explain/', import.meta.url);
const code = (await Promise.all(['stage.js', 'player.js'].map((f) => Deno.readTextFile(new URL(f, dir))))).join('\n');
if (code.includes('</script')) throw new Error('The player may not hold </script');
await Deno.writeTextFile(new URL('player_text.ts', dir), `// Made by scripts/build_explain_player.ts from stage.js and player.js. Don't change it here.\nexport const PLAYER = ${JSON.stringify(code)};\n`);
