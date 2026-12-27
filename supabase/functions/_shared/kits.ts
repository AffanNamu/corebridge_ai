// Kits: a finished set of results from one idea, as a plan of jobs that build
// on each other (docs/ARO_PLATFORM_PLAN.md, "Release Kit"). Steps that need an
// engine ARO doesn't have yet are listed as notes, never faked.

import type { PlanProposal } from './orchestrator.ts';

export interface ReleaseKitInput {
  idea: string;
  style?: string;
  languages?: string[];
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export const RELEASE_KIT_NOTES = [
  'Producing the music and vocals: the Music Studio engine is coming soon.',
  'Cover art: ask ARO in the chat for an album cover with the title and the artist.',
  'The lyric video: open the lyrics in the Video Studio and make it there (free, on your phone).',
];

/** null when the input is fine, else a reason for the user. */
export function validateReleaseKit(input: Partial<ReleaseKitInput>): string | null {
  const idea = typeof input.idea === 'string' ? input.idea.trim() : '';
  if (idea.length < 5) return 'Describe the song in a few words.';
  if (idea.length > 1500) return 'Keep the idea under 1,500 characters.';
  if (input.style !== undefined && (typeof input.style !== 'string' || input.style.length > 200)) return 'Keep the style short.';
  if (input.languages !== undefined && (!Array.isArray(input.languages) || input.languages.length > 5 ||
      input.languages.some((l) => typeof l !== 'string' || l.length > 40))) return 'Pick up to 5 languages.';
  return null;
}

/** Release Kit: lyrics first; the release copy and the video plan are written from those lyrics. */
export function releaseKit(input: ReleaseKitInput): PlanProposal {
  const idea = input.idea.trim();
  const style = input.style?.trim();
  const languages = (input.languages ?? []).map((l) => l.trim()).filter(Boolean);
  const brief = [idea, style ? `Style: ${style}.` : '', languages.length ? `Language of the lyrics: ${languages[0]}.` : ''].filter(Boolean).join(' ');
  return {
    title: `Release Kit: ${clip(idea.replace(/\s+/g, ' '), 80)}`,
    summary: 'ARO writes the lyrics, then the release copy (captions, hashtags, bio, pitch) and a plan for the lyric video and short clips, ' +
      'all from those lyrics. Edit the lyrics later and ARO can update the rest to match.',
    notes: RELEASE_KIT_NOTES,
    jobs: [
      { engine: 'text.document', title: 'Write the lyrics', input: { brief, kind: 'lyrics' } },
      {
        engine: 'text.document', title: 'Write the release copy', depends_on: [0],
        input: { brief: `Release copy for this song.${languages.length > 1 ? ` Also give the captions in: ${languages.slice(1).join(', ')}.` : ''}`, kind: 'release_copy' },
      },
      { engine: 'text.document', title: 'Plan the lyric video and clips', depends_on: [0], input: { brief: `Lyric video and clip plan for this song.${style ? ` Style: ${style}.` : ''}`, kind: 'clip_plan' } },
    ],
    intro: "I can't produce the music yet, but I can make the rest of the release kit now, in the background: the lyrics, " +
      'the release copy and a plan for the lyric video and clips. Here is the plan:',
  };
}
