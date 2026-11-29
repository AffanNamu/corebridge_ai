import 'package:flutter/material.dart';

import '../../core/theme/app_theme.dart';
import '../shell/app_shell.dart';
import 'artifacts_screen.dart';
import 'files_screen.dart';

/// Library: everything you have made or added. Until the shared asset store
/// (docs/ARO_PLATFORM_PLAN.md Phase 2) lands, it gathers the two places that
/// already hold your work: saved artifacts and uploaded files.
class LibraryScreen extends StatelessWidget {
  const LibraryScreen({super.key});

  @override
  Widget build(BuildContext context) {
    return DefaultTabController(
      length: 2,
      child: Scaffold(
        body: Column(
          children: [
            const AroTopBar(),
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 4, 20, 0),
              child: Row(
                children: [
                  Text('Library', style: Theme.of(context).textTheme.headlineLarge),
                ],
              ),
            ),
            const TabBar(
              indicatorColor: AppColors.accentViolet,
              labelColor: AppColors.textPrimary,
              unselectedLabelColor: AppColors.textMuted,
              dividerColor: AppColors.border,
              tabs: [
                Tab(icon: Icon(Icons.code_outlined, size: 18), text: 'Artifacts'),
                Tab(icon: Icon(Icons.folder_copy_outlined, size: 18), text: 'Files'),
              ],
            ),
            const Expanded(child: TabBarView(children: [ArtifactsScreen(), FilesScreen()])),
          ],
        ),
      ),
    );
  }
}
