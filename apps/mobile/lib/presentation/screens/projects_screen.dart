import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import '../../core/di/providers.dart';
import '../../core/providers/library_providers.dart';
import '../../domain/entities/aro_asset.dart';
import '../../core/theme/app_theme.dart';
import '../shell/app_shell.dart';
import '../widgets/aro_ui.dart';

class ProjectsScreen extends ConsumerWidget {
  const ProjectsScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final projects = ref.watch(projectsProvider);
    return Scaffold(
      body: Column(
        children: [
          const AroTopBar(),
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 4, 12, 4),
            child: Row(
              children: [
                Text('Projects', style: Theme.of(context).textTheme.headlineLarge),
                const Spacer(),
                FilledButton.icon(
                  onPressed: () => showProjectDialog(context, ref),
                  icon: const Icon(Icons.add_rounded, size: 18),
                  label: const Text('New'),
                ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(20, 0, 20, 8),
            child: Text('Group your chats and creations by what you are working on.', style: Theme.of(context).textTheme.bodyMedium),
          ),
          Expanded(
            child: projects.when(
              loading: () => const Center(child: CircularProgressIndicator()),
              error: (e, _) => Center(
                child: Padding(
                  padding: const EdgeInsets.all(24),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      Text("Couldn't load projects: ${e.toString().replaceFirst(RegExp(r'^\w+Exception: '), '')}", textAlign: TextAlign.center),
                      const SizedBox(height: 12),
                      OutlinedButton(onPressed: () => ref.invalidate(projectsProvider), child: const Text('Try again')),
                    ],
                  ),
                ),
              ),
              data: (list) => list.isEmpty
                  ? const Center(child: Text('No projects yet. Tap New to create one.', style: TextStyle(color: AppColors.textMuted)))
                  : RefreshIndicator(
                      onRefresh: () async => ref.invalidate(projectsProvider),
                      child: ListView.separated(
                        padding: const EdgeInsets.fromLTRB(20, 8, 20, 24),
                        itemCount: list.length,
                        separatorBuilder: (_, __) => const SizedBox(height: 12),
                        itemBuilder: (context, index) => ProjectCard(
                          project: list[index],
                          onTap: () => context.push('/projects/${list[index].id}', extra: list[index]),
                        ),
                      ),
                    ),
            ),
          ),
        ],
      ),
    );
  }
}

class ProjectCard extends StatelessWidget {
  final AroProject project;
  final VoidCallback onTap;
  const ProjectCard({super.key, required this.project, required this.onTap});

  @override
  Widget build(BuildContext context) {
    return GlassCard(
      onTap: onTap,
      child: Row(
        children: [
          Container(
            width: 48,
            height: 48,
            decoration: BoxDecoration(gradient: AppColors.brandGradient, borderRadius: BorderRadius.circular(AppRadii.md)),
            child: const Icon(Icons.folder_rounded, color: Colors.white),
          ),
          const SizedBox(width: 14),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(project.name, style: const TextStyle(color: AppColors.textPrimary, fontSize: 16, fontWeight: FontWeight.w600)),
                const SizedBox(height: 2),
                Text(
                  [
                    '${project.assetCount} asset${project.assetCount == 1 ? '' : 's'}',
                    if (project.description.isNotEmpty) project.description,
                  ].join(' · '),
                  maxLines: 2,
                  overflow: TextOverflow.ellipsis,
                  style: const TextStyle(color: AppColors.textMuted),
                ),
              ],
            ),
          ),
          const Icon(Icons.chevron_right_rounded, color: AppColors.textMuted),
        ],
      ),
    );
  }
}

/// Create a project, or edit [project]. Returns the saved project.
Future<AroProject?> showProjectDialog(BuildContext context, WidgetRef ref, {AroProject? project}) {
  final nameController = TextEditingController(text: project?.name ?? '');
  final descController = TextEditingController(text: project?.description ?? '');
  return showDialog<AroProject>(
    context: context,
    builder: (context) {
      String? error;
      var saving = false;
      return StatefulBuilder(
        builder: (context, setState) => AlertDialog(
          title: Text(project == null ? 'New project' : 'Edit project'),
          content: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              TextField(controller: nameController, autofocus: true, decoration: const InputDecoration(labelText: 'Name')),
              const SizedBox(height: 10),
              TextField(controller: descController, maxLines: 3, minLines: 1, decoration: const InputDecoration(labelText: 'Description (optional)')),
              if (error != null) Padding(padding: const EdgeInsets.only(top: 10), child: Text(error!, style: const TextStyle(color: Colors.redAccent))),
            ],
          ),
          actions: [
            TextButton(onPressed: () => Navigator.pop(context), child: const Text('Cancel')),
            FilledButton(
              onPressed: saving
                  ? null
                  : () async {
                      if (nameController.text.trim().isEmpty) {
                        setState(() => error = 'Give the project a name.');
                        return;
                      }
                      setState(() => saving = true);
                      try {
                        final saved = await ref.read(assetsClientProvider).saveProject(
                              id: project?.id,
                              name: nameController.text.trim(),
                              description: descController.text.trim(),
                            );
                        ref.invalidate(projectsProvider);
                        if (context.mounted) Navigator.pop(context, saved);
                      } catch (e) {
                        setState(() {
                          saving = false;
                          error = e.toString().replaceFirst(RegExp(r'^\w+Exception: '), '');
                        });
                      }
                    },
              child: Text(project == null ? 'Create' : 'Save'),
            ),
          ],
        ),
      );
    },
  );
}
