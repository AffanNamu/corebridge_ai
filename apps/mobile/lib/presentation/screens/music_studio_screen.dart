import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/providers/library_providers.dart';
import '../../core/studios/studio_catalog.dart';
import '../../core/theme/app_theme.dart';
import '../widgets/aro_ui.dart';
import '../widgets/plan_card.dart';
import '../widgets/shell_menu_button.dart';
import '../../core/providers/studio_prefill_provider.dart';
import 'ask_aro_screen.dart';

/// Music Studio (preview): the Release Kit. From one idea, ARO writes the lyrics, then the release copy and a plan
/// for the lyric video and clips from those lyrics, all in a new project. Producing the music comes later.
class MusicStudioScreen extends ConsumerStatefulWidget {
  const MusicStudioScreen({super.key});

  static const styles = ['Afrobeats', 'Amapiano', 'Hip-hop', 'R&B', 'Pop', 'Gospel', 'Highlife', 'Nasheed (voice only)', 'Reggae', 'Rock'];
  static const languages = ['English', 'Hausa', 'Yoruba', 'Igbo', 'Swahili', 'Arabic', 'French', 'Spanish', 'Portuguese', 'Hindi'];

  @override
  ConsumerState<MusicStudioScreen> createState() => _MusicStudioScreenState();
}

class _MusicStudioScreenState extends ConsumerState<MusicStudioScreen> {
  // What the user already asked for in the chat (docs/STUDIO_HINTS.md).
  late final _idea = TextEditingController(text: takeStudioPrefill(ref));
  String? _style;
  final _languages = <String>['English'];
  bool _starting = false;
  String? _planId;
  String? _projectId;

  @override
  void dispose() {
    _idea.dispose();
    super.dispose();
  }

  Future<void> _start() async {
    if (_idea.text.trim().length < 5) {
      ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Describe the song in a few words.')));
      return;
    }
    setState(() => _starting = true);
    try {
      final out = await ref.read(jobsClientProvider).submitReleaseKit(idea: _idea.text.trim(), style: _style, languages: _languages);
      ref.invalidate(projectsProvider);
      if (mounted) {
        setState(() {
          _planId = out.plan.id;
          _projectId = out.projectId;
        });
      }
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(e.toString().replaceFirst(RegExp(r'^\w+Exception: '), ''))));
    } finally {
      if (mounted) setState(() => _starting = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final studio = studioById('music')!;
    return Scaffold(
      appBar: AppBar(leading: shellMenuButton(context), 
        backgroundColor: Colors.transparent,
        title: Row(mainAxisSize: MainAxisSize.min, children: [StudioIcon(studio: studio, size: 24), const SizedBox(width: 10), const Flexible(child: Text('Music Studio', overflow: TextOverflow.ellipsis))]),
        actions: const [AskAroButton(place: 'music')],
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 4, 20, 32),
        children: [
          GlassCard(
            tint: studio.colors,
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Row(children: [
                  Expanded(child: Text('Release Kit', style: TextStyle(color: AppColors.textPrimary, fontSize: 18, fontWeight: FontWeight.w700))),
                  const StatusBadge(status: StudioStatus.available, label: 'Free'),
                ]),
                const SizedBox(height: 4),
                Text(
                  'From one idea: the lyrics, then the release copy (captions for TikTok, Reels, WhatsApp and X, hashtags, bio, '
                  'press pitch) and a plan for the lyric video and three short clips, all written from those lyrics and kept '
                  'together in a new project.',
                  style: TextStyle(color: AppColors.textSecondary, fontSize: 13, height: 1.35),
                ),
                const SizedBox(height: 12),
                TextField(
                  controller: _idea,
                  minLines: 2,
                  maxLines: 5,
                  maxLength: 1500,
                  decoration: const InputDecoration(hintText: 'What is the song about? e.g. "Sunrise over Kano, hope after a hard year"'),
                ),
                Text('Style', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
                const SizedBox(height: 6),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    for (final s in MusicStudioScreen.styles)
                      ChoiceChip(label: Text(s), selected: _style == s, onSelected: (on) => setState(() => _style = on ? s : null)),
                  ],
                ),
                const SizedBox(height: 12),
                Text('Languages (the first is the lyrics; the others get captions too)',
                    style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
                const SizedBox(height: 6),
                Wrap(
                  spacing: 6,
                  runSpacing: 6,
                  children: [
                    for (final l in MusicStudioScreen.languages)
                      FilterChip(
                        label: Text(_languages.contains(l) ? '${_languages.indexOf(l) + 1}. $l' : l),
                        selected: _languages.contains(l),
                        onSelected: (on) => setState(() {
                          if (on && _languages.length < 5) {
                            _languages.add(l);
                          } else if (!on) {
                            _languages.remove(l);
                          }
                        }),
                      ),
                  ],
                ),
                const SizedBox(height: 12),
                Align(
                  alignment: Alignment.centerRight,
                  child: FilledButton.icon(
                    onPressed: _starting ? null : _start,
                    icon: _starting ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.auto_awesome_rounded),
                    label: const Text('Make my Release Kit'),
                  ),
                ),
                if (_planId != null) PlanCard(key: ValueKey(_planId), planId: _planId!),
                if (_projectId != null)
                  Align(
                    alignment: Alignment.centerRight,
                    child: TextButton.icon(
                      onPressed: () => context.push('/projects/$_projectId'),
                      icon: const Icon(Icons.folder_open_rounded, size: 18),
                      label: const Text('Open the project'),
                    ),
                  ),
              ],
            ),
          ),
          const SizedBox(height: 16),
          GlassCard(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('How it fits together', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
                const SizedBox(height: 6),
                for (final line in const [
                  'Open the lyrics in your project and tap "Make lyric video" to make it in the Video Studio.',
                  'Change the lyrics (Edit), and ARO offers to update the release copy and video plan to match.',
                  'Producing the music and vocals, and cover art, are coming soon.',
                ])
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 3),
                    child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      Text('•  ', style: TextStyle(color: AppColors.textMuted)),
                      Expanded(child: Text(line, style: TextStyle(color: AppColors.textSecondary, fontSize: 13))),
                    ]),
                  ),
              ],
            ),
          ),
        ],
      ),
    );
  }
}
