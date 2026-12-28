import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/l10n/ui.dart';
import '../../core/providers/conversation_provider.dart';
import '../../core/providers/selected_model_provider.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/agent_session.dart';
import 'studio_card.dart';

/// The timeline item for a "studio" event: ARO Code or the Workspace found work another Studio makes, and wrote the whole
/// request for it (supabase/functions/_shared/handover.ts). Null when this app doesn't know the Studio.
AgentTimelineItem? handoverItem(Map<String, dynamic> data, DateTime at) {
  final studio = data['studio'], label = data['label'], task = data['task'];
  if (label is! String || task is! String || task.trim().isEmpty) return null;
  if (studio != 'chat' && StudioHint.fromMap(data) == null) return null;
  return AgentTimelineItem(kind: 'studio', text: label, detail: studio as String, output: task, at: at);
}

/// The request, whole, and one button that takes it there. Nothing starts before the tap.
class HandoverCard extends ConsumerWidget {
  final AgentTimelineItem item;
  const HandoverCard({super.key, required this.item});

  void _open(BuildContext context, WidgetRef ref) {
    final task = item.output ?? '';
    if (item.detail == 'chat') {
      ref.read(activeConversationIdProvider.notifier).state = null;
      ref.read(draftMessageProvider.notifier).state = task;
      context.push('/chat');
      return;
    }
    final hint = StudioHint.fromMap({'studio': item.detail, 'label': item.text, 'task': task});
    if (hint != null) openStudioFromChat(context, ref, hint);
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) => Container(
        key: const ValueKey('handover-card'),
        margin: const EdgeInsets.symmetric(vertical: 6),
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: AppColors.surface,
          borderRadius: BorderRadius.circular(AppRadii.lg),
          border: Border.all(color: AppColors.accentText.withValues(alpha: 0.45)),
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Text('ARO wrote this request for you', style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
          const SizedBox(height: 6),
          // Long requests scroll: all of it can be read before it goes.
          ConstrainedBox(
            constraints: const BoxConstraints(maxHeight: 220),
            child: SingleChildScrollView(child: PlainText(item.output ?? '', style: TextStyle(color: AppColors.textPrimary, height: 1.4))),
          ),
          const SizedBox(height: 12),
          FilledButton.icon(
            key: const ValueKey('handover-open'),
            onPressed: () => _open(context, ref),
            icon: const Icon(Icons.arrow_forward_rounded, size: 18),
            label: Text(item.text),
          ),
        ]),
      );
}
