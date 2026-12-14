//user_settings_repository
import 'package:cloud_firestore/cloud_firestore.dart';
import '../../domain/entities/user_api_keys.dart';
import '../../domain/repositories/user_settings_repository.dart';

class UserSettingsRepositoryImpl implements UserSettingsRepository {
  final FirebaseFirestore _firestore;

  UserSettingsRepositoryImpl(this._firestore);

  @override
  Future<UserApiKeys> getApiKeys(String uid) async {
    final doc = await _firestore.collection('users').doc(uid).get();
    if (!doc.exists || doc.data() == null) return const UserApiKeys();

    final data = doc.data()!;
    if (!data.containsKey('apiKeys') || data['apiKeys'] == null) {
      return const UserApiKeys();
    }

    // Bulletproof cast: forces Firestore's internal map type into a standard Dart Map
    // so it never silently drops your keys during the read process.
    final apiKeysMap = Map<String, dynamic>.from(data['apiKeys'] as Map);
    return UserApiKeys.fromMap(apiKeysMap);
  }

  @override
  Future<void> saveApiKeys(String uid, UserApiKeys apiKeys) async {
    await _firestore.collection('users').doc(uid).set({
      'apiKeys': apiKeys.toMap(),
      'updatedAt': DateTime.now().millisecondsSinceEpoch,
    }, SetOptions(merge: true));
  }

  @override
  Future<bool> getTrainingConsent(String uid) async {
    final doc = await _firestore.collection('users').doc(uid).get();
    return (doc.data()?['trainingConsent'] as bool?) ?? false;
  }

  @override
  Future<void> setTrainingConsent(String uid, bool allowed) async {
    await _firestore.collection('users').doc(uid).set({
      'trainingConsent': allowed,
      'trainingConsentUpdatedAt': DateTime.now().millisecondsSinceEpoch,
    }, SetOptions(merge: true));
  }

  @override
  Future<String?> getThemeMode(String uid) async {
    final doc = await _firestore.collection('users').doc(uid).get();
    final v = doc.data()?['themeMode'];
    return v is String ? v : null;
  }

  @override
  Future<void> setThemeMode(String uid, String mode) async {
    await _firestore.collection('users').doc(uid).set({
      'themeMode': mode,
      'themeModeUpdatedAt': DateTime.now().millisecondsSinceEpoch,
    }, SetOptions(merge: true));
  }

  @override
  Future<bool> getAutoPackages(String uid) async {
    final doc = await _firestore.collection('users').doc(uid).get();
    return (doc.data()?['autoPackages'] as bool?) ?? false;
  }

  @override
  Future<void> setAutoPackages(String uid, bool on) async {
    await _firestore.collection('users').doc(uid).set({
      'autoPackages': on,
      'autoPackagesUpdatedAt': DateTime.now().millisecondsSinceEpoch,
    }, SetOptions(merge: true));
  }
}
