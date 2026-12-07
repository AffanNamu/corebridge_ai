import 'package:cloud_firestore/cloud_firestore.dart';

import '../../core/constants/app_constants.dart';
import '../../domain/entities/agent_session.dart';
import '../../domain/repositories/agent_session_repository.dart';

class AgentSessionRepositoryImpl implements AgentSessionRepository {
  final FirebaseFirestore _firestore;

  AgentSessionRepositoryImpl(this._firestore);

  CollectionReference<Map<String, dynamic>> get _sessions =>
      _firestore.collection(AppConstants.agentSessionsCollection);

  @override
  Stream<List<AgentSession>> watchSessions(String ownerId, String repoOwner, String repoName) {
    // Equality filters only: Firestore serves this without a composite index,
    // so history works even where firestore.indexes.json was never deployed.
    // Newest first is sorted here instead of with orderBy.
    return _sessions
        .where('ownerId', isEqualTo: ownerId)
        .where('repoFullName', isEqualTo: '$repoOwner/$repoName')
        .snapshots()
        .map((snap) => newestFirst(snap.docs.map((d) => AgentSession.fromMap(d.id, d.data()))));
  }

  @override
  Stream<List<AgentSession>> watchAllSessions(String ownerId) {
    return _sessions
        .where('ownerId', isEqualTo: ownerId)
        .snapshots()
        .map((snap) => newestFirst(
            snap.docs.where((d) => d.data()['kind'] != 'workspace').map((d) => AgentSession.fromMap(d.id, d.data())),
            limit: 200));
  }

  /// The [limit] most recently updated sessions, newest first.
  static List<AgentSession> newestFirst(Iterable<AgentSession> sessions, {int limit = 50}) {
    final list = sessions.toList()..sort((a, b) => b.updatedAt.compareTo(a.updatedAt));
    return list.length > limit ? list.sublist(0, limit) : list;
  }

  @override
  Future<AgentSession?> getSession(String id) async {
    final doc = await _sessions.doc(id).get();
    if (!doc.exists || doc.data() == null) return null;
    return AgentSession.fromMap(doc.id, doc.data()!);
  }

  @override
  Future<AgentSession> save(AgentSession session) async {
    if (session.id.isEmpty) {
      final ref = await _sessions.add(session.toMap());
      return session.copyWith(id: ref.id);
    }
    await _sessions.doc(session.id).set(session.toMap());
    return session;
  }

  @override
  Future<void> delete(String id) => _sessions.doc(id).delete();
}
