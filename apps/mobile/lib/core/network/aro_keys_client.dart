import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

/// An ARO API key, as listed (the key itself is shown only once, when it is made).
class AroApiKey {
  final String id;
  final String name;
  final String prefix;
  final DateTime? createdAt;
  final DateTime? lastUsedAt;

  const AroApiKey({required this.id, required this.name, required this.prefix, this.createdAt, this.lastUsedAt});

  factory AroApiKey.fromMap(Map<String, dynamic> m) => AroApiKey(
        id: m['id'] as String,
        name: m['name'] as String? ?? 'API key',
        prefix: m['prefix'] as String? ?? 'aro_sk_',
        createdAt: DateTime.tryParse(m['created_at'] as String? ?? '')?.toLocal(),
        lastUsedAt: DateTime.tryParse(m['last_used_at'] as String? ?? '')?.toLocal(),
      );
}

/// Calls the aro-keys Edge Function: ARO API keys for @aro on GitHub.
class AroKeysClient {
  final String supabaseFunctionsBaseUrl;

  AroKeysClient(this.supabaseFunctionsBaseUrl);

  Future<Map<String, dynamic>> _call(String action, [Map<String, dynamic> payload = const {}]) async {
    if (supabaseFunctionsBaseUrl.trim().isEmpty) {
      throw StateError('App was built without SUPABASE_FUNCTIONS_URL. Rebuild with the correct --dart-define.');
    }
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) throw StateError('Sign in first.');
    final client = HttpClient();
    try {
      final request = await client.postUrl(Uri.parse('$supabaseFunctionsBaseUrl/aro-keys'));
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

  Future<List<AroApiKey>> list() async =>
      ((await _call('list'))['keys'] as List? ?? const []).map((k) => AroApiKey.fromMap(Map<String, dynamic>.from(k as Map))).toList();

  /// A new key and its secret (shown only now).
  Future<({AroApiKey key, String secret})> create(String name) async {
    final out = await _call('create', {'name': name});
    return (key: AroApiKey.fromMap(Map<String, dynamic>.from(out['key'] as Map)), secret: out['secret'] as String);
  }

  Future<bool> revoke(String id) async => (await _call('revoke', {'id': id}))['revoked'] == true;
}
