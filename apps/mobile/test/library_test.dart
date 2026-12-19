import 'dart:typed_data';

import 'package:corebridge_mobile/core/error/failures.dart';
import 'package:corebridge_mobile/core/network/assets_client.dart';
import 'package:corebridge_mobile/core/providers/library_providers.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/data/repositories_impl/asset_mirroring.dart';
import 'package:corebridge_mobile/domain/entities/app_file_entity.dart';
import 'package:corebridge_mobile/domain/entities/aro_asset.dart';
import 'package:corebridge_mobile/domain/entities/artifact_entity.dart';
import 'package:corebridge_mobile/domain/repositories/artifact_repository.dart';
import 'package:corebridge_mobile/domain/repositories/file_repository.dart';
import 'package:corebridge_mobile/presentation/screens/library_screen.dart';
import 'package:corebridge_mobile/presentation/screens/projects_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

/// Records calls instead of reaching the server; can be told to fail.
class FakeAssets extends AssetsClient {
  final calls = <(String, Map<String, dynamic>)>[];
  bool fail = false;
  FakeAssets() : super('https://functions.example');

  @override
  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic> payload = const {}]) async {
    calls.add((action, payload));
    if (fail) throw StateError('offline');
    return {'asset': {'id': 'a1', 'kind': 'text', 'title': 't', 'updated_at': '2026-11-29T10:00:00Z'}};
  }
}

class FakeArtifacts implements ArtifactRepository {
  @override
  Stream<List<ArtifactEntity>> watchArtifacts(String ownerId, {String? projectId}) => const Stream.empty();
  @override
  Future<Result<ArtifactEntity>> createArtifact({required String ownerId, required String conversationId, String? projectId, required String title, required ArtifactType type, required String initialContent}) async =>
      Result.success(ArtifactEntity(id: 'art1', ownerId: ownerId, conversationId: conversationId, title: title, type: type, currentVersionId: 'v1', createdAt: DateTime(2026), updatedAt: DateTime(2026)));
  @override
  Future<Result<void>> saveVersion({required String artifactId, required String content}) async => Result.success(null);
  @override
  Future<Result<String>> getVersionContent({required String artifactId, required String versionId}) async => Result.success('x');
  @override
  Future<Result<void>> renameArtifact({required String artifactId, required String title}) async => Result.success(null);
  @override
  Future<Result<void>> deleteArtifact(String artifactId) async => Result.success(null);
}

class FakeFiles implements FileRepository {
  @override
  Stream<List<AppFileEntity>> watchFiles(String ownerId, {String? projectId}) => const Stream.empty();
  @override
  Future<Result<AppFileEntity>> uploadFile({required String ownerId, String? projectId, required String fileName, required Uint8List bytes, List<String> tags = const []}) async =>
      Result.success(AppFileEntity(id: 'f1', ownerId: ownerId, name: fileName, storagePath: '$ownerId/x-$fileName', sizeBytes: bytes.length, tags: const [], createdAt: DateTime(2026)));
  @override
  Future<Result<String>> getSignedUrl(String storagePath) async => Result.success('u');
  @override
  Future<Result<void>> deleteFile(String fileId, String storagePath) async => Result.success(null);
}

