import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

import '../../domain/entities/agent_session.dart';
import '../utils/cancel_token.dart';
import '../l10n/speech_choice.dart';

/// One of the user's computers connected through ARO Bridge (aro-bridge function).
class BridgeComputer {
  final String id;
  final String name;
  final bool online;
  final DateTime? lastSeen;

  /// Tool server name → its tools, e.g. {'blender': ['get_scene_info', 'execute_blender_code']}.
  final Map<String, List<String>> servers;

  const BridgeComputer({required this.id, required this.name, required this.online, this.lastSeen, this.servers = const {}});

  factory BridgeComputer.fromMap(Map<String, dynamic> m) {
    final servers = <String, List<String>>{};
    for (final t in (m['tools'] as List? ?? const []).whereType<Map>()) {
      servers.putIfAbsent('${t['server']}', () => []).add('${t['name']}');
    }
    return BridgeComputer(
      id: m['id'] as String? ?? '',
      name: m['name'] as String? ?? 'My computer',
      online: m['online'] == true,
      lastSeen: DateTime.tryParse(m['last_seen'] as String? ?? ''),
      servers: servers,
    );
  }

  bool get hasBlender => servers.keys.any((s) => s.toLowerCase().contains('blender'));
}

/// A pairing code, and the commands that connect a computer with it.
class BridgePairing {
  final String code;
  final DateTime expiresAt;
  final String macLinux;
  final String windows;
  const BridgePairing({required this.code, required this.expiresAt, required this.macLinux, required this.windows});
}

Future<Map<String, dynamic>> _post(String base, String fn, Map<String, dynamic> body) async {
  if (base.trim().isEmpty) throw StateError('App was built without SUPABASE_FUNCTIONS_URL. Rebuild with the correct --dart-define.');
  final user = FirebaseAuth.instance.currentUser;
  if (user == null) throw StateError('Sign in first.');
  final client = HttpClient();
  try {
    final request = await client.postUrl(Uri.parse('$base/$fn'));
    request.headers.contentType = ContentType('application', 'json', charset: 'utf-8');
    request.headers.set('Authorization', 'Bearer ${await user.getIdToken()}');
    request.add(utf8.encode(jsonEncode(body)));
    final response = await request.close();
    final text = await response.transform(utf8.decoder).join();
    Map<String, dynamic> decoded;
    try {
      decoded = jsonDecode(text) as Map<String, dynamic>;
    } catch (_) {
      decoded = {};
    }
    if (response.statusCode != 200) throw HttpException(decoded['error'] as String? ?? 'Request failed (${response.statusCode})');
    return decoded;
  } finally {
    client.close(force: true);
  }
}

/// One rule on the browser's site list (aro-bridge `sites`). [rule] is allow, ask, read or block; [byAro] rows come
/// from ARO's own list and can't be removed, only made stricter.
class BrowserSite {
  final String host;
  final String rule;
  final bool byAro;
  final String? reason;
  const BrowserSite({required this.host, required this.rule, this.byAro = false, this.reason});

  factory BrowserSite.fromMap(Map<String, dynamic> m, {bool byAro = false}) =>
      BrowserSite(host: m['host'] as String? ?? '', rule: m['rule'] as String? ?? 'ask', byAro: byAro, reason: m['reason'] as String?);
}

/// The user's site rules plus ARO's list, and how many rules the user may keep.
class BrowserSiteList {
  final List<BrowserSite> mine;
  final List<BrowserSite> aro;
  final int max;
  const BrowserSiteList({this.mine = const [], this.aro = const [], this.max = 200});
}

/// ARO Bridge (connect your computer) and Workspace mode (aro-studio): ARO Code without GitHub.
class StudioClient {
  final String supabaseFunctionsBaseUrl;
  StudioClient(this.supabaseFunctionsBaseUrl);

  Future<BridgePairing> pairStart() async {
    final out = await _post(supabaseFunctionsBaseUrl, 'aro-bridge', {'action': 'pair_start'});
    final commands = (out['commands'] as Map?) ?? const {};
    return BridgePairing(
      code: out['code'] as String,
      expiresAt: DateTime.tryParse(out['expires_at'] as String? ?? '') ?? DateTime.now().add(const Duration(minutes: 10)),
      macLinux: commands['mac_linux'] as String? ?? '',
      windows: commands['windows'] as String? ?? '',
    );
  }

  Future<List<BridgeComputer>> computers() async {
    final out = await _post(supabaseFunctionsBaseUrl, 'aro-bridge', {'action': 'list'});
    return (out['bridges'] as List? ?? const []).whereType<Map>().map((m) => BridgeComputer.fromMap(Map<String, dynamic>.from(m))).toList();
  }

