import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/services/haptics.dart';
import '../../core/theme/app_theme.dart';
import 'glass.dart';

/// The new-chat screen: a greeting and a few places to begin. Everything can start from the message box; the entries are for people who know
/// where they want to go, and "Studios" in the bar has the rest.
class ChatHomeView extends StatelessWidget {
  final String name;

  /// Opens one of [entries]; without it (a preview) they do nothing.
  final ValueChanged<String>? onOpen;
  const ChatHomeView({super.key, required this.name, this.onOpen});

  static const entries = [
    ('/image-studio', Icons.image_outlined, 'Create a picture'),
    ('/video-studio', Icons.movie_creation_outlined, 'Make a video'),
    ('/code', Icons.code_rounded, 'Build with code'),
    ('/research-studio', Icons.travel_explore_rounded, 'Research a topic'),
  ];

  @override
  Widget build(BuildContext context) {
    Widget entry((String, IconData, String) e) => GlassCard(
          key: ValueKey('start-${e.$1}'),
          padding: const EdgeInsets.fromLTRB(14, 14, 10, 14),
          radius: 20,
          onTap: () {
            Haptics.tap();
            onOpen?.call(e.$1);
          },
          child: Row(children: [
            Icon(e.$2, size: 20, color: AppColors.accentText),
            const SizedBox(width: 10),
            Expanded(child: Text(e.$3, style: TextStyle(color: AppColors.textPrimary, fontSize: 14, fontWeight: FontWeight.w600, height: 1.25))),
          ]),
        );
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 8, 20, 16),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 560),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text('Hi $name', textAlign: TextAlign.center, style: Theme.of(context).textTheme.headlineLarge),
              const SizedBox(height: 8),
              Text('What would you like to create today?',
                  textAlign: TextAlign.center, style: Theme.of(context).textTheme.bodyLarge?.copyWith(color: AppColors.textSecondary)),
              const SizedBox(height: 28),
              for (var i = 0; i < entries.length; i += 2) ...[
                if (i > 0) const SizedBox(height: 10),
                IntrinsicHeight(
                  child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    Expanded(child: entry(entries[i])),
                    const SizedBox(width: 10),
                    Expanded(child: entry(entries[i + 1])),
                  ]),
                ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}

/// ChatHomeView wired to the signed-in user.
class ChatHome extends ConsumerWidget {
  const ChatHome({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final user = ref.watch(firebaseServiceProvider).auth.currentUser;
    final email = user?.email ?? '';
    final display = (user?.displayName ?? '').trim();
    final name = display.isNotEmpty ? display.split(' ').first : (email.contains('@') ? email.split('@').first : 'there');
    return ChatHomeView(name: name, onOpen: (path) => context.push(path));
  }
}
