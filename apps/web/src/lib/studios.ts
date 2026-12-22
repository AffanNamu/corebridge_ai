// The Studios, as in the app (apps/mobile/lib/core/studios/studio_catalog.dart).

export type StudioStatus = 'available' | 'preview' | 'coming_soon';

export interface Studio {
  id: string;
  name: string;
  short: string;
  tagline: string;
  /** Which pair of ARO greens tints this Studio (--aro-cat-N); follows the theme, as in the app. */
  tone: number;
  status: StudioStatus;
  href?: string;
  capabilities: string[];
  note: string;
}

export const STUDIOS: Studio[] = [
  {
    id: 'practice', name: 'Live Practice', short: 'Practice', tagline: 'Practise interviews and meetings on a live video call.', tone: 3,
    status: 'preview', href: '/practice/',
    capabilities: ['Talk by voice with an AI character: job interview, investors, thesis defence, negotiation and more', 'Bring a chat, notes or documents, so you never repeat your preparation', 'Questions follow your answers; interrupt, pause or ask to hear it again', 'Feedback on what you said, and practice again on the hard questions'],
    note: 'The person on the screen is made by AI. Your browser turns speech into text; no sound or camera picture is sent or recorded.',
  },
  {
    id: 'vision', name: 'ARO Vision', short: 'Vision', tagline: 'Get help with real things, by photo or live camera.', tone: 1,
    status: 'preview', href: '/vision/',
    capabilities: ['Show a circuit, a machine or an instrument: ARO points at the parts on your photo', 'One safe test at a time; your readings are compared with the specification', 'Remembers photos, readings and steps, so you can go on another day', 'Reports as PDF, Word or text'],
    note: 'ARO never measures from a photo: readings come from you or from the display of your meter. For mains voltage and other dangers it sends you to a qualified person.',
  },
  {
    id: 'video', name: 'Video Studio', short: 'Video', tagline: 'Generate, edit and produce videos.', tone: 0,
    status: 'preview', href: '/video-studio/',
    capabilities: ['Edit clips, photos and music in your browser', 'Synced lyrics and 19 animated templates', 'Export MP4 or WebM', 'Coming later: scenes from a prompt'],
    note: 'The editor (LYRICS Studio) runs entirely in your browser, so editing and export are free. Generating video from a prompt comes later, with its price shown first.',
  },
  {
    id: 'music', name: 'Music Studio', short: 'Music', tagline: 'Create songs, beats and audio.', tone: 2,
    status: 'preview', href: '/music-studio/',
    capabilities: ['Release Kit: lyrics, release copy and a lyric video plan from one idea', 'Edit the lyrics and ARO updates the rest', 'Coming later: producing the music and vocals'],
    note: 'The Release Kit runs on ARO 1.5 and is free. Producing the music needs a music engine paid per song, so it comes later with its price shown first.',
  },
  {
    id: '3d', name: '3D Studio', short: '3D', tagline: 'Generate and edit 3D models.', tone: 3,
    status: 'preview', href: '/3d-studio/',
    capabilities: ['A game-ready 3D model from one photo: GLB with detail levels and collision', 'Real sizes fix the proportions; ARO checks every model', 'Turn it in your browser, download the GLB, keep it in your Library', 'Coming later: separate wheels, better textures, more formats'],
    note: "ARO 3D 1.0: built on open models (TripoSG) plus ARO's game-ready pipeline. It runs on a GPU, so each model costs credits, shown before you start. Not available in the EU, the UK or South Korea.",
  },
  {
    id: 'image', name: 'Image Studio', short: 'Image', tagline: 'Create and edit images.', tone: 4,
    status: 'preview', href: '/image-studio/',
    capabilities: ['Pictures from a description in any language: art, posters, logos for your business, thumbnails', 'Edit your own photos: remove a background, change the style, combine up to 4 photos', 'Up to 4 takes at a time, in five shapes', 'Every image is checked, watermarked and labelled as AI-generated'],
    note: 'ARO Image 1.0: built on FLUX.2 [klein] 4B (Black Forest Labs, Apache-2.0). It runs on a GPU, so each image costs credits, shown before you start.',
  },
  {
    id: 'code', name: 'Code Studio', short: 'Code', tagline: 'Build, debug and deploy applications.', tone: 1,
    status: 'available', href: '/code-studio/',
    capabilities: ['ARO Code works inside your GitHub repositories', 'Plans, edits, runs tests, opens pull requests', 'Every task is kept in History'],
    note: 'Powered by ARO 1.5 · Code. Tasks run from the ARO AI app; the web shows your tasks and their results.',
  },
  {
    id: 'electronics', name: 'Electronics Studio', short: 'Electronics', tagline: 'Design circuits and chips, tested with real tools.', tone: 3,
    status: 'preview', href: '/electronics-studio/',
    capabilities: ['Circuits simulated with part tolerances, heat and the load on every part', 'Digital chips simulated twice, turned into gates, with rules proven for every input', 'Speed on a real FPGA type', 'A report with every check, exported as PDF or Word'],
    note: 'Tested in software, never built: have an engineer review a design before you make it. No board layouts, VHDL or factory files yet.',
  },
  {
    id: 'voice', name: 'Voice Studio', short: 'Voice', tagline: 'Generate voices and transcribe audio.', tone: 2,
    status: 'coming_soon', capabilities: ['Narration from text', 'Transcripts from recordings', 'Your own voice, only with consent'],
    note: 'Planned engines: Kokoro (speech) and Whisper (transcription); low cost per minute, still paid per use.',
  },
  {
    id: 'research', name: 'Research Studio', short: 'Research', tagline: 'Analyze, research and write.', tone: 0,
    status: 'available', href: '/research-studio/',
    capabilities: ['Deep reports with citations, in the background', 'ARO Verified: key claims checked', 'Export as PDF or Word from the app'],
    note: 'Powered by ARO 1.5 · Research, web search and ARO Verified.',
  },
];

export const statusLabel = (s: StudioStatus) => (s === 'available' ? 'Available' : s === 'preview' ? 'Preview' : 'Coming soon');

/** A Studio's tinted border and wash, in the active theme's greens. */
export function studioTint(s: Studio, strength = 1): { borderColor: string; background: string } {
  const a = s.tone % 5;
  const b = (s.tone + 1) % 5;
  return {
    borderColor: `rgb(var(--aro-cat-${a}) / ${0.45 * strength})`,
    background: `linear-gradient(135deg, rgb(var(--aro-cat-${a}) / ${0.12 * strength}), rgb(var(--aro-cat-${b}) / ${0.03 * strength})), rgb(var(--aro-surface))`,
  };
}
