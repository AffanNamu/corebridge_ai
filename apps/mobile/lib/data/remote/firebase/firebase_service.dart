import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/foundation.dart' show kIsWeb;
import 'social_sign_in.dart';

class FirebaseService {
  final FirebaseAuth auth;
  final FirebaseFirestore firestore;

  FirebaseService({FirebaseAuth? auth, FirebaseFirestore? firestore})
      : auth = auth ?? FirebaseAuth.instance,
        firestore = firestore ?? FirebaseFirestore.instance;

  String? get currentUserId => auth.currentUser?.uid;

  Stream<User?> get authStateChanges => auth.authStateChanges();

  Future<UserCredential> signInWithEmail(String email, String password) {
    return auth.signInWithEmailAndPassword(email: email, password: password);
  }

  Future<UserCredential> registerWithEmail(String email, String password) {
    return auth.createUserWithEmailAndPassword(email: email, password: password);
  }

  /// Google, Apple, Microsoft or GitHub: a sheet on iOS and Android, a popup on the web. A first sign-in creates the
  /// account, so there is no separate sign-up.
  Future<UserCredential> signInWithSocial(SocialProvider provider) {
    return kIsWeb ? auth.signInWithPopup(provider.authProvider) : auth.signInWithProvider(provider.authProvider);
  }

  Future<void> signOut() => auth.signOut();
}
