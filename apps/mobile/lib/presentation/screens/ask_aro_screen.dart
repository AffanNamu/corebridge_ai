import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/l10n/ui.dart';
import '../../core/providers/conversation_provider.dart';
import '../../core/providers/discussion_provider.dart';
import '../../core/services/haptics.dart';
import '../../core/theme/app_theme.dart';
import 'chat_screen.dart';

/// "Ask ARO" on a Studio's page: any question, on any subject, without leaving the Studio (docs/SHARED_INTELLIGENCE.md).
/// The chat opens over the page, so the work there is untouched; ARO is told which Studio it was asked from.
class AskAroButton extends ConsumerWidget {
  /// The Studio's id in the server's `_shared/handover.ts`.
  final String place;
  const AskAroButton({super.key, required this.place});

  @override
  Widget build(BuildContext context, WidgetRef ref) => IconButton(
        key: const ValueKey('ask-aro'),
        tooltip: tr('Ask ARO'),
        icon: Icon(Icons.forum_outlined, color: AppColors.accentText),
        onPressed: () {
          Haptics.tap();
          askAro(context, ref, place);
        },
      );
}

/// Opens a new chat over the page, and gives the chat that was open before back when the user returns.
Future<void> askAro(BuildContext context, WidgetRef ref, String place) async {
  final conversation = ref.read(activeConversationIdProvider.notifier), discussion = ref.read(activeDiscussionProvider.notifier);
  final before = conversation.state, discussed = discussion.state;
  conversation.state = null;
  discussion.state = null;
  await context.push('/ask?from=$place');
  if (!conversation.mounted) return;
  conversation.state = before;
  discussion.state = discussed;
}

class AskAroScreen extends StatelessWidget {
  final String place;
  const AskAroScreen({super.key, required this.place});

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(backgroundColor: Colors.transparent, title: const Text('Ask ARO')),
        body: ChatScreen(place: place),
      );
}
