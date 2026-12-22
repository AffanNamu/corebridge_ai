import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/providers/conversation_provider.dart';
import '../../core/providers/library_providers.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_asset.dart';
import '../../domain/entities/conversation_entity.dart';
import '../widgets/asset_widgets.dart';
import 'projects_screen.dart';
import '../widgets/glass.dart';

/// One project: its assets and its chats.
class ProjectDetailScreen extends ConsumerWidget {
  final String projectId;
  final AroProject? initial;
  const ProjectDetailScreen({super.key, required this.projectId, this.initial});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final projects = ref.watch(projectsProvider);
    final project = projects.valueOrNull?.where((p) => p.id == projectId).firstOrNull ?? initial;
    if (project == null) {
      return Scaffold(
        appBar: AppBar(),
        body: Center(child: projects.isLoading ? const CircularProgressIndicator() : const Text('That project no longer exists.')),
      );
    }
    final filter = (projectId: project.id, kind: null as AssetKind?);
    return DefaultTabController(
      length: 2,
      child: Scaffold(
        appBar: AppBar(
          backgroundColor: Colors.transparent,
          title: PlainText(project.name),
          actions: [
            GlassMoreButton(tooltip: tr('Project menu'), items: [
              GlassMenuItem('Edit', Icons.edit_outlined, () => showProjectDialog(context, ref, project: project)),
              GlassMenuItem('Delete', Icons.delete_outline_rounded, () => _delete(context, ref, project), danger: true),
            ]),
            const SizedBox(width: 12),
          ],
          bottom: TabBar(
            indicatorColor: AppColors.accentText,
            labelColor: AppColors.textPrimary,
            unselectedLabelColor: AppColors.textMuted,
            tabs: const [Tab(text: 'Assets'), Tab(text: 'Chats')],
          ),
        ),
        body: Column(
          children: [
            if (project.description.isNotEmpty)
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 12, 20, 0),
                child: Align(alignment: Alignment.centerLeft, child: PlainText(project.description, style: Theme.of(context).textTheme.bodyMedium)),
              ),
            Expanded(
              child: TabBarView(
                children: [
                  AssetList(
                    assets: ref.watch(assetsProvider(filter)),
                    emptyText: 'No assets in this project yet. Open any item in your Library and choose Move to add it here.',
                    onChanged: () {
                      ref.invalidate(assetsProvider(filter));
                      ref.invalidate(projectsProvider);
                    },
                  ),
                  _ProjectChats(project: project),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }

  Future<void> _delete(BuildContext context, WidgetRef ref, AroProject project) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (c) => AlertDialog(
        title: const Text('Delete project?'),
        content: Text('"${project.name}" will be deleted. Its assets and chats stay in your Library and History.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(c, true), child: Text('Delete', style: TextStyle(color: AppColors.error))),
        ],
      ),
    );
    if (ok != true) return;
    try {
      await ref.read(assetsClientProvider).deleteProject(project.id);
      ref.invalidate(projectsProvider);
      if (context.mounted) context.pop();
    } catch (e) {
      if (context.mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text("Couldn't delete: $e")));
    }
  }
}

/// Chats that belong to the project (old chats point at its former Firestore id).
class _ProjectChats extends ConsumerWidget {
  final AroProject project;
  const _ProjectChats({required this.project});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final ownerId = ref.watch(firebaseServiceProvider).currentUserId;
    if (ownerId == null) return const SizedBox.shrink();
    // Filtered here rather than in the query, so no extra Firestore index is needed.
    return StreamBuilder<List<ConversationEntity>>(
      stream: ref.watch(conversationRepositoryProvider).watchConversations(ownerId),
      builder: (context, snap) {
        if (snap.hasError) return Center(child: Text("Couldn't load chats: ${snap.error}"));
        if (!snap.hasData) return const Center(child: CircularProgressIndicator());
        final chats = snap.data!.where((c) => c.projectId == project.chatProjectId || c.projectId == project.id).toList();
        if (chats.isEmpty) {
          return Center(child: Padding(padding: const EdgeInsets.all(32), child: Text('No chats in this project yet.', style: TextStyle(color: AppColors.textMuted))));
        }
        return ListView(
          padding: const EdgeInsets.fromLTRB(12, 8, 12, 24),
          children: [
            for (final c in chats)
              ListTile(
                leading: Icon(Icons.chat_bubble_outline_rounded, color: AppColors.accentText),
                title: Text(c.title.isEmpty ? 'New conversation' : c.title, maxLines: 1, overflow: TextOverflow.ellipsis),
                subtitle: Text(DateFormat.yMMMd().format(c.updatedAt)),
                onTap: () {
                  ref.read(activeConversationIdProvider.notifier).state = c.id;
                  context.go('/chat');
                },
              ),
          ],
        );
      },
    );
  }
}