void main() {
  test('assets and projects parse from the server', () {
    final a = AroAsset.fromMap(const {
      'id': 'a', 'kind': 'model3d', 'title': 'Truck', 'current_version': 3, 'mime': 'model/gltf-binary', 'bytes': 2 * 1024 * 1024,
      'has_file': true, 'updated_at': '2026-11-29T10:00:00Z', 'versions': [{'version': 3}], 'links': [],
    });
    expect(a.kind, AssetKind.model3d);
    expect(a.hasFile, isTrue);
    expect(a.versions.single['version'], 3);
    expect(AroAsset.formatBytes(a.bytes), '2.0 MB');
    expect(AssetKind.parse('hologram'), AssetKind.other);
    final p = AroProject.fromMap(const {'id': 'p', 'name': 'Album', 'legacy_id': 'fs1', 'asset_count': 2, 'updated_at': '2026-11-29T10:00:00Z'});
    expect(p.chatProjectId, 'fs1');
    expect(AroProject.fromMap(const {'id': 'p', 'name': 'New', 'updated_at': null}).chatProjectId, 'p');
  });

  test('file types map to Library kinds', () {
    expect(mimeForFileName('Song.MP3'), 'audio/mpeg');
    expect(kindForMime(mimeForFileName('car.glb')), AssetKind.model3d);
    expect(kindForMime(mimeForFileName('brief.pdf')), AssetKind.document);
    expect(kindForMime(mimeForFileName('data.csv')), AssetKind.dataset);
    expect(mimeForFileName('noext'), 'application/octet-stream');
    expect(kindForArtifact(ArtifactType.code), AssetKind.code);
    expect(kindForArtifact(ArtifactType.markdown), AssetKind.document);
  });

  test('saving an artifact also saves it to the Library, and a mirror failure never fails the save', () async {
    final assets = FakeAssets();
    final repo = MirroringArtifactRepository(FakeArtifacts(), assets);
    final r = await repo.createArtifact(ownerId: 'u', conversationId: 'c', title: 'main.dart', type: ArtifactType.code, initialContent: 'void main() {}');
    expect(r.isSuccess, isTrue);
    final (action, body) = assets.calls.single;
    expect(action, 'asset_save');
    expect(body['source'], 'artifact');
    expect(body['source_ref'], 'art1');
    expect(body['kind'], 'code');
    expect((body['version'] as Map)['text'], 'void main() {}');
    await repo.saveVersion(artifactId: 'art1', content: 'v2');
    expect(assets.calls.last.$2['source_ref'], 'art1');
    assets.fail = true;
    expect((await repo.saveVersion(artifactId: 'art1', content: 'v3')).isSuccess, isTrue);
  });

  test('an uploaded file is listed in the Library in place, and removed with it', () async {
    final assets = FakeAssets();
    final repo = MirroringFileRepository(FakeFiles(), assets);
    await repo.uploadFile(ownerId: 'u', fileName: 'brief.pdf', bytes: Uint8List(10));
    final body = assets.calls.single.$2;
    expect(body['kind'], 'document');
    expect(body['source_ref'], 'f1');
    expect((body['version'] as Map)['storage_bucket'], 'files');
    expect((body['version'] as Map)['storage_path'], 'u/x-brief.pdf');
    await repo.deleteFile('f1', 'u/x-brief.pdf');
    expect(assets.calls.last.$1, 'asset_delete');
    expect(assets.calls.last.$2, {'source': 'upload', 'source_ref': 'f1'});
  });

  testWidgets('Library assets tab: filters, items and an empty state', (tester) async {
    final items = [
      AroAsset(id: '1', kind: AssetKind.code, title: 'main.dart', currentVersion: 2, bytes: 4096, updatedAt: DateTime(2026, 11, 29)),
      AroAsset(id: '2', kind: AssetKind.audio, title: 'Sunrise.mp3', hasFile: true, bytes: 3 * 1024 * 1024, updatedAt: DateTime(2026, 11, 28)),
    ];
    await tester.pumpWidget(ProviderScope(
      overrides: [
        libraryImportProvider.overrideWith((ref) async => 0),
        assetsProvider.overrideWith((ref, f) async => f.kind == null ? items : items.where((a) => a.kind == f.kind).toList()),
      ],
      child: MaterialApp(theme: AppTheme.dark(), home: const Scaffold(body: AssetsTab())),
    ));
    await tester.pumpAndSettle();
    expect(find.text('main.dart'), findsOneWidget);
    expect(find.text('Code · v2 · 4 KB · Nov 29'), findsOneWidget);
    expect(find.text('Sunrise.mp3'), findsOneWidget);
    await tester.tap(find.widgetWithText(ChoiceChip, 'Audio'));
    await tester.pumpAndSettle();
    expect(find.text('main.dart'), findsNothing);
    expect(find.text('Sunrise.mp3'), findsOneWidget);
    await tester.tap(find.widgetWithText(ChoiceChip, 'Images'));
    await tester.pumpAndSettle();
    expect(find.text('No images yet.'), findsOneWidget);
    expect(find.text('Upload'), findsOneWidget);
  });

  testWidgets('a project card shows its asset count', (tester) async {
    var opened = false;
    await tester.pumpWidget(MaterialApp(
      theme: AppTheme.dark(),
      home: Scaffold(
        body: ProjectCard(
          project: AroProject(id: 'p', name: 'Album', description: 'Debut', assetCount: 1, updatedAt: DateTime(2026)),
          onTap: () => opened = true,
        ),
      ),
    ));
    expect(find.text('1 asset · Debut'), findsOneWidget);
    await tester.tap(find.text('Album'));
    expect(opened, isTrue);
  });
}
