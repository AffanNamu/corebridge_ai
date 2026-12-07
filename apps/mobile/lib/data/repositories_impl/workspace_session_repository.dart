import 'package:cloud_firestore/cloud_firestore.dart';

import '../../core/constants/app_constants.dart';
import '../../domain/entities/workspace_session.dart';

/// Workspace sessions (ARO Code "Create with tools"), in agentSessions with kind "workspace".
class WorkspaceSessionRepository {
  final FirebaseFirestore _firestore;
  WorkspaceSessionRepository(this._firestore);

  CollectionReference<Map<String, dynamic>> get _sessions => _firestore.collection(AppConstants.agentSessionsCollection);

  /// Newest first. Equality filters only, so no composite index is needed.
  Stream<List<WorkspaceSession>> watch(String ownerId) => _sessions
      .where('ownerId', isEqualTo: ownerId)
      .where('kind', isEqualTo: 'workspace')
      .snapshots()
      .map((snap) => snap.docs.map((d) => WorkspaceSession.fromMap(d.id, d.data())).toList()
        ..sort((a, b) => b.updatedAt.compareTo(a.updatedAt)));

  Future<WorkspaceSession> save(WorkspaceSession s) async {
    if (s.id.isEmpty) {
      final ref = await _sessions.add(s.toMap());
      return s.copyWith(id: ref.id);
    }
    await _sessions.doc(s.id).set(s.toMap());
    return s;
  }

  Future<void> delete(String id) => _sessions.doc(id).delete();
}
