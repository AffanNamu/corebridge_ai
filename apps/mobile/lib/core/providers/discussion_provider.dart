// ARO Discuss: the text under discussion in the open chat, saved on the conversation (conversations/{id}.discussion),
// so reopening the chat from History brings it back. Older apps ignore the field.

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../../domain/entities/discussion.dart';
import '../di/providers.dart';

class DiscussionStore {
  final FirebaseFirestore? _firestore;
  DiscussionStore(this._firestore);

  static bool savable(String? conversationId) => conversationId != null && conversationId.isNotEmpty && !conversationId.startsWith('local-');

  Future<Discussion?> load(String conversationId) async {
    if (!savable(conversationId)) return null;
    final doc = await _firestore!.collection('conversations').doc(conversationId).get();
    return Discussion.fromMap(doc.data()?['discussion']);
  }

  /// Saves the discussion (null removes it from the conversation).
  Future<void> save(String? conversationId, Discussion? d) async {
    if (!savable(conversationId)) return;
    final ref = _firestore!.collection('conversations').doc(conversationId);
    if (d == null) {
      await ref.update({'discussion': FieldValue.delete()});
    } else {
      await ref.set({'discussion': d.toMap()}, SetOptions(merge: true));
    }
  }
}

final discussionStoreProvider = Provider<DiscussionStore>((ref) => DiscussionStore(ref.watch(firestoreProvider)));

/// The text being discussed in the open chat, or null.
final activeDiscussionProvider = StateProvider<Discussion?>((ref) => null);

/// Text waiting to be discussed (from Library, Artifacts or "Discuss this"): the chat opens the Discuss sheet with it.
final discussPrefillProvider = StateProvider<String?>((ref) => null);
