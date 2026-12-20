import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

import '../../domain/entities/user_api_keys.dart';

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

  /// Saves the user's own key for an AI provider on the server, after the provider accepts it.
  /// The key is never returned; the result has its last four characters and the models it can use.
  /// [region] is for Amazon Bedrock (an AWS region such as us-east-1).
  Future<SavedProviderKey> saveProviderKey(String provider, String key, {String? region}) async => SavedProviderKey.fromMap(
      Map<String, dynamic>.from((await _call('provider_save', {'provider': provider, 'key': key, if (region != null) 'region': region}))['key'] as Map));

  Future<bool> removeProviderKey(String provider) async => (await _call('provider_remove', {'provider': provider}))['removed'] == true;

  /// The one-time move of keys the app kept in Firestore. Returns the providers that moved.
  Future<List<String>> moveProviderKeys(Map<String, String> keys) async =>
      ((await _call('provider_move', {'keys': keys}))['moved'] as List? ?? const []).map((p) => p.toString()).toList();
}

/// A provider key as the server describes it: never the key itself.
class SavedProviderKey {
  final String provider;
  final String hint;
  final List<String> models;
  final List<String> visionModels;

  const SavedProviderKey({required this.provider, required this.hint, this.models = const [], this.visionModels = const []});

  factory SavedProviderKey.fromMap(Map<String, dynamic> m) {
    final profile = m['profile'] is Map ? Map<String, dynamic>.from(m['profile'] as Map) : const <String, dynamic>{};
    List<String> list(Object? v) => v is List ? v.map((e) => e.toString()).toList() : const [];
    return SavedProviderKey(
      provider: m['provider'] as String? ?? '',
      hint: m['hint'] as String? ?? '',
      models: list(profile['models']),
      visionModels: list(profile['visionModels']),
    );
  }
}

/// Moves keys the app still keeps in Firestore to the server, then clears them from Firestore.
/// Safe to call often: it does nothing when there is nothing left to move.
Future<UserApiKeys> moveProviderKeysToServer({
  required AroKeysClient client,
  required Future<void> Function(UserApiKeys) save,
  required UserApiKeys keys,
}) async {
  final local = <String, String>{
    for (final p in const ['claude', 'openai', 'gemini', 'qwen'])
      if ((keys.forProvider(p) ?? '').trim().isNotEmpty) p: keys.forProvider(p)!.trim(),
  };
  if (local.isEmpty) return keys;
  final moved = await client.moveProviderKeys(local);
  if (moved.isEmpty) return keys;
  var updated = keys;
  for (final p in moved) {
    final key = local[p]!;
    updated = updated.withServerKey(p, key.length > 4 ? key.substring(key.length - 4) : key);
  }
  await save(updated);
  return updated;
}
