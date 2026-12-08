import 'package:firebase_auth/firebase_auth.dart';

/// The sign-in methods besides email and password. Each is a Firebase Auth provider that has to be switched on in the
/// Firebase console (docs/SIGN_IN.md). On iOS, Apple uses the native Sign in with Apple sheet; Google, Microsoft and
/// GitHub open a secure browser sheet (Firebase's hosted sign-in page), so no extra SDK is needed. On the web they open
/// a popup.
enum SocialProvider {
  google('google.com', 'Google'),
  apple('apple.com', 'Apple'),
  microsoft('microsoft.com', 'Microsoft'),
  github('github.com', 'GitHub');

  final String providerId;
  final String label;
  const SocialProvider(this.providerId, this.label);

  /// The social provider an account signs in with, if any (an email-and-password account has none).
  static SocialProvider? of(User user) {
    for (final info in user.providerData) {
      for (final p in SocialProvider.values) {
        if (p.providerId == info.providerId) return p;
      }
    }
    return null;
  }

  /// The Firebase provider with the scopes ARO needs: the user's email and name, nothing else.
  AuthProvider get authProvider {
    switch (this) {
      case SocialProvider.google:
        return GoogleAuthProvider()
          ..addScope('email')
          ..setCustomParameters({'prompt': 'select_account'});
      case SocialProvider.apple:
        return AppleAuthProvider()
          ..addScope('email')
          ..addScope('name');
      case SocialProvider.microsoft:
        // "common": personal Microsoft accounts (Outlook, Hotmail, Xbox) and work or school accounts.
        return MicrosoftAuthProvider()
          ..addScope('email')
          ..setCustomParameters({'prompt': 'select_account', 'tenant': 'common'});
      case SocialProvider.github:
        return GithubAuthProvider()
          ..addScope('read:user')
          ..addScope('user:email');
    }
  }
}

/// What to tell the user when a social sign-in fails, or null when they simply closed the sheet.
String? socialSignInError(Object error, SocialProvider provider) {
  if (error is FirebaseAuthException) {
    final code = error.code.toLowerCase();
    final message = (error.message ?? '').toLowerCase();
    if (code.contains('cancel') || code.contains('closed-by-user') || message.contains('canceled') || message.contains('cancelled') ||
        message.contains('error 1001')) {
      return null;
    }
    switch (code) {
      case 'account-exists-with-different-credential':
        final email = error.email;
        return 'An ARO AI account already uses ${email ?? 'this email'} with a different sign-in method. '
            'Log in the way you did before (for example with email and password).';
      case 'operation-not-allowed':
        return '${provider.label} sign-in is not switched on yet. Use another method for now.';
      case 'network-request-failed':
        return 'No internet connection. Check your connection and try again.';
      case 'user-disabled':
        return 'This account has been disabled. Contact support from the ARO AI website.';
      case 'popup-blocked':
        return 'Your browser blocked the sign-in window. Allow pop-ups for this site and try again.';
      case 'unauthorized-domain':
        return '${provider.label} sign-in is not set up for this website yet.';
      case 'invalid-credential':
        return '${provider.label} sign-in could not be verified. Please try again.';
    }
    return error.message ?? '${provider.label} sign-in failed (${error.code}).';
  }
  return '${provider.label} sign-in failed: ${error.toString().replaceFirst('Exception: ', '')}';
}
