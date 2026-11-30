import 'package:cloud_firestore/cloud_firestore.dart';

import '../../domain/entities/mcp_server.dart';

/// Where the user's connected tool servers are kept.
abstract class McpServersStore {
  Future<List<McpServer>> load(String uid);
  Future<void> save(String uid, List<McpServer> servers);
}

/// The user's connected tool servers, in users/{uid}.mcpServers (only the user can read it).
class McpServersRepository implements McpServersStore {
  final FirebaseFirestore _firestore;
  McpServersRepository(this._firestore);

  @override
  Future<List<McpServer>> load(String uid) async {
    final data = (await _firestore.collection('users').doc(uid).get()).data();
    final raw = data?['mcpServers'];
    if (raw is! List) return const [];
    return raw.whereType<Map>().map((m) => McpServer.fromMap(Map<String, dynamic>.from(m))).where((s) => s.id.isNotEmpty).toList();
  }

  @override
  Future<void> save(String uid, List<McpServer> servers) => _firestore.collection('users').doc(uid).set({
        'mcpServers': servers.map((s) => s.toMap()).toList(),
        'updatedAt': DateTime.now().millisecondsSinceEpoch,
      }, SetOptions(merge: true));
}
