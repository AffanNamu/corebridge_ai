// Writes selftest-video.html (a real ARO Video composition) and selftest-sound.json (its ARO Sound plan: music bed and
// the cue sheet timed to the motion) for the sandbox image's offline self-test.
// Regenerate after changing the motion kit:  deno run -A infra/sandbox/image/selftest-fixture.ts
import { composeVideo, musicFor, soundCues } from '../../../supabase/functions/_shared/video/compose.ts';
import { fixStoryboard } from '../../../supabase/functions/_shared/video/storyboard.ts';

const brief = 'An 8-second video: 3 solar clinics in Kaduna stay open at night';
const { storyboard } = fixStoryboard({
  title: 'Light after dark', aspect: '16:9', look: 'sun', type: 'technical',
  beats: [
    { kind: 'title', text: 'Light after dark', sub: 'Ƙarfin rana · Ọjọ́ ẹ̀kọ́ · Ánh sáng · Свет · 光' },
    { kind: 'number', text: '3', sub: 'clinics open all night' },
    { kind: 'end', text: 'Power that stays on' },
  ],
} as never, { seconds: 8, aspect: '16:9', brief });
Deno.writeTextFileSync(new URL('./selftest-video.html', import.meta.url), composeVideo(storyboard));
const sound = { music: musicFor(storyboard), cues: soundCues(storyboard, { voice: true }), captions: true, seed: 1 };
Deno.writeTextFileSync(new URL('./selftest-sound.json', import.meta.url), JSON.stringify(sound, null, 1) + '\n');
