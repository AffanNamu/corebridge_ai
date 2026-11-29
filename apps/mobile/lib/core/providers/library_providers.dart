import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/local/local_cache.dart';
import '../../data/repositories_impl/asset_mirroring.dart';
import '../../domain/entities/aro_asset.dart';
import '../di/providers.dart';

/// The user's projects from the shared store. The first time on a device, the
/// projects that lived in Firestore are copied in (safe to repeat: the server
/// returns already imported ones unchanged).
final projectsProvider = FutureProvider.autoDispose<List<AroProject>>((ref) async {
  final uid = ref.watch(firebaseServiceProvider).currentUserId;
  if (uid == null) return const [];
  final client = ref.watch(assetsClientProvider);
  final flag = 'projectsImported_$uid';
  if (!LocalCache.flag(flag)) {
    final legacy = await ref.read(projectRepositoryProvider).watchProjects(uid).first;
    if (legacy.isNotEmpty) {
      await client.importProjects([for (final p in legacy) {'legacy_id': p.id, 'name': p.name, 'description': p.description}]);
    }
    await LocalCache.setFlag(flag);
  }
  return client.listProjects();
});

/// Library filter: one kind, or all.
final libraryKindProvider = StateProvider.autoDispose<AssetKind?>((ref) => null);

/// Assets for the Library (filtered by kind) or for one project.
final assetsProvider = FutureProvider.autoDispose.family<List<AroAsset>, ({String? projectId, AssetKind? kind})>((ref, filter) async {
  final uid = ref.watch(firebaseServiceProvider).currentUserId;
  if (uid == null) return const [];
  await ref.watch(libraryImportProvider.future);
  return ref.watch(assetsClientProvider).listAssets(projectId: filter.projectId, kind: filter.kind);
});

/// Once per device and account: puts the artifacts and uploads saved before the
/// Library existed into it. New ones are mirrored as they are saved. Never fails
/// the Library: anything missed is retried next time.
final libraryImportProvider = FutureProvider<int>((ref) async {
  final uid = ref.watch(firebaseServiceProvider).currentUserId;
  if (uid == null) return 0;
  final flag = 'libraryImported_$uid';
  if (LocalCache.flag(flag)) return 0;
  try {
    final items = <Map<String, dynamic>>[];
    final artifacts = ref.read(artifactRepositoryProvider);
    for (final a in (await artifacts.watchArtifacts(uid).first).take(300)) {
      final content = await artifacts.getVersionContent(artifactId: a.id, versionId: a.currentVersionId);
      final text = content.data;
      if (text == null || text.isEmpty) continue;
      items.add({
        'kind': kindForArtifact(a.type).name,
        'title': a.title,
        'source': 'artifact',
        'source_ref': a.id,
        'version': {'text': text.length > 200000 ? text.substring(0, 200000) : text, 'meta': {'artifact_type': a.type.name}},
      });
    }
    for (final f in (await ref.read(fileRepositoryProvider).watchFiles(uid).first).take(500)) {
      items.add(MirroringFileRepository.assetFor(f));
    }
    final saved = items.isEmpty ? 0 : await ref.read(assetsClientProvider).importAssets(items);
    await LocalCache.setFlag(flag);
    return saved;
  } catch (e) {
    debugPrint('Library import failed (will retry next time): $e');
    return 0;
  }
});
