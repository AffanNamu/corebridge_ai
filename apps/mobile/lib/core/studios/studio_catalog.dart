import 'package:flutter/material.dart';

import '../theme/app_theme.dart';

/// Whether a Studio works today. Shown on every Studio tile; never overstated.
enum StudioStatus {
  /// Works now, end to end.
  available,

  /// Works with limits (said on the Studio page).
  preview,

  /// Not built yet: its page says what it will do and what it needs.
  comingSoon,
}

/// One Studio: a focused workspace for one kind of output (docs/ARO_PLATFORM_PLAN.md §2).
class Studio {
  final String id;
  final String name;
  final String shortName;
  final String tagline;
  final IconData icon;
  /// Which pair of ARO greens tints this Studio (see [AroPalette.categories]); follows the theme.
  final int tone;
  final StudioStatus status;

  /// What it will do (shown on its page).
  final List<String> capabilities;

  /// What powers it, or what it still needs.
  final String engineNote;

  /// Where the tile goes when the Studio is live (null: its info page).
  final String? route;

  const Studio({
    required this.id,
    required this.name,
    required this.shortName,
    required this.tagline,
    required this.icon,
    required this.tone,
    required this.status,
    required this.capabilities,
    required this.engineNote,
    this.route,
  });

  /// The Studio's two tint colours in the active theme.
  List<Color> get colors => [AppColors.category(tone), AppColors.category(tone + 1)];

  bool get isLive => status != StudioStatus.comingSoon;

  String get statusLabel => switch (status) {
        StudioStatus.available => 'Available',
        StudioStatus.preview => 'Preview',
        StudioStatus.comingSoon => 'Coming soon',
      };
}

