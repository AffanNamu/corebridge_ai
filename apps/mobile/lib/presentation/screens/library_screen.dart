import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/di/providers.dart';
import '../../core/providers/library_providers.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_asset.dart';
import '../shell/app_shell.dart';
import '../widgets/asset_widgets.dart';
import 'artifacts_screen.dart';
import 'files_screen.dart';

/// Library: everything you have made or added (docs/ARO_PLATFORM_PLAN.md step 2.3).
/// Assets come from the shared store; the Artifacts and Files tabs are the
/// original screens, kept while everything moves over.
class LibraryScreen extends ConsumerWidget {
  const LibraryScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return DefaultTabController(
      length: 3,
      child: Scaffold(
        body: Column(
          children: [
            const AroTopBar(),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 4, 20, 0),
              child: Row(children: [Text('Library', style: Theme.of(context).textTheme.headlineLarge)]),
            ),
            const TabBar(
              indicatorColor: AppColors.accentViolet,
              labelColor: AppColors.textPrimary,
              unselectedLabelColor: AppColors.textMuted,
              dividerColor: AppColors.border,
              tabs: [
                Tab(icon: Icon(Icons.auto_awesome_mosaic_rounded, size: 18), text: 'Assets'),
                Tab(icon: Icon(Icons.code_outlined, size: 18), text: 'Artifacts'),
                Tab(icon: Icon(Icons.folder_copy_outlined, size: 18), text: 'Files'),
              ],
            ),
            const Expanded(child: TabBarView(children: [AssetsTab(), ArtifactsScreen(), FilesScreen()])),
          ],
        ),
      ),
    );
  }
}

class AssetsTab extends ConsumerStatefulWidget {
  const AssetsTab({super.key});

  @override
  ConsumerState<AssetsTab> createState() => _AssetsTabState();
}

class _AssetsTabState extends ConsumerState<AssetsTab> {
  bool _uploading = false;

  Future<void> _upload(AssetKind? kind) async {
    final picked = await FilePicker.platform.pickFiles(withData: true);
    final file = picked?.files.firstOrNull;
    if (file?.bytes == null) return;
    setState(() => _uploading = true);
    try {
      await ref.read(assetsClientProvider).uploadFile(fileName: file!.name, bytes: file.bytes!);
      ref.invalidate(assetsProvider((projectId: null, kind: kind)));
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Added "${file.name}" to your Library.')));
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text("Couldn't upload: ${e.toString().replaceFirst(RegExp(r'^\w+Exception: '), '')}")));
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final kind = ref.watch(libraryKindProvider);
    final filter = (projectId: null, kind: kind);
    return Scaffold(
      backgroundColor: Colors.transparent,
      floatingActionButton: FloatingActionButton.extended(
        onPressed: _uploading ? null : () => _upload(kind),
        icon: _uploading ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.upload_rounded),
        label: Text(_uploading ? 'Uploading…' : 'Upload'),
      ),
      body: Column(
        children: [
          SizedBox(
            height: 52,
            child: ListView(
              scrollDirection: Axis.horizontal,
              padding: const EdgeInsets.fromLTRB(16, 10, 16, 6),
              children: [
                for (final k in <AssetKind?>[null, ...AssetKind.values.where((k) => k != AssetKind.other)])
                  Padding(
                    padding: const EdgeInsets.only(right: 8),
                    child: ChoiceChip(
                      label: Text(k?.label ?? 'All'),
                      selected: k == kind,
                      onSelected: (_) => ref.read(libraryKindProvider.notifier).state = k,
                    ),
                  ),
              ],
            ),
          ),
          Expanded(
            child: AssetList(
              assets: ref.watch(assetsProvider(filter)),
              emptyText: kind == null
                  ? 'Nothing here yet. Artifacts you save, files you upload and, soon, what the Studios make will appear here.'
                  : 'No ${kind.label.toLowerCase()} yet.',
              onChanged: () => ref.invalidate(assetsProvider(filter)),
            ),
          ),
        ],
      ),
    );
  }
}
