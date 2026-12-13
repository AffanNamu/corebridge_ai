import 'package:cloud_firestore/cloud_firestore.dart';

import '../../domain/entities/mcp_server.dart';

/// Where older app versions kept the user's tool servers. Read once to move them to ARO's server
/// (moveToolServersToAro), then cleared; nothing new is saved here.
abstract class McpServersStore {
  Future<List<McpServer>> load(String uid);
  Future<void> clear(String uid);
}

/// The old copy, in users/{uid}.mcpServers.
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
  Future<void> clear(String uid) => _firestore.collection('users').doc(uid).set({'mcpServers': FieldValue.delete()}, SetOptions(merge: true));
}
