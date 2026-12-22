import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../core/l10n/ui.dart';
import '../../core/providers/selected_model_provider.dart';
import '../../core/theme/app_theme.dart';

class ModelPickerChip extends ConsumerWidget {
  /// Chat modes (Brainstorm, Teach me, Short answers) apply to chat only, not ARO Code.
  final bool showChatMode;
  const ModelPickerChip({super.key, this.showChatMode = true});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final selected = ref.watch(selectedModelProvider);
    final connected = ref.watch(connectedProvidersProvider);
    final thinkingEnabled = ref.watch(thinkingModeEnabledProvider);
    final webEnabled = ref.watch(webSearchEnabledProvider);
    final docsOnly = ref.watch(knowledgeOnlyProvider);
    final verify = ref.watch(verifyAnswersProvider);

    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        PopupMenuButton<AiModelOption>(
          initialValue: selected,
          onSelected: (option) => ref.read(selectedModelProvider.notifier).state = option,
          color: AppColors.surfaceRaised,
          offset: const Offset(0, -8),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.md)),
          itemBuilder: (context) => pickerModels(connected, selected)
              .map((option) => PopupMenuItem(
                    value: option,
                    child: Row(
                      children: [
                        Text(option.label),
                        if (option.supportsThinking) ...[
                          const SizedBox(width: 6),
                          Icon(Icons.psychology_outlined, size: 14, color: AppColors.accentText),
                        ],
                      ],
                    ),
                  ))
              .toList(),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text(
                selected.label,
                style: TextStyle(color: AppColors.textSecondary, fontSize: 13, fontWeight: FontWeight.w500),
              ),
              const SizedBox(width: 2),
              Icon(Icons.keyboard_arrow_down_rounded, size: 16, color: AppColors.textMuted),
            ],
          ),
        ),
        if (selected.supportsThinking) ...[
          const SizedBox(width: 6),
          InkWell(
            borderRadius: BorderRadius.circular(14),
            onTap: () => ref.read(thinkingModeEnabledProvider.notifier).state = !thinkingEnabled,
            child: Container(
              padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
              decoration: BoxDecoration(
                color: thinkingEnabled ? AppColors.accent.withValues(alpha: 0.15) : Colors.transparent,
                borderRadius: BorderRadius.circular(14),
              ),
              child: Row(
                mainAxisSize: MainAxisSize.min,
                children: [
                  Icon(Icons.psychology_outlined, size: 14, color: thinkingEnabled ? AppColors.accentText : AppColors.textMuted),
                  const SizedBox(width: 4),
                  Text(
                    'Thinking',
                    style: TextStyle(
                      fontSize: 12,
                      color: thinkingEnabled ? AppColors.accentText : AppColors.textMuted,
                      fontWeight: thinkingEnabled ? FontWeight.w600 : FontWeight.w400,
                    ),
                  ),
                ],
              ),
            ),
          ),
        ],
        const SizedBox(width: 6),
        _ToggleChip(
          icon: Icons.travel_explore_outlined,
          label: 'Web',
          enabled: webEnabled,
          tooltip: tr('Search the web and answer from what is online'),
          onTap: () => ref.read(webSearchEnabledProvider.notifier).state = !webEnabled,
        ),
        const SizedBox(width: 6),
        _ToggleChip(
          icon: Icons.menu_book_outlined,
          label: 'Docs only',
          enabled: docsOnly,
          tooltip: tr('Answer only from your Knowledge Base documents, with citations'),
          onTap: () => ref.read(knowledgeOnlyProvider.notifier).state = !docsOnly,
        ),
        const SizedBox(width: 6),
        _ToggleChip(
          icon: Icons.verified_outlined,
          label: 'Verify',
          enabled: verify,
          tooltip: tr('Fact-check the answer against sources and show how confident ARO is'),
          onTap: () => ref.read(verifyAnswersProvider.notifier).state = !verify,
        ),
        if (showChatMode) ...[
          const SizedBox(width: 6),
          const _ChatModeChip(),
        ],
      ],
    );
  }
}

/// One tap to change how ARO answers: Brainstorm, Teach me or Short answers (or Normal).
class _ChatModeChip extends ConsumerWidget {
  const _ChatModeChip();

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final mode = ref.watch(chatModeProvider);
    final active = mode != null && chatModes.containsKey(mode);
    final color = active ? AppColors.accentText : AppColors.textMuted;
    return PopupMenuButton<String>(
      tooltip: tr('How ARO answers'),
      color: AppColors.surfaceRaised,
      offset: const Offset(0, -8),
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.md)),
      onSelected: (v) => ref.read(chatModeProvider.notifier).state = v == 'normal' ? null : v,
      itemBuilder: (context) => [
        PopupMenuItem(value: 'normal', child: _modeRow('Normal', 'ARO decides how much to say', !active)),
        for (final e in chatModes.entries) PopupMenuItem(value: e.key, child: _modeRow(e.value.$1, e.value.$2, mode == e.key)),
      ],
      child: Container(
        padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
        decoration: BoxDecoration(
          color: active ? AppColors.accent.withValues(alpha: 0.15) : Colors.transparent,
          borderRadius: BorderRadius.circular(14),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Icon(Icons.tune_rounded, size: 14, color: color),
            const SizedBox(width: 4),
            Text(active ? chatModes[mode]!.$1 : 'Mode',
                style: TextStyle(fontSize: 12, color: color, fontWeight: active ? FontWeight.w600 : FontWeight.w400)),
          ],
        ),
      ),
    );
  }

  static Widget _modeRow(String title, String subtitle, bool selected) => Row(
        children: [
          Icon(selected ? Icons.radio_button_checked : Icons.radio_button_unchecked, size: 18, color: selected ? AppColors.accentText : AppColors.textMuted),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              mainAxisSize: MainAxisSize.min,
              children: [
                Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
                Text(subtitle, style: TextStyle(fontSize: 12, color: AppColors.textMuted)),
              ],
            ),
          ),
        ],
      );
}

class _ToggleChip extends StatelessWidget {
  final IconData icon;
  final String label;
  final bool enabled;
  final String tooltip;
  final VoidCallback onTap;

  const _ToggleChip({required this.icon, required this.label, required this.enabled, required this.tooltip, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final color = enabled ? AppColors.accentText : AppColors.textMuted;
    return Tooltip(
      message: tooltip,
      child: InkWell(
        borderRadius: BorderRadius.circular(14),
        onTap: onTap,
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
          decoration: BoxDecoration(
            color: enabled ? AppColors.accent.withValues(alpha: 0.15) : Colors.transparent,
            borderRadius: BorderRadius.circular(14),
          ),
          child: Row(
            mainAxisSize: MainAxisSize.min,
            children: [
              Icon(icon, size: 14, color: color),
              const SizedBox(width: 4),
              Text(label, style: TextStyle(fontSize: 12, color: color, fontWeight: enabled ? FontWeight.w600 : FontWeight.w400)),
            ],
          ),
        ),
      ),
    );
  }
}
