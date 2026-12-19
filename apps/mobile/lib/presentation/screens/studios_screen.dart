import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/providers/conversation_provider.dart';
import '../../core/providers/selected_model_provider.dart';
import '../../core/studios/studio_catalog.dart';
import '../../core/theme/app_theme.dart';
import '../shell/app_shell.dart';
import '../widgets/aro_ui.dart';
import '../widgets/geo_mesh_background.dart';
import '../widgets/shell_menu_button.dart';

/// Studios hub (docs/ARO_PLATFORM_PLAN.md step 1.4): every Studio with an honest status.
class StudiosScreen extends ConsumerWidget {
  const StudiosScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return Scaffold(
      body: Stack(
        children: [
          const Positioned.fill(child: GeoMeshBackground()),
          Column(
            children: [
              const AroTopBar(),
              Expanded(child: StudiosGrid(onOpen: (s) => openStudio(context, ref, s))),
            ],
          ),
        ],
      ),
    );
  }
}

/// The grid of Studio cards (separate so it can be tested without Firebase).
class StudiosGrid extends StatelessWidget {
  final void Function(Studio studio) onOpen;
  const StudiosGrid({super.key, required this.onOpen});

  @override
  Widget build(BuildContext context) {
    final width = MediaQuery.of(context).size.width;
    final columns = width >= 1300 ? 4 : width >= 700 ? 3 : 2;
    return CustomScrollView(
      slivers: [
        SliverPadding(
          padding: const EdgeInsets.fromLTRB(20, 12, 20, 16),
          sliver: SliverToBoxAdapter(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text('Studios', style: Theme.of(context).textTheme.headlineLarge),
                const SizedBox(height: 6),
                Text('Specialized AI workspaces for creation, production and development.', style: Theme.of(context).textTheme.bodyMedium),
              ],
            ),
          ),
        ),
        SliverPadding(
          padding: const EdgeInsets.fromLTRB(20, 0, 20, 32),
          sliver: SliverGrid.count(
            crossAxisCount: columns,
            mainAxisSpacing: 14,
            crossAxisSpacing: 14,
            childAspectRatio: 0.86,
            children: [for (final s in studios) StudioCard(studio: s, onTap: () => onOpen(s))],
          ),
        ),
      ],
    );
  }
}

class StudioCard extends StatelessWidget {
  final Studio studio;
  final VoidCallback onTap;
  const StudioCard({super.key, required this.studio, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return GlassCard(
      tint: studio.colors,
      onTap: onTap,
      padding: const EdgeInsets.all(14),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Align(alignment: Alignment.topRight, child: StatusBadge(status: studio.status, label: studio.statusLabel)),
          Expanded(child: Center(child: StudioIcon(studio: studio, size: 56))),
          Text(studio.name, style: TextStyle(color: AppColors.textPrimary, fontSize: 17, fontWeight: FontWeight.w700)),
          const SizedBox(height: 4),
          Row(
            crossAxisAlignment: CrossAxisAlignment.end,
            children: [
              Expanded(
                child: Text(studio.tagline, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textSecondary, fontSize: 12.5)),
              ),
              Icon(Icons.arrow_forward_rounded, size: 18, color: AppColors.textSecondary),
            ],
          ),
        ],
      ),
    );
  }
}

/// A Studio's page: what it does, what powers it, and an honest status.
class StudioDetailScreen extends ConsumerWidget {
  final String studioId;
  const StudioDetailScreen({super.key, required this.studioId});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final studio = studioById(studioId);
    if (studio == null) {
      return Scaffold(appBar: AppBar(leading: shellMenuButton(context)), body: const Center(child: Text('That Studio does not exist.')));
    }
    return StudioDetailView(
      studio: studio,
      onAskAro: () {
        ref.read(activeConversationIdProvider.notifier).state = null;
        // Sent as the first message of a new chat.
        ref.read(draftMessageProvider.notifier).state = studio.isLive
            ? 'I want to work in the ${studio.name}. What can you do for me here?'
            : 'I want to make something for the ${studio.name}. Help me plan it step by step: ask me what you need to know.';
        context.go('/chat');
      },
      onOpen: studio.isLive ? () => openStudio(context, ref, studio) : null,
    );
  }
}

class StudioDetailView extends StatelessWidget {
  final Studio studio;
  final VoidCallback onAskAro;
  final VoidCallback? onOpen;
  const StudioDetailView({super.key, required this.studio, required this.onAskAro, this.onOpen});

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(leading: shellMenuButton(context), 
        backgroundColor: Colors.transparent,
        title: Row(mainAxisSize: MainAxisSize.min, children: [StudioIcon(studio: studio, size: 24), const SizedBox(width: 10), Flexible(child: Text(studio.name, overflow: TextOverflow.ellipsis))]),
      ),
      body: ListView(
        padding: const EdgeInsets.fromLTRB(20, 8, 20, 32),
        children: [
          GlassCard(
            tint: studio.colors,
            padding: const EdgeInsets.all(24),
            child: Column(
              children: [
                StudioIcon(studio: studio, size: 72),
                const SizedBox(height: 14),
                Text(studio.tagline, textAlign: TextAlign.center, style: TextStyle(color: AppColors.textPrimary, fontSize: 16)),
                const SizedBox(height: 10),
                StatusBadge(status: studio.status, label: studio.statusLabel),
              ],
            ),
          ),
          const SizedBox(height: 20),
          Text(studio.isLive ? 'What you can do' : 'What it will do', style: Theme.of(context).textTheme.titleLarge),
          const SizedBox(height: 8),
          for (final c in studio.capabilities)
            Padding(
              padding: const EdgeInsets.symmetric(vertical: 5),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Icon(studio.isLive ? Icons.check_circle_rounded : Icons.radio_button_unchecked_rounded,
                      size: 18, color: studio.isLive ? AppColors.success : AppColors.textMuted),
                  const SizedBox(width: 10),
                  Expanded(child: Text(c, style: TextStyle(color: AppColors.textSecondary, fontSize: 14))),
                ],
              ),
            ),
          const SizedBox(height: 16),
          GlassCard(
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Icon(Icons.info_outline_rounded, color: AppColors.accentText, size: 20),
                const SizedBox(width: 10),
                Expanded(child: Text(studio.engineNote, style: TextStyle(color: AppColors.textSecondary, fontSize: 13.5, height: 1.4))),
              ],
            ),
          ),
          const SizedBox(height: 24),
          if (onOpen != null) ...[
            GradientButton(label: 'Open ${studio.name}', onPressed: onOpen),
            const SizedBox(height: 12),
          ],
          OutlinedButton.icon(
            onPressed: onAskAro,
            icon: Icon(Icons.auto_awesome_rounded, color: AppColors.accentText),
            label: Text(studio.isLive ? 'Ask ARO AI in chat' : 'Plan it with ARO AI in chat for now',
                style: TextStyle(color: AppColors.textPrimary)),
            style: OutlinedButton.styleFrom(
              minimumSize: const Size.fromHeight(52),
              side: BorderSide(color: AppColors.border),
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(28)),
            ),
          ),
        ],
      ),
    );
  }
}
