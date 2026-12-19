import 'dart:typed_data';

import 'package:flutter/foundation.dart';

import '../../core/error/failures.dart';
import '../../core/network/assets_client.dart';
import '../../domain/entities/app_file_entity.dart';
import '../../domain/entities/aro_asset.dart';
import '../../domain/entities/artifact_entity.dart';
import '../../domain/repositories/artifact_repository.dart';
import '../../domain/repositories/file_repository.dart';

/// The Library kind for an artifact type.
AssetKind kindForArtifact(ArtifactType type) => switch (type) {
      ArtifactType.code => AssetKind.code,
      ArtifactType.markdown || ArtifactType.document => AssetKind.document,
      ArtifactType.chart || ArtifactType.diagram => AssetKind.other,
    };

/// Mirroring is best effort: the Firestore save already succeeded, and the
/// Library's one-time import picks up anything a failed mirror missed.
Future<void> _mirror(Future<void> Function() step, String what) async {
  try {
    await step();
  } catch (e) {
    debugPrint('Library mirror ($what) failed: $e');
  }
}

/// Artifacts, also saved to the Library as assets (docs/ARO_PLATFORM_PLAN.md step 2.4).
class MirroringArtifactRepository implements ArtifactRepository {
  final ArtifactRepository inner;
  final AssetsClient assets;
  MirroringArtifactRepository(this.inner, this.assets);

  @override
  Stream<List<ArtifactEntity>> watchArtifacts(String ownerId, {String? projectId}) => inner.watchArtifacts(ownerId, projectId: projectId);

  @override
  Future<Result<ArtifactEntity>> createArtifact({
    required String ownerId,
    required String conversationId,
    String? projectId,
    required String title,
    required ArtifactType type,
    required String initialContent,
  }) async {
    final result = await inner.createArtifact(
        ownerId: ownerId, conversationId: conversationId, projectId: projectId, title: title, type: type, initialContent: initialContent);
    final artifact = result.data;
    if (artifact != null) {
      await _mirror(
        () => assets.saveText(
          kind: kindForArtifact(type),
          title: title,
          source: 'artifact',
          sourceRef: artifact.id,
          text: initialContent,
          meta: {'artifact_type': type.name, 'conversation_id': conversationId},
        ),
        'artifact',
      );
    }
    return result;
  }

  @override
  Future<Result<void>> saveVersion({required String artifactId, required String content}) async {
    final result = await inner.saveVersion(artifactId: artifactId, content: content);
    if (result.isSuccess) {
      // An already mirrored artifact gets a new version (its kind and title stay).
      await _mirror(() => assets.saveText(kind: AssetKind.document, source: 'artifact', sourceRef: artifactId, text: content), 'artifact version');
    }
    return result;
  }

  @override
  Future<Result<String>> getVersionContent({required String artifactId, required String versionId}) =>
      inner.getVersionContent(artifactId: artifactId, versionId: versionId);

  @override
  Future<Result<void>> renameArtifact({required String artifactId, required String title}) =>
      inner.renameArtifact(artifactId: artifactId, title: title);

  @override
  Future<Result<void>> deleteArtifact(String artifactId) => inner.deleteArtifact(artifactId);
}

/// Uploaded files, also listed in the Library (the file stays where it is, in the "files" bucket).
class MirroringFileRepository implements FileRepository {
  final FileRepository inner;
  final AssetsClient assets;
  MirroringFileRepository(this.inner, this.assets);

  /// The asset_save body that mirrors an uploaded file.
  static Map<String, dynamic> assetFor(AppFileEntity f) {
    final mime = mimeForFileName(f.name);
    return {
      'kind': kindForMime(mime).name,
      'title': f.name,
      'source': 'upload',
      'source_ref': f.id,
      'version': {'storage_bucket': 'files', 'storage_path': f.storagePath, 'mime': mime, 'bytes': f.sizeBytes},
    };
  }

  @override
  Stream<List<AppFileEntity>> watchFiles(String ownerId, {String? projectId}) => inner.watchFiles(ownerId, projectId: projectId);

  @override
  Future<Result<AppFileEntity>> uploadFile({
    required String ownerId,
    String? projectId,
    required String fileName,
    required Uint8List bytes,
    List<String> tags = const [],
  }) async {
    final result = await inner.uploadFile(ownerId: ownerId, projectId: projectId, fileName: fileName, bytes: bytes, tags: tags);
    final file = result.data;
    if (file != null) await _mirror(() => assets.call('asset_save', assetFor(file)), 'file');
    return result;
  }

  @override
  Future<Result<String>> getSignedUrl(String storagePath) => inner.getSignedUrl(storagePath);

  @override
  Future<Result<void>> deleteFile(String fileId, String storagePath) async {
    final result = await inner.deleteFile(fileId, storagePath);
    if (result.isSuccess) await _mirror(() => assets.deleteMirrored('upload', fileId), 'file delete');
    return result;
  }
}
