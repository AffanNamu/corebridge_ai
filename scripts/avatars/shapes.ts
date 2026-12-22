// Writes shapes.json again after a change to the sounds or the mouth model: deno run -A scripts/avatars/shapes.ts
import { MouthCurve } from '../../apps/web/src/lib/conversation/mouth.ts';
import { beatsOf } from '../../apps/web/src/lib/conversation/speech.ts';

const file = new URL('shapes.json', import.meta.url);
const rows = (JSON.parse(Deno.readTextFileSync(file)) as [string, string][]).map(([lang, text]) => {
  const beats = beatsOf(text, lang), curve = new MouthCurve(beats), end = beats.reduce((n, b) => n + b.long, 0);
  const places = Array.from({ length: Math.ceil(end / 3.3) + 1 }, (_, k) => { const p = curve.at(k * 3.3); return [p.jaw, p.shape, p.third].map((v) => Math.round(v * 1000) / 1000); });
  return JSON.stringify([lang, text, beats.map((b) => [b.at, b.sound, b.size, b.long]), places]);
});
Deno.writeTextFileSync(file, `[\n ${rows.join(',\n ')}\n]\n`);
