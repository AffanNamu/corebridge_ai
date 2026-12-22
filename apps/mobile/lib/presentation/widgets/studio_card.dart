import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/providers/studio_prefill_provider.dart';
import '../../core/studios/studio_catalog.dart';
import '../../core/theme/app_theme.dart';
import 'repo_picker.dart';

/// The right Studio for what the user is talking about in the chat, as the server's `meta.studio` says it
/// (supabase/functions/_shared/studio_hint.ts, docs/STUDIO_HINTS.md).
class StudioHint {
  final String studio;
  final String label;

  /// The user's request, when they want something made.
  final String task;

  /// A visual project to continue (ARO Vision).
  final String? visual;

  /// The kind of conversation to rehearse (Live Practice).
  final String? scenario;

  /// An earlier practice to open, and whether its difficult questions start at once.
  final String? session;
  final bool difficult;
  const StudioHint({required this.studio, required this.label, this.task = '', this.visual, this.scenario, this.session, this.difficult = false});

  static String? _id(Object? v) => v is String && RegExp(r'^[0-9a-fA-F-]{36}$').hasMatch(v) ? v : null;

  /// Null when it isn't one this app knows, or that Studio isn't live here.
  static StudioHint? fromMap(Object? raw) {
    if (raw is! Map) return null;
    final id = raw['studio'], label = raw['label'];
    if (id is! String || label is! String || label.isEmpty) return null;
    if (!studios.any((s) => s.id == id && s.isLive && s.route != null)) return null;
    final session = id == 'practice' ? _id(raw['session']) : null;
    return StudioHint(
      studio: id,
      label: label,
      task: raw['task'] is String ? raw['task'] as String : '',
      visual: id == 'vision' ? _id(raw['visual']) : null,
      scenario: id == 'practice' && raw['scenario'] is String ? raw['scenario'] as String : null,
      session: session,
      difficult: session != null && raw['again'] == 'difficult',
    );
  }

  Studio get info => studios.firstWhere((s) => s.id == studio);
}

/// Opens the Studio with the user's request in its box. ARO Code asks which repository first and carries the
/// conversation ([carried]) along.
Future<void> openStudioFromChat(BuildContext context, WidgetRef ref, StudioHint hint, {String? carried}) async {
  if (hint.studio != 'code') {
    ref.read(studioPrefillProvider.notifier).state = hint.task.isEmpty ? null : hint.task;
    context.push(hint.visual == null ? hint.info.route! : '${hint.info.route}?id=${hint.visual}');
    return;
  }
  final pick = await showRepoPicker(context, ref);
  if (pick == null || !context.mounted) return;
  final repo = pick.repo;
  if (repo == null) {
    context.push('/code/workspace/session', extra: hint.task);
  } else {
    context.push('/code/repo', extra: OpenRepoRequest(repo, task: hint.task, carried: carried, carriedFrom: 'chat', isNew: pick.isNew));
  }
}

/// Under ARO's answer: one tap to the Studio made for this work. The user can close it.
class StudioCard extends StatelessWidget {
  final StudioHint hint;
  final VoidCallback onOpen;
  final VoidCallback onDismiss;
  const StudioCard({super.key, required this.hint, required this.onOpen, required this.onDismiss});

  @override
  Widget build(BuildContext context) {
    final s = hint.info;
    final code = hint.studio == 'code';
    return Container(
      key: const ValueKey('studio-card'),
      margin: const EdgeInsets.only(top: 4, bottom: 16),
      padding: const EdgeInsets.fromLTRB(14, 12, 6, 12),
      decoration: BoxDecoration(
        color: AppColors.surface,
        borderRadius: BorderRadius.circular(AppRadii.lg),
        border: Border.all(color: AppColors.accentText.withValues(alpha: 0.45)),
      ),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Icon(s.icon, color: AppColors.accentText, size: 26),
        const SizedBox(width: 12),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(code ? 'ARO Code' : s.name, style: TextStyle(color: AppColors.textPrimary, fontSize: 15, fontWeight: FontWeight.w700)),
            const SizedBox(height: 2),
            Text(code ? 'Where ARO builds, fixes and tests real projects for you.' : hint.session != null ? 'ARO remembers your last practice of this conversation and its feedback.' : s.tagline,
                style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
            const SizedBox(height: 10),
            FilledButton.icon(
              key: const ValueKey('studio-open'),
              onPressed: onOpen,
              icon: const Icon(Icons.arrow_forward_rounded, size: 18),
              label: Text(hint.label),
            ),
          ]),
        ),
        IconButton(
          key: const ValueKey('studio-dismiss'),
          icon: Icon(Icons.close_rounded, size: 18, color: AppColors.textMuted),
          tooltip: 'Not now',
          visualDensity: VisualDensity.compact,
          onPressed: onDismiss,
        ),
      ]),
    );
  }
}
