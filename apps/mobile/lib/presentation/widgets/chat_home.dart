import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/di/providers.dart';
import '../../core/studios/studio_catalog.dart';
import '../../core/theme/app_theme.dart';
import '../../core/providers/library_providers.dart';
import '../../domain/entities/aro_asset.dart';
import 'aro_ui.dart';

/// The new-chat screen: "Hi <name> 👋 — What would you like to create today?",
/// one tile per Studio and the latest projects.
class ChatHomeView extends StatelessWidget {
  final String name;
  final void Function(Studio studio) onStudio;
  final VoidCallback onMore;
  final Widget? recentProjects;

  const ChatHomeView({super.key, required this.name, required this.onStudio, required this.onMore, this.recentProjects});

  @override
  Widget build(BuildContext context) {
    return Center(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 8, 20, 16),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 560),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              Text('Hi $name 👋', textAlign: TextAlign.center, style: Theme.of(context).textTheme.headlineMedium),
              const SizedBox(height: 6),
              Text('What would you like to create today?', textAlign: TextAlign.center, style: Theme.of(context).textTheme.bodyLarge?.copyWith(color: AppColors.textSecondary)),
              const SizedBox(height: 20),
              GridView.count(
                crossAxisCount: 4,
                shrinkWrap: true,
                physics: const NeverScrollableScrollPhysics(),
                mainAxisSpacing: 10,
                crossAxisSpacing: 10,
                childAspectRatio: 0.95,
                children: [
                  for (final s in studios)
                    StudioQuickTile(label: s.shortName, icon: StudioIcon(studio: s, size: 26), colors: s.colors, onTap: () => onStudio(s)),
                  StudioQuickTile(
                    label: 'More',
                    icon: const Icon(Icons.grid_view_rounded, size: 26, color: AppColors.textSecondary),
                    colors: const [AppColors.border, AppColors.surface],
                    onTap: onMore,
                  ),
                ],
              ),
              if (recentProjects != null) ...[const SizedBox(height: 18), recentProjects!],
            ],
          ),
        ),
      ),
    );
  }
}

/// ChatHomeView wired to the signed-in user, the Studios and their projects.
class ChatHome extends ConsumerWidget {
  const ChatHome({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final firebase = ref.watch(firebaseServiceProvider);
    final user = firebase.auth.currentUser;
    final email = user?.email ?? '';
    final display = (user?.displayName ?? '').trim();
    final name = display.isNotEmpty ? display.split(' ').first : (email.contains('@') ? email.split('@').first : 'there');
    final projects = ref.watch(projectsProvider).valueOrNull ?? const <AroProject>[];
    return ChatHomeView(
      name: name,
      onStudio: (s) => openStudio(context, ref, s),
      onMore: () => context.go('/studios'),
      recentProjects: RecentProjectsCard(
        projects: projects,
        onViewAll: () => context.go('/projects'),
        onOpen: (p) => context.push('/projects/${p.id}', extra: p),
      ),
    );
  }
}

class RecentProjectsCard extends StatelessWidget {
  final List<AroProject> projects;
  final VoidCallback onViewAll;
  final void Function(AroProject project) onOpen;
  const RecentProjectsCard({super.key, required this.projects, required this.onViewAll, required this.onOpen});

  @override
  Widget build(BuildContext context) {
    if (projects.isEmpty) return const SizedBox.shrink();
    final recent = [...projects]..sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
    return GlassCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Text('Recent Projects', style: Theme.of(context).textTheme.titleLarge),
              const Spacer(),
              TextButton(onPressed: onViewAll, child: const Text('View All', style: TextStyle(color: AppColors.accentViolet))),
            ],
          ),
          for (final p in recent.take(2))
            ListTile(
              contentPadding: EdgeInsets.zero,
              dense: true,
              leading: Container(
                width: 40,
                height: 40,
                decoration: BoxDecoration(gradient: AppColors.brandGradient, borderRadius: BorderRadius.circular(AppRadii.sm)),
                child: const Icon(Icons.folder_rounded, color: Colors.white, size: 20),
              ),
              title: Text(p.name, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
              subtitle: Text(
                  ['${p.assetCount} asset${p.assetCount == 1 ? '' : 's'}', if (p.description.isNotEmpty) p.description].join(' · '),
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(color: AppColors.textMuted)),
              onTap: () => onOpen(p),
            ),
        ],
      ),
    );
  }
}
