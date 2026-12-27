import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

import '../../domain/entities/aro_asset.dart';

/// A step-by-step film (docs/DESIGN_VISUALIZATION.md): a closed page, and its steps. `basis`: concept, design or verified.
class FilmPage {
  final String html;
  final List<({String title, String say, String basis})> steps;
  const FilmPage({required this.html, required this.steps});
}

/// Calls the aro-assets Edge Function: projects and the Library's assets.
/// Every call is scoped to the signed-in user.
class AssetsClient {
  final String supabaseFunctionsBaseUrl;

  AssetsClient(this.supabaseFunctionsBaseUrl);

  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic> payload = const {}]) async {
    if (supabaseFunctionsBaseUrl.trim().isEmpty) {
      throw StateError('App was built without SUPABASE_FUNCTIONS_URL. Rebuild with the correct --dart-define.');
    }
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) throw StateError('Sign in first.');
    final client = HttpClient();
    try {
      final request = await client.postUrl(Uri.parse('$supabaseFunctionsBaseUrl/aro-assets'));
      request.headers.contentType = ContentType('application', 'json', charset: 'utf-8');
      request.headers.set('Authorization', 'Bearer ${await user.getIdToken()}');
      request.add(utf8.encode(jsonEncode({'action': action, ...payload})));
      final response = await request.close();
      final body = await response.transform(utf8.decoder).join();
      Map<String, dynamic> decoded;
      try {
        decoded = jsonDecode(body) as Map<String, dynamic>;
      } catch (_) {
        decoded = {};
      }
      if (response.statusCode != 200) {
        throw HttpException(decoded['error'] as String? ?? 'Request failed (${response.statusCode})');
      }
      return decoded;
    } finally {
      client.close(force: true);
    }
  }

  static List<Map<String, dynamic>> _list(Object? v) => ((v as List?) ?? const []).map((e) => Map<String, dynamic>.from(e as Map)).toList();

  // ---------------------------------------------------------------- projects

  Future<List<AroProject>> listProjects() async => _list((await call('project_list'))['projects']).map(AroProject.fromMap).toList();

  Future<AroProject> saveProject({String? id, required String name, String description = ''}) async =>
      AroProject.fromMap(Map<String, dynamic>.from((await call('project_save', {if (id != null) 'id': id, 'name': name, 'description': description}))['project'] as Map));

  /// Copies Firestore projects in (safe to repeat: already imported ones are returned as they are).
  Future<List<AroProject>> importProjects(List<Map<String, String>> projects) async =>
      _list((await call('project_import', {'projects': projects}))['projects']).map(AroProject.fromMap).toList();

  Future<void> deleteProject(String id) => call('project_delete', {'id': id});

  // ------------------------------------------------------------------ assets

  Future<List<AroAsset>> listAssets({String? projectId, AssetKind? kind, String? query, int limit = 100}) async => _list((await call('asset_list', {
        if (projectId != null) 'project_id': projectId,
        if (kind != null) 'kind': kind.name,
        if (query != null && query.trim().isNotEmpty) 'query': query.trim(),
        'limit': limit,
      }))['assets'])
          .map(AroAsset.fromMap)
          .toList();

  Future<AroAsset> getAsset(String id) async => AroAsset.fromMap(Map<String, dynamic>.from((await call('asset_get', {'id': id}))['asset'] as Map));

  /// Saves text as an asset (a new one, or a new version of [assetId] or of the asset mirroring [sourceRef]).
  Future<Map<String, dynamic>> saveText({
    String? assetId,
    String? projectId,
    required AssetKind kind,
    String? title,
    String source = 'chat',
    String? sourceRef,
    required String text,
    String mime = 'text/plain',
    Map<String, dynamic>? meta,
  }) =>
      call('asset_save', {
        if (assetId != null) 'asset_id': assetId,
        if (projectId != null) 'project_id': projectId,
        'kind': kind.name,
        if (title != null) 'title': title,
        'source': source,
        if (sourceRef != null) 'source_ref': sourceRef,
        'version': {'text': text, 'mime': mime, if (meta != null) 'meta': meta},
      });

  /// Uploads a file to the Library: a signed upload link, the bytes, then the asset.
  Future<AroAsset> uploadFile({required String fileName, required List<int> bytes, String? projectId, String? title}) async {
    final mime = mimeForFileName(fileName);
    final link = await call('upload_url', {'filename': fileName, 'mime': mime, 'bytes': bytes.length});
    final client = HttpClient();
    try {
      final put = await client.putUrl(Uri.parse(link['upload_url'] as String));
      put.headers.set('content-type', mime);
      put.headers.set('x-upsert', 'false');
      put.add(bytes);
      final res = await put.close();
      await res.drain<void>();
      if (res.statusCode >= 300) throw HttpException('Upload failed (${res.statusCode}).');
    } finally {
      client.close(force: true);
    }
    final saved = await call('asset_save', {
      'kind': kindForMime(mime).name,
      'title': title ?? fileName,
      'source': 'upload',
      if (projectId != null) 'project_id': projectId,
      'version': {'storage_path': link['path'], 'storage_bucket': link['bucket'], 'mime': mime, 'bytes': bytes.length},
    });
    return AroAsset.fromMap(Map<String, dynamic>.from(saved['asset'] as Map));
  }

  /// Uploads a photo for a job (ARO 3D) to the user's private storage, without adding it to the Library.
  /// Returns its storage path (inside the user's own folder).
  Future<String> uploadForJob({required String fileName, required List<int> bytes}) async {
    final mime = mimeForFileName(fileName);
    final link = await call('upload_url', {'filename': fileName, 'mime': mime, 'bytes': bytes.length});
    final client = HttpClient();
    try {
      final put = await client.putUrl(Uri.parse(link['upload_url'] as String));
      put.headers.set('content-type', mime);
      put.headers.set('x-upsert', 'false');
      put.add(bytes);
      final res = await put.close();
      await res.drain<void>();
      if (res.statusCode >= 300) throw HttpException('Upload failed (${res.statusCode}).');
    } finally {
      client.close(force: true);
    }
    return link['path'] as String;
  }

  /// Mirrors existing records (artifacts, uploads) into the Library; returns how many were saved.
  Future<int> importAssets(List<Map<String, dynamic>> assets) async {
    var saved = 0;
    for (var i = 0; i < assets.length; i += 100) {
      final out = await call('asset_import', {'assets': assets.sublist(i, i + 100 > assets.length ? assets.length : i + 100)});
      saved += (out['saved'] as num?)?.toInt() ?? 0;
    }
    return saved;
  }

  /// [pdf]: a poster's print file instead of its picture. [small]: for showing on the screen, the small copy of a very
  /// large picture (the file itself when there is none).
  Future<String> fileUrl(String id, {int? version, bool pdf = false, bool small = false}) async =>
      (await call('asset_url', {'id': id, if (version != null) 'version': version, if (pdf) 'as': 'pdf' else if (small) 'as': 'small'}))['url'] as String;

  /// Signed poster-frame links for video assets (thumbnails), keyed by asset id. Unknown or poster-less ids are left out.
  Future<Map<String, String>> posterUrls(List<String> ids) async {
    if (ids.isEmpty) return const {};
    final out = <String, String>{};
    for (var i = 0; i < ids.length; i += 50) {
      final page = await call('poster_urls', {'ids': ids.sublist(i, i + 50 > ids.length ? ids.length : i + 50)});
      (page['posters'] as Map? ?? const {}).forEach((k, v) => out['$k'] = '$v');
    }
    return out;
  }

  /// The page that plays the step-by-step film of an item, and its steps.
  Future<FilmPage> filmPage(String id, {bool light = false, bool play = false}) async {
    final out = await call('film_page', {'id': id, 'theme': light ? 'light' : 'dark', 'play': play});
    return FilmPage(
      html: out['html'] as String,
      steps: [for (final s in out['steps'] as List) (title: '${(s as Map)['title']}', say: '${s['say']}', basis: '${s['basis']}')],
    );
  }

  Future<AroAsset> updateAsset(String id, {String? title, String? projectId, bool clearProject = false}) async =>
      AroAsset.fromMap(Map<String, dynamic>.from((await call('asset_update', {
        'id': id,
        if (title != null) 'title': title,
        if (projectId != null || clearProject) 'project_id': projectId,
      }))['asset'] as Map));

  Future<void> deleteAsset(String id) => call('asset_delete', {'id': id});

  /// Turns text into a PDF, Word or Markdown file, or a tested design into a ZIP of its files (the export-artifact function); returns a short-lived download link.
  Future<String> exportText({required String id, required String title, required String text, required String format}) async {
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) throw StateError('Sign in first.');
    final client = HttpClient();
    try {
      final request = await client.postUrl(Uri.parse('$supabaseFunctionsBaseUrl/export-artifact'));
      request.headers.contentType = ContentType('application', 'json', charset: 'utf-8');
      request.headers.set('Authorization', 'Bearer ${await user.getIdToken()}');
      request.add(utf8.encode(jsonEncode({'artifactId': id, 'title': title, 'content': text, 'format': format})));
      final response = await request.close();
      final body = await response.transform(utf8.decoder).join();
      final decoded = (() {
        try {
          return jsonDecode(body) as Map<String, dynamic>;
        } catch (_) {
          return <String, dynamic>{};
        }
      })();
      if (response.statusCode != 200 || decoded['url'] is! String) {
        throw HttpException(decoded['error'] as String? ?? 'Export failed (${response.statusCode})');
      }
      return decoded['url'] as String;
    } finally {
      client.close(force: true);
    }
  }

  Future<void> deleteMirrored(String source, String sourceRef) => call('asset_delete', {'source': source, 'source_ref': sourceRef});

  /// A 3D model's other formats (FBX, OBJ zip, STL) with download links, and whether ARO can convert it now.
  Future<ModelFiles> modelFiles(String id) async => ModelFiles.fromMap(await call('model_files', {'id': id}));

  /// Makes those formats with Blender in ARO's cloud. Without [formats] it checks a conversion already running.
  Future<ModelConversion> convertModel(String id, {List<String>? formats}) async =>
      ModelConversion.fromMap(await call('model_convert', {'id': id, if (formats != null) 'formats': formats}));
}

