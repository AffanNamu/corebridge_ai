import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/providers/conversation_provider.dart';
import '../../core/theme/app_theme.dart';
import '../shell/app_shell.dart';

/// Top bar for chat screens: menu, the ARO AI logo, "new chat" and the account.
/// The model picker sits next to the composer (ModelPickerChip).
class ModelSelectorBar extends ConsumerWidget {
  const ModelSelectorBar({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return AroTopBar(
      action: IconButton(
        icon: const Icon(Icons.edit_square, color: AppColors.textPrimary),
        tooltip: 'New chat',
        onPressed: () {
          ref.read(activeConversationIdProvider.notifier).state = null;
          context.go('/chat');
        },
      ),
    );
  }
}
