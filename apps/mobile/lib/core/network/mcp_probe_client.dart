import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

import '../../domain/entities/mcp_server.dart';

class McpToolInfo {
  final String name;
  final String description;
  final bool readOnly;
  const McpToolInfo({required this.name, required this.description, required this.readOnly});
}

/// Calls aro-mcp to check a tool server before it is saved.
class McpProbeClient {
  final String supabaseFunctionsBaseUrl;
  McpProbeClient(this.supabaseFunctionsBaseUrl);

  Future<({String serverName, List<McpToolInfo> tools})> probe(McpServer server) async {
    if (supabaseFunctionsBaseUrl.trim().isEmpty) {
      throw StateError('App was built without SUPABASE_FUNCTIONS_URL. Rebuild with the correct --dart-define.');
    }
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) throw StateError('Sign in first.');
    final client = HttpClient();
    try {
      final request = await client.postUrl(Uri.parse('$supabaseFunctionsBaseUrl/aro-mcp'));
      request.headers.contentType = ContentType('application', 'json', charset: 'utf-8');
      request.headers.set('Authorization', 'Bearer ${await user.getIdToken()}');
      request.add(utf8.encode(jsonEncode({'action': 'probe', 'server': server.toRequest()})));
      final response = await request.close();
      final body = await response.transform(utf8.decoder).join();
      Map<String, dynamic> decoded;
      try {
        decoded = jsonDecode(body) as Map<String, dynamic>;
      } catch (_) {
        decoded = {};
      }
      if (response.statusCode != 200) throw HttpException(decoded['error'] as String? ?? 'Request failed (${response.statusCode})');
      final info = Map<String, dynamic>.from(decoded['server'] as Map? ?? {});
      final tools = (decoded['tools'] as List? ?? const [])
          .map((t) => Map<String, dynamic>.from(t as Map))
          .map((t) => McpToolInfo(name: t['name'] as String, description: t['description'] as String? ?? '', readOnly: t['readOnly'] == true))
          .toList();
      return (serverName: (info['name'] as String?)?.isNotEmpty == true ? info['name'] as String : server.name, tools: tools);
    } finally {
      client.close(force: true);
    }
  }
}