/// One file of a 3D model in another format (aro-assets model_files).
class ModelFile {
  final String format;
  final String label;
  final String use;
  final int bytes;
  final String url;
  const ModelFile({required this.format, required this.label, required this.use, required this.bytes, required this.url});

  factory ModelFile.fromMap(Map<String, dynamic> m) => ModelFile(
        format: '${m['format']}',
        label: '${m['label'] ?? m['format']}',
        use: '${m['use'] ?? ''}',
        bytes: (m['bytes'] as num?)?.toInt() ?? 0,
        url: '${m['url']}',
      );

  static List<ModelFile> listFrom(Object? raw) =>
      (raw is List ? raw : const []).whereType<Map>().map((m) => ModelFile.fromMap(Map<String, dynamic>.from(m))).toList();
}

class ModelFiles {
  final List<ModelFile> files;
  final bool converting;
  final bool canConvert;
  const ModelFiles({this.files = const [], this.converting = false, this.canConvert = false});

  factory ModelFiles.fromMap(Map<String, dynamic> m) =>
      ModelFiles(files: ModelFile.listFrom(m['files']), converting: m['converting'] == true, canConvert: m['can_convert'] == true);
}

/// The answer to a conversion: done (with the files), still converting, or failed (with why).
class ModelConversion {
  final String status;
  final List<ModelFile> files;
  final String? error;
  const ModelConversion({required this.status, this.files = const [], this.error});

  factory ModelConversion.fromMap(Map<String, dynamic> m) =>
      ModelConversion(status: '${m['status'] ?? 'failed'}', files: ModelFile.listFrom(m['files']), error: m['error'] as String?);
}