  Future<void> removeComputer(String id) => _post(supabaseFunctionsBaseUrl, 'aro-bridge', {'action': 'revoke', 'id': id});

  Future<BrowserSiteList> sites() async {
    final out = await _post(supabaseFunctionsBaseUrl, 'aro-bridge', {'action': 'sites'});
    List<BrowserSite> read(Object? v, bool byAro) =>
        (v as List? ?? const []).whereType<Map>().map((m) => BrowserSite.fromMap(Map<String, dynamic>.from(m), byAro: byAro)).toList();
    return BrowserSiteList(mine: read(out['mine'], false), aro: read(out['aro'], true), max: (out['max'] as num?)?.toInt() ?? 200);
  }

  /// Saves a rule; returns the host as the server stored it (lowercase, no www).
  Future<String> setSite(String host, String rule) async {
    final out = await _post(supabaseFunctionsBaseUrl, 'aro-bridge', {'action': 'site_set', 'host': host, 'rule': rule});
    return out['host'] as String? ?? host;
  }

  Future<void> removeSite(String host) => _post(supabaseFunctionsBaseUrl, 'aro-bridge', {'action': 'site_remove', 'host': host});

  /// Streams a Workspace run. Events: status, text, tool, tool_result, image, tools, confirm, error, usage, state, done.
  Stream<AgentEvent> run({
    required String provider,
    required String model,
    required String apiKey,
    String? message,
    bool continueRun = false,
    Map<String, dynamic>? state,
    /// The task's id, sent while the app has no state yet, so a run cut off early is found on the server.
    String? sessionId,
    /// The message is the one a dropped run was cut off on, sent again by Continue (see AgentClient.run).
    bool resend = false,
    /// Answer to a `confirm` event: {'id': callId, 'approve': bool, 'always': bool}.
    Map<String, dynamic>? confirm,
    /// Pictures sent with a new message: [{'mimeType': 'image/png', 'data': base64}].
    List<Map<String, String>> images = const [],
    CancelToken? cancelToken,
  }) async* {
    if (supabaseFunctionsBaseUrl.trim().isEmpty) {
      throw StateError('App was built without SUPABASE_FUNCTIONS_URL. Rebuild with the correct --dart-define.');
    }
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) throw StateError('Sign in first.');
    final client = HttpClient();
    var cancelled = false;
    cancelToken?.onCancel(() {
      cancelled = true;
      client.close(force: true);
    });
    try {
      final request = await client.postUrl(Uri.parse('$supabaseFunctionsBaseUrl/aro-studio'));
      request.headers.contentType = ContentType('application', 'json', charset: 'utf-8');
      request.headers.set('Authorization', 'Bearer ${await user.getIdToken()}');
      request.add(utf8.encode(jsonEncode({
        'provider': provider,
        'model': model,
        'apiKey': apiKey,
        if (message != null && message.trim().isNotEmpty) 'message': message.trim(),
        if (continueRun) 'continue': true,
        // This app starts the next round by itself when `done` says auto (docs/BIG_JOBS.md).
        'autoContinue': true,
        // It shows the card that takes work to another Studio (docs/SHARED_INTELLIGENCE.md).
        'studioHints': true,
        ...SpeechChoice.current.forServer,
        if (state != null) 'state': state,
        if (state == null && sessionId != null) 'sessionId': sessionId,
        if (resend) 'resend': true,
        if (confirm != null) 'confirm': confirm,
        if (images.isNotEmpty) 'images': images,
      })));
      final response = await request.close();
      if (response.statusCode != 200) {
        final body = await response.transform(utf8.decoder).join();
        String error = 'Workspace error (${response.statusCode})';
        try {
          error = (jsonDecode(body) as Map<String, dynamic>)['error'] as String? ?? error;
        } catch (_) {}
        throw HttpException(error);
      }
      var buffer = '';
      await for (final chunk in response.transform(utf8.decoder)) {
        if (cancelled) return;
        buffer += chunk;
        final lines = buffer.split('\n');
        buffer = lines.removeLast();
        for (final line in lines) {
          final trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          final payload = trimmed.substring(5).trim();
          if (payload.isEmpty || payload == '[DONE]') continue;
          try {
            final decoded = jsonDecode(payload) as Map<String, dynamic>;
            yield AgentEvent(decoded['type'] as String? ?? 'status', decoded);
          } on FormatException {
            continue;
          }
        }
      }
    } catch (e) {
      if (cancelled || cancelToken?.isCancelled == true) return;
      rethrow;
    } finally {
      client.close(force: true);
    }
  }
}