/// ARO Vision and Live Practice, then the seven Studios from the master plan in the mockups' order.
const studios = <Studio>[
  Studio(
    id: 'vision',
    name: 'ARO Vision',
    shortName: 'Vision',
    tagline: 'Get help with real things, by photo or live camera.',
    icon: Icons.center_focus_strong_rounded,
    tone: 1,
    status: StudioStatus.preview,
    capabilities: [
      'Show a circuit, a machine or an instrument: ARO points at the parts on your photo',
      'One safe test at a time; your readings are compared with the specification',
      'Remembers photos, readings and steps, so you can go on another day',
      'Reports as PDF, Word or text',
    ],
    engineNote: 'ARO never measures from a photo: readings come from you or from the display of your meter. For mains voltage '
        'and other dangers it sends you to a qualified person.',
    route: '/vision',
  ),
  Studio(
    id: 'practice',
    name: 'Live Practice',
    shortName: 'Practice',
    tagline: 'Rehearse an interview, a pitch or a meeting, live by voice.',
    icon: Icons.co_present_rounded,
    tone: 0,
    status: StudioStatus.preview,
    capabilities: [
      'Talk with an AI character on the screen who listens, reacts and asks further',
      'Bring your preparation from a chat, your CV, slides or notes',
      'Three levels and nine manners, from supportive to strict; surprise questions if you like',
      'Afterwards: what was strong, what to improve, and the hard questions again',
    ],
    engineNote: 'The character is made by AI and never a real person. Nothing is recorded: the phone turns speech into text. ARO judges what you said, not your accent, face or voice.',
    route: '/practice',
  ),
  Studio(
    id: 'video',
    name: 'Video Studio',
    shortName: 'Video',
    tagline: 'Generate, edit and produce videos.',
    icon: Icons.movie_creation_rounded,
    tone: 0,
    status: StudioStatus.preview,
    capabilities: [
      'Edit clips, photos and music on your phone: trim, split, reorder, transitions, filters',
      'Synced lyrics and 19 animated templates',
      'Export MP4 and save it to your Library or your phone',
      'Coming later: generating scenes from a prompt',
    ],
    engineNote: 'The editor (LYRICS Studio) runs entirely on your phone, so editing and export are free. Generating video '
        'from a prompt needs a GPU video model that is paid per use, so it comes later and will always show its price first.',
    route: '/video-studio',
  ),
  Studio(
    id: 'music',
    name: 'Music Studio',
    shortName: 'Music',
    tagline: 'Create songs, beats and audio.',
    icon: Icons.music_note_rounded,
    tone: 2,
    status: StudioStatus.preview,
    capabilities: [
      'Release Kit: lyrics, release copy (captions, hashtags, bio, pitch) and a lyric video plan from one idea',
      'Edit the lyrics later and ARO updates the rest to match',
      'Send the lyrics to the Video Studio for the lyric video',
      'Coming later: producing the music and vocals',
    ],
    engineNote: 'The Release Kit runs on ARO 1.5 and is free. Producing the music needs a music engine (a music API or an open '
        'model on a GPU) that is paid per song, so it comes later and will always show its price first.',
    route: '/music-studio',
  ),
  Studio(
    id: '3d',
    name: '3D Studio',
    shortName: '3D',
    tagline: 'Generate and edit 3D models.',
    icon: Icons.view_in_ar_rounded,
    tone: 3,
    status: StudioStatus.preview,
    capabilities: [
      'A game-ready 3D model from one photo: GLB with detail levels and collision',
      'Real sizes fix the proportions; ARO checks every model and says what to look at',
      'Turn and zoom it in the app, download the GLB, keep it in your Library',
      'Coming later: separate wheels, better textures, more export formats',
    ],
    engineNote: "ARO 3D 1.0: built on open models (TripoSG) plus ARO's game-ready pipeline. It runs on a GPU, so each model costs "
        'credits, shown before you start. Not available in the EU, the UK or South Korea.',
    route: '/3d-studio',
  ),
  Studio(
    id: 'image',
    name: 'Image Studio',
    shortName: 'Image',
    tagline: 'Create and edit images.',
    icon: Icons.image_rounded,
    tone: 4,
    status: StudioStatus.preview,
    capabilities: [
      'Pictures from a description in any language: art, posters, logos for your business, thumbnails',
      'Edit your own photos: remove a background, change the style, combine up to 4 photos',
      'Up to 4 takes at a time, in square, portrait, landscape, wide or tall shapes',
      'Every image is checked, watermarked and labelled as AI-generated',
    ],
    engineNote: 'ARO Image 1.0: built on FLUX.2 [klein] 4B (Black Forest Labs, Apache-2.0). It runs on a GPU, so each image '
        'costs credits, shown before you start.',
    route: '/image-studio',
  ),
  Studio(
    id: 'code',
    name: 'Code Studio',
    shortName: 'Code',
    tagline: 'Build, debug and deploy applications.',
    icon: Icons.code_rounded,
    tone: 1,
    status: StudioStatus.available,
    capabilities: [
      'ARO Code works inside your GitHub repositories',
      'Plans, edits, runs tests and opens pull requests',
      'Asks before risky steps; every task is kept in History',
      'On GitHub: write @aro in an issue or pull request (Settings → ARO on GitHub)',
    ],
    engineNote: 'Powered by ARO 1.5 · Code. Available now.',
    route: '/code',
  ),
  Studio(
    id: 'electronics',
    name: 'Electronics Studio',
    shortName: 'Electronics',
    tagline: 'Design circuits and chips, tested with real tools.',
    icon: Icons.memory_rounded,
    tone: 3,
    status: StudioStatus.preview,
    capabilities: [
      'Circuits simulated with part tolerances, heat and the load on every part',
      'Digital chips simulated twice, turned into gates, with rules proven for every input',
      'Speed on a real FPGA type',
      'A report with every check, exported as PDF or Word',
    ],
    engineNote: 'Tested in software, never built: have an engineer review a design before you make it. No board layouts, VHDL or '
        'factory files yet.',
    route: '/electronics-studio',
  ),
  Studio(
    id: 'voice',
    name: 'Voice Studio',
    shortName: 'Voice',
    tagline: 'Generate voices and transcribe audio.',
    icon: Icons.mic_rounded,
    tone: 2,
    status: StudioStatus.comingSoon,
    capabilities: ['Natural narration from text', 'Transcripts from recordings', 'Your own voice, only with your consent'],
    engineNote: 'Planned engines: Kokoro (speech) and Whisper (transcription). Low cost per minute, still paid per use.',
  ),
  Studio(
    id: 'research',
    name: 'Research Studio',
    shortName: 'Research',
    tagline: 'Analyze, research and write.',
    icon: Icons.layers_rounded,
    tone: 0,
    status: StudioStatus.available,
    capabilities: [
      'Answers from live web results with sources',
      'ARO Verified: key claims checked, with an honest confidence',
      'Can answer only from your own documents (Knowledge Base)',
      'Deep reports written in the background, exported as PDF or Word',
    ],
    engineNote: 'Powered by ARO 1.5 · Research, web search and ARO Verified. Available now.',
    route: '/research-studio',
  ),
];

Studio? studioById(String id) {
  for (final s in studios) {
    if (s.id == id) return s;
  }
  return null;
}
