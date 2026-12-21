import 'package:flutter/material.dart';

import '../../core/theme/app_theme.dart';

/// Messages the user sent while ARO was still working, numbered in the order ARO will take them
/// (docs/MESSAGE_QUEUE.md). The next one starts by itself when the work is finished; when ARO stopped, failed or
/// waits for an answer they keep waiting, and [onSendNext] shows a button to go on.
class MessageQueueView extends StatelessWidget {
  final List<String> messages;
  final ValueChanged<int> onRemove;

  /// Sends the first one now. Null while ARO is working.
  final VoidCallback? onSendNext;

  const MessageQueueView({super.key, required this.messages, required this.onRemove, this.onSendNext});

  @override
  Widget build(BuildContext context) {
    if (messages.isEmpty) return const SizedBox.shrink();
    return Container(
      key: const ValueKey('message-queue'),
      margin: const EdgeInsets.only(top: 6, bottom: 6),
      padding: const EdgeInsets.fromLTRB(12, 8, 4, 6),
      decoration: BoxDecoration(
        color: AppColors.surfaceRaised,
        borderRadius: BorderRadius.circular(AppRadii.md),
        border: Border.all(color: AppColors.border),
      ),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
        Wrap(crossAxisAlignment: WrapCrossAlignment.center, spacing: 8, children: [
          Icon(Icons.schedule_rounded, size: 16, color: AppColors.accentText),
          Text('Waiting · ${messages.length}', style: TextStyle(color: AppColors.textPrimary, fontSize: 13, fontWeight: FontWeight.w700)),
          if (onSendNext == null)
            Text('ARO takes them in this order', style: TextStyle(color: AppColors.textMuted, fontSize: 12))
          else
            TextButton(
              key: const ValueKey('queue-send-next'),
              onPressed: onSendNext,
              style: TextButton.styleFrom(visualDensity: VisualDensity.compact),
              child: const Text('Send next now'),
            ),
        ]),
        // About three and a half rows, so a long list shows that it scrolls.
        ConstrainedBox(
          constraints: const BoxConstraints(maxHeight: 132),
          child: ListView.builder(
            shrinkWrap: true,
            padding: EdgeInsets.zero,
            itemCount: messages.length,
            itemBuilder: (_, i) => Row(children: [
              Container(
                width: 22,
                height: 22,
                alignment: Alignment.center,
                decoration: BoxDecoration(color: AppColors.accentText.withValues(alpha: 0.14), shape: BoxShape.circle),
                child: Text('${i + 1}', style: TextStyle(color: AppColors.accentText, fontSize: 11, fontWeight: FontWeight.w700)),
              ),
              const SizedBox(width: 10),
              Expanded(
                child: Text(messages[i].replaceAll('\n', ' '),
                    maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textPrimary, fontSize: 13)),
              ),
              IconButton(
                icon: Icon(Icons.close_rounded, size: 18, color: AppColors.textMuted),
                tooltip: 'Remove message ${i + 1}',
                visualDensity: VisualDensity.compact,
                onPressed: () => onRemove(i),
              ),
            ]),
          ),
        ),
      ]),
    );
  }
}
