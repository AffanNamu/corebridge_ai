// The Studios, as in the app (apps/mobile/lib/core/studios/studio_catalog.dart).

export type StudioStatus = 'available' | 'preview' | 'coming_soon';

export interface Studio {
  id: string;
  name: string;
  short: string;
  tagline: string;
  emoji: string;
  colors: [string, string];
  status: StudioStatus;
  href?: string;
  capabilities: string[];
  note: string;
}

export const STUDIOS: Studio[] = [
  {
    id: 'video', name: 'Video Studio', short: 'Video', tagline: 'Generate, edit and produce videos.', emoji: '🎬', colors: ['#7C3AED', '#C026D3'],
    status: 'preview', href: '/video-studio/',
    capabilities: ['Edit clips, photos and music in your browser', 'Synced lyrics and 19 animated templates', 'Export MP4 or WebM', 'Coming later: scenes from a prompt'],
    note: 'The editor (LYRICS Studio) runs entirely in your browser, so editing and export are free. Generating video from a prompt comes later, with its price shown first.',
  },
  {
    id: 'music', name: 'Music Studio', short: 'Music', tagline: 'Create songs, beats and audio.', emoji: '🎵', colors: ['#DB2777', '#F59E0B'],
    status: 'preview', href: '/music-studio/',
    capabilities: ['Release Kit: lyrics, release copy and a lyric video plan from one idea', 'Edit the lyrics and ARO updates the rest', 'Coming later: producing the music and vocals'],
    note: 'The Release Kit runs on ARO 1.5 and is free. Producing the music needs a music engine paid per song, so it comes later with its price shown first.',
  },
  {
    id: '3d', name: '3D Studio', short: '3D', tagline: 'Generate and edit 3D models.', emoji: '🧊', colors: ['#0EA5E9', '#2563EB'],
    status: 'preview', href: '/3d-studio/',
    capabilities: ['A game-ready 3D model from one photo: GLB with detail levels and collision', 'Real sizes fix the proportions; ARO checks every model', 'Turn it in your browser, download the GLB, keep it in your Library', 'Coming later: separate wheels, better textures, more formats'],
    note: "ARO 3D 1.0: built on open models (TripoSG) plus ARO's game-ready pipeline. It runs on a GPU, so each model costs credits, shown before you start. Not available in the EU, the UK or South Korea.",
  },
  {
    id: 'image', name: 'Image Studio', short: 'Image', tagline: 'Create and edit images.', emoji: '🖼️', colors: ['#8B5CF6', '#3B82F6'],
    status: 'coming_soon', capabilities: ['Images from a prompt', 'Variations and edits', 'Covers and thumbnails'],
    note: 'Needs an image model on a GPU (planned: FLUX.1-schnell), paid per use.',
  },
  {
    id: 'code', name: 'Code Studio', short: 'Code', tagline: 'Build, debug and deploy applications.', emoji: '💻', colors: ['#6366F1', '#8B5CF6'],
    status: 'available', href: '/code-studio/',
    capabilities: ['ARO Code works inside your GitHub repositories', 'Plans, edits, runs tests, opens pull requests', 'Every task is kept in History'],
    note: 'Powered by ARO 1.5 · Code. Tasks run from the ARO AI app; the web shows your tasks and their results.',
  },
  {
    id: 'voice', name: 'Voice Studio', short: 'Voice', tagline: 'Generate voices and transcribe audio.', emoji: '🎙️', colors: ['#14B8A6', '#06B6D4'],
    status: 'coming_soon', capabilities: ['Narration from text', 'Transcripts from recordings', 'Your own voice, only with consent'],
    note: 'Planned engines: Kokoro (speech) and Whisper (transcription); low cost per minute, still paid per use.',
  },
  {
    id: 'research', name: 'Research Studio', short: 'Research', tagline: 'Analyze, research and write.', emoji: '📚', colors: ['#7C3AED', '#4F46E5'],
    status: 'available', href: '/research-studio/',
    capabilities: ['Deep reports with citations, in the background', 'ARO Verified: key claims checked', 'Export as PDF or Word from the app'],
    note: 'Powered by ARO 1.5 · Research, web search and ARO Verified.',
  },
];

export const statusLabel = (s: StudioStatus) => (s === 'available' ? 'Available' : s === 'preview' ? 'Preview' : 'Coming soon');
