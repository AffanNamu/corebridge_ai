import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

import '../../domain/entities/aro_connection.dart';
import '../../domain/entities/github_repo.dart';
import '../../domain/repositories/user_settings_repository.dart';

/// Calls the aro-connect Edge Function: the user's connected accounts on code hosts and deploy platforms
/// (docs/DEVELOPER_PLATFORM_INTEGRATIONS.md). Keys are checked and kept encrypted on ARO's server; the app only
/// sees the account name, what it can do, and whether it still works.
class ConnectClient {
  final String supabaseFunctionsBaseUrl;

  ConnectClient(this.supabaseFunctionsBaseUrl);

  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic> payload = const {}]) async {
    if (supabaseFunctionsBaseUrl.trim().isEmpty) {
      throw StateError('App was built without SUPABASE_FUNCTIONS_URL. Rebuild with the correct --dart-define.');
    }
    final user = FirebaseAuth.instance.currentUser;
    if (user == null && action != 'providers') throw StateError('Sign in first.');
    final client = HttpClient();
    try {
      final request = await client.postUrl(Uri.parse('$supabaseFunctionsBaseUrl/aro-connect'));
      request.headers.contentType = ContentType('application', 'json', charset: 'utf-8');
      if (user != null) request.headers.set('Authorization', 'Bearer ${await user.getIdToken()}');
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
        throw ConnectException(response.statusCode, decoded['error'] as String? ?? 'Request failed (${response.statusCode})',
            code: decoded['code'] as String?);
      }
      return decoded;
    } on SocketException {
      throw const ConnectException(0, "Can't reach ARO. Check your connection.");
    } finally {
      client.close(force: true);
    }
  }

  /// Every platform ARO knows, and whether it can be connected yet.
  Future<List<PlatformInfo>> providers() async => (await catalog()).providers;

  /// The platforms, and whether one-tap Connect GitHub (ARO's GitHub App) is set up on the server.
  /// [githubAppUrl] is GitHub's page for choosing which repositories the app may use.
  Future<({List<PlatformInfo> providers, bool githubApp, Uri? githubAppUrl})> catalog() async {
    final out = await call('providers');
    final appUrl = out['githubAppUrl'];
    return (
      providers: (out['providers'] as List? ?? const []).map((p) => PlatformInfo.fromMap(Map<String, dynamic>.from(p as Map))).toList(),
      githubApp: out['githubApp'] == true,
      githubAppUrl: appUrl is String && appUrl.startsWith('https://github.com/') ? Uri.parse(appUrl) : null,
    );
  }

  /// One-tap Connect GitHub: the address to open in the browser. GitHub asks which repositories ARO may use and to
  /// allow ARO, then sends the browser back to ARO's server, which saves the connection. Valid for 15 minutes.
  Future<Uri> githubStart() async => Uri.parse((await call('github_start'))['url'] as String);

  Future<List<AroConnection>> list({String? kind}) async =>
      ((await call('list', {if (kind != null) 'kind': kind}))['connections'] as List? ?? const [])
          .map((c) => AroConnection.fromMap(Map<String, dynamic>.from(c as Map)))
          .toList();

  /// Checks the token with the platform, then keeps it on the server. Returns the connection and what it can do.
  Future<({AroConnection connection, Map<String, CapabilityEntry> capabilities})> connect(String provider, String token, {String? host}) async {
    final out = await call('connect', {'provider': provider, 'token': token.trim(), if (host != null) 'host': host});
    return (
      connection: AroConnection.fromMap(Map<String, dynamic>.from(out['connection'] as Map)),
      capabilities: capabilitiesFrom(out['capabilities'])
    );
  }

  /// Whether the platform still accepts the saved key.
  Future<bool> test(String id) async => (await call('test', {'id': id}))['ok'] == true;

  Future<void> disconnect(String id) async => call('disconnect', {'id': id});

  /// What the connection can do (on one repository when [owner] and [name] are given).
  Future<Map<String, CapabilityEntry>> capabilities(String id, {String? owner, String? name}) async => capabilitiesFrom((await call('capabilities', {
        'id': id,
        if (owner != null && name != null) 'repo': {'owner': owner, 'name': name}
      }))['capabilities']);

  /// Repositories the user can push to through [connection] (any code host).
  Future<List<GitHubRepo>> repos(AroConnection connection, {int page = 1}) async =>
      ((await call('repos', {'id': connection.id, 'page': page}))['repos'] as List? ?? const [])
          .map((r) => GitHubRepo.fromConnect(Map<String, dynamic>.from(r as Map), connectionId: connection.id))
          .toList();

  /// A new repository in the user's own account on [connection]'s host.
  Future<GitHubRepo> createRepo(AroConnection connection, {required String name, String? description, bool isPrivate = true}) async {
    final out = await call('create_repo', {
      'id': connection.id,
      'name': name,
      'private': isPrivate,
      if (description != null && description.isNotEmpty) 'description': description,
    });
    return GitHubRepo.fromConnect(Map<String, dynamic>.from(out['repo'] as Map), connectionId: connection.id);
  }

  /// The connection to use for [repo]: the one it was listed with, else the user's account on its host.
  Future<AroConnection?> forRepo(String uid, UserSettingsRepository settings, GitHubRepo repo) async {
    if (repo.isGitHub) return github(uid, settings);
    final all = (await list(kind: 'source')).where((c) => c.provider == repo.provider).toList();
    for (final c in all) {
      if (c.id == repo.connectionId) return c;
    }
    for (final c in all) {
      if (c.host == repo.host) return c;
    }
    return null;
  }

  /// One of the GitHub calls the app makes for the user, made by ARO's server with the saved key.
  Future<({int status, dynamic data})> githubCall(String id, String method, String path, [Map<String, dynamic>? body]) async {
    final out = await call('github_call', {'id': id, 'method': method, 'path': path, if (body != null) 'body': body});
    return (status: (out['status'] as num?)?.toInt() ?? 0, data: out['data']);
  }

  /// The user's GitHub connection. The first time, a token saved by an older version of the app (in the account
  /// settings) is moved to the server and removed from the settings.
  Future<AroConnection?> github(String uid, UserSettingsRepository settings) async {
    final existing = (await list(kind: 'source')).where((c) => c.provider == 'github').toList();
    if (existing.isNotEmpty) return existing.first;
    final keys = await settings.getApiKeys(uid);
    final old = keys.github?.trim() ?? '';
    if (old.isEmpty) return null;
    try {
      final made = await connect('github', old);
      await settings.saveApiKeys(uid, keys.copyWith(github: '', githubLogin: ''));
      return made.connection;
    } on ConnectException catch (e) {
      // GitHub no longer accepts the old token: forget it, so the user is asked to connect again.
      if (e.statusCode == 400) await settings.saveApiKeys(uid, keys.copyWith(github: '', githubLogin: ''));
      rethrow;
    }
  }
}

class ConnectException implements Exception {
  final int statusCode;
  final String message;

  /// A machine-readable reason, e.g. "sign_in" (the tool server wants a sign-in).
  final String? code;
  const ConnectException(this.statusCode, this.message, {this.code});

  @override
  String toString() => message;
}
