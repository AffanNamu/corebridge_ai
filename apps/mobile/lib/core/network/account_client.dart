import 'dart:convert';
import 'dart:io';

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';

import '../../data/remote/firebase/social_sign_in.dart';

/// Calls the aro-account Edge Function: "Delete my account" (server side) and "Contact us".
class AccountClient {
  final String supabaseFunctionsBaseUrl;

  AccountClient(this.supabaseFunctionsBaseUrl);

  static const topics = {'privacy': 'My data and privacy', 'account': 'My account', 'billing': 'Plans and credits', 'bug': 'Something is broken', 'other': 'Something else'};

  Future<Map<String, dynamic>> _call(String action, [Map<String, dynamic> payload = const {}]) async {
    if (supabaseFunctionsBaseUrl.trim().isEmpty) {
      throw StateError('App was built without SUPABASE_FUNCTIONS_URL. Rebuild with the correct --dart-define.');
    }
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) throw StateError('Sign in first.');
    final client = HttpClient();
    try {
      final request = await client.postUrl(Uri.parse('$supabaseFunctionsBaseUrl/aro-account'));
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
      if (response.statusCode != 200) throw HttpException(decoded['error'] as String? ?? 'Request failed (${response.statusCode})');
      return decoded;
    } finally {
      client.close(force: true);
    }
  }

  /// Deletes everything ARO keeps about the user on the server (database rows, files, attached images).
  Future<void> deleteServerData() => _call('delete', {'confirm': 'DELETE'});

  Future<void> contact({required String topic, required String message, String? email}) =>
      _call('contact', {'topic': topic, 'message': message, if (email != null && email.trim().isNotEmpty) 'email': email.trim()});
}

/// The Firestore collections whose documents carry `ownerId`, and the sub-collections to empty first (firestore.rules).
const ownedCollections = {
  'conversations': ['items'],
  'artifacts': ['versions'],
  'files': <String>[],
  'projects': <String>[],
  'agentSessions': <String>[],
};

/// Deletes the user's Firestore data: every document they own (sub-collections first, because the rules check the
/// parent) and their profile. Returns how many documents were deleted. Safe to repeat.
Future<int> deleteFirestoreData(FirebaseFirestore fs, String uid) async {
  var n = 0;
  Future<void> wipe(Query<Map<String, dynamic>> q) async {
    while (true) {
      final page = await q.limit(400).get();
      if (page.docs.isEmpty) return;
      final batch = fs.batch();
      for (final d in page.docs) {
        batch.delete(d.reference);
      }
      await batch.commit();
      n += page.docs.length;
    }
  }

  for (final entry in ownedCollections.entries) {
    final owned = await fs.collection(entry.key).where('ownerId', isEqualTo: uid).get();
    for (final doc in owned.docs) {
      for (final sub in entry.value) {
        await wipe(doc.reference.collection(sub));
      }
    }
    await wipe(fs.collection(entry.key).where('ownerId', isEqualTo: uid));
  }
  final profile = fs.collection('users').doc(uid);
  if ((await profile.get()).exists) {
    await profile.delete();
    n++;
  }
  return n;
}

/// The whole "Delete my account": the server's data, then Firestore, then the sign-in itself. Each step can be repeated,
/// so if the last one asks the user to sign in again, running this again after that finishes the job.
/// Throws [FirebaseAuthException] with code `requires-recent-login` when Firebase wants a fresh sign-in first and the
/// account signs in with email and password (a social account is asked to confirm with its provider here instead).
///
/// An Apple account also has ARO's access revoked at Apple, as App Store Review Guideline 5.1.1(v) requires: the user
/// confirms with Apple once more, which gives a fresh authorization code to revoke with.
Future<void> deleteAccount({
  required AccountClient server,
  required FirebaseFirestore fs,
  required FirebaseAuth auth,
  Future<UserCredential> Function(User user, SocialProvider provider)? reauthenticate,
}) async {
  final user = auth.currentUser;
  if (user == null) throw StateError('Sign in first.');
  final social = SocialProvider.of(user);
  final confirm = reauthenticate ?? (User u, SocialProvider p) => u.reauthenticateWithProvider(p.authProvider);
  await server.deleteServerData();
  await deleteFirestoreData(fs, user.uid);
  if (social == SocialProvider.apple) {
    final fresh = await confirm(user, social!);
    final code = fresh.additionalUserInfo?.authorizationCode;
    if (code != null) await auth.revokeTokenWithAuthorizationCode(code);
  }
  try {
    await user.delete();
  } on FirebaseAuthException catch (e) {
    if (e.code != 'requires-recent-login' || social == null) rethrow;
    await confirm(user, social);
    await user.delete();
  }
}
