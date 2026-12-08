import 'package:corebridge_mobile/data/remote/firebase/social_sign_in.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('each social method is the Firebase provider it names, asking only for email and name', () {
    expect(SocialProvider.values.map((p) => p.providerId), ['google.com', 'apple.com', 'microsoft.com', 'github.com']);
    for (final p in SocialProvider.values) {
      expect(p.authProvider.providerId, p.providerId);
    }
    final ms = SocialProvider.microsoft.authProvider as MicrosoftAuthProvider;
    expect(ms.parameters['tenant'], 'common', reason: 'personal and work Microsoft accounts');
    expect((SocialProvider.github.authProvider as GithubAuthProvider).scopes, ['read:user', 'user:email']);
    expect((SocialProvider.apple.authProvider as AppleAuthProvider).scopes, ['email', 'name']);
  });

  test('closing the sheet is not an error; other failures say what to do', () {
    for (final code in ['web-context-canceled', 'web-context-cancelled', 'canceled', 'popup-closed-by-user', 'cancelled-popup-request']) {
      expect(socialSignInError(FirebaseAuthException(code: code), SocialProvider.google), isNull, reason: code);
    }
    expect(socialSignInError(FirebaseAuthException(code: 'unknown', message: 'The operation couldn’t be completed. (com.apple.AuthenticationServices.AuthorizationError error 1001.)'), SocialProvider.apple), isNull);
    expect(socialSignInError(FirebaseAuthException(code: 'operation-not-allowed'), SocialProvider.github), contains('GitHub sign-in is not switched on'));
    expect(socialSignInError(FirebaseAuthException(code: 'account-exists-with-different-credential', email: 'a@b.co'), SocialProvider.microsoft),
        contains('a@b.co with a different sign-in method'));
    expect(socialSignInError(FirebaseAuthException(code: 'network-request-failed'), SocialProvider.apple), contains('No internet'));
    expect(socialSignInError(Exception('boom'), SocialProvider.google), 'Google sign-in failed: boom');
  });
}
