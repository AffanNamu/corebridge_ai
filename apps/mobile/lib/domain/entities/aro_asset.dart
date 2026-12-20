import 'package:equatable/equatable.dart';

DateTime _date(Object? v) => DateTime.tryParse('${v ?? ''}')?.toLocal() ?? DateTime.fromMillisecondsSinceEpoch(0);

/// A project in the shared store (Postgres). [legacyId] is its old Firestore id,
/// which chats created before the move still point at.
class AroProject extends Equatable {
  final String id;
  final String name;
  final String description;
  final String? legacyId;
  final int assetCount;
  final DateTime updatedAt;

  const AroProject({
    required this.id,
    required this.name,
    this.description = '',
    this.legacyId,
    this.assetCount = 0,
    required this.updatedAt,
  });

  factory AroProject.fromMap(Map<String, dynamic> m) => AroProject(
        id: m['id'] as String,
        name: (m['name'] as String?) ?? 'Untitled project',
        description: (m['description'] as String?) ?? '',
        legacyId: m['legacy_id'] as String?,
        assetCount: (m['asset_count'] as num?)?.toInt() ?? 0,
        updatedAt: _date(m['updated_at']),
      );

  /// The id chats use for this project (old chats keep the Firestore id).
  String get chatProjectId => legacyId ?? id;

  @override
  List<Object?> get props => [id, name, description, legacyId, assetCount, updatedAt];
}

/// Kinds of asset, in the Library's filter order.
enum AssetKind {
  text('Text'),
  code('Code'),
  image('Images'),
  audio('Audio'),
  video('Video'),
  model3d('3D'),
  document('Documents'),
  dataset('Data'),
  other('Other');

  final String label;
  const AssetKind(this.label);

  static AssetKind parse(String? v) => AssetKind.values.firstWhere((k) => k.name == v, orElse: () => AssetKind.other);
}

/// One item in the Library: any result or file, with its current version.
class AroAsset extends Equatable {
  final String id;
  final String? projectId;
  final AssetKind kind;
  final String title;
  final String source;
  final int currentVersion;
  final String mime;
  final int bytes;
  final bool hasFile;
  final String? preview;
  final DateTime updatedAt;

  final Map<String, dynamic> meta;

  /// Only from a full fetch.
  final String? text;
  final List<Map<String, dynamic>> versions;
  final List<Map<String, dynamic>> links;

  /// Items whose current version was made from this one (full fetch only).
  final List<Map<String, dynamic>> usedBy;

  const AroAsset({
    required this.id,
    this.projectId,
    required this.kind,
    required this.title,
    this.source = 'chat',
    this.currentVersion = 1,
    this.mime = 'text/plain',
    this.bytes = 0,
    this.hasFile = false,
    this.preview,
    required this.updatedAt,
    this.meta = const {},
    this.text,
    this.versions = const [],
    this.links = const [],
    this.usedBy = const [],
  });

  factory AroAsset.fromMap(Map<String, dynamic> m) => AroAsset(
        id: m['id'] as String,
        projectId: m['project_id'] as String?,
        kind: AssetKind.parse(m['kind'] as String?),
        title: (m['title'] as String?) ?? 'Untitled',
        source: (m['source'] as String?) ?? 'chat',
        currentVersion: (m['current_version'] as num?)?.toInt() ?? 1,
        mime: (m['mime'] as String?) ?? 'text/plain',
        bytes: (m['bytes'] as num?)?.toInt() ?? 0,
        hasFile: m['has_file'] == true,
        preview: m['preview'] as String?,
        updatedAt: _date(m['updated_at']),
        text: m['text'] as String?,
        versions: ((m['versions'] as List?) ?? const []).map((e) => Map<String, dynamic>.from(e as Map)).toList(),
        links: ((m['links'] as List?) ?? const []).map((e) => Map<String, dynamic>.from(e as Map)).toList(),
        usedBy: ((m['used_by'] as List?) ?? const []).map((e) => Map<String, dynamic>.from(e as Map)).toList(),
        meta: m['meta'] is Map ? Map<String, dynamic>.from(m['meta'] as Map) : const {},
      );

  /// Items made from an older version of this one (they can be updated).
  int get staleCount => usedBy.where((u) => u['stale'] == true).length;

  bool get isLyrics => meta['document_kind'] == 'lyrics';

  /// "1.2 MB", "340 KB", "12 B".
  static String formatBytes(int bytes) {
    if (bytes >= 1024 * 1024) return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
    if (bytes >= 1024) return '${(bytes / 1024).round()} KB';
    return '$bytes B';
  }

  @override
  List<Object?> get props => [id, projectId, kind, title, currentVersion, mime, bytes, hasFile, preview, updatedAt, text];
}

/// The asset kind for a file type ("audio/mpeg" → audio).
AssetKind kindForMime(String mime) {
  if (mime.startsWith('image/')) return AssetKind.image;
  if (mime.startsWith('audio/')) return AssetKind.audio;
  if (mime.startsWith('video/')) return AssetKind.video;
  if (mime.startsWith('model/')) return AssetKind.model3d;
  if (mime == 'application/json' || mime == 'text/csv' || mime.contains('spreadsheetml')) return AssetKind.dataset;
  if (mime.startsWith('text/')) return AssetKind.text;
  return AssetKind.document;
}

/// A file type from a file name's extension (what the Library accepts).
String mimeForFileName(String name) {
  final ext = name.contains('.') ? name.split('.').last.toLowerCase() : '';
  return const {
        'png': 'image/png', 'jpg': 'image/jpeg', 'jpeg': 'image/jpeg', 'gif': 'image/gif', 'webp': 'image/webp',
        'mp3': 'audio/mpeg', 'wav': 'audio/wav', 'm4a': 'audio/mp4', 'ogg': 'audio/ogg',
        'mp4': 'video/mp4', 'webm': 'video/webm', 'mov': 'video/quicktime',
        'glb': 'model/gltf-binary', 'gltf': 'model/gltf+json',
        'pdf': 'application/pdf', 'json': 'application/json', 'zip': 'application/zip',
        'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'txt': 'text/plain', 'md': 'text/markdown', 'csv': 'text/csv', 'html': 'text/html',
      }[ext] ??
      'application/octet-stream';
}

/// Lyrics ready for a lyric video: no title, no section labels like [Chorus], at most one blank line between verses.
String lyricsForVideo(String text) {
  final lines = text.split('\n').map((l) => l.trimRight()).where((l) {
    final t = l.trim();
    return !t.startsWith('#') && !RegExp(r'^\[[^\]]{1,40}\]$').hasMatch(t) && !RegExp(r'^\((verse|chorus|bridge|intro|outro|hook)[^)]*\)$', caseSensitive: false).hasMatch(t);
  }).toList();
  final out = <String>[];
  for (final l in lines) {
    if (l.trim().isEmpty && (out.isEmpty || out.last.isEmpty)) continue;
    out.add(l.trim().isEmpty ? '' : l.trim());
  }
  while (out.isNotEmpty && out.last.isEmpty) {
    out.removeLast();
  }
  return out.join('\n');
}
