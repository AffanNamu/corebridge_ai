import '../entities/user_api_keys.dart';

abstract class UserSettingsRepository {
  Future<UserApiKeys> getApiKeys(String uid);
  Future<void> saveApiKeys(String uid, UserApiKeys apiKeys);

  /// Whether the user allows their ARO 1.5 chats to be used to train ARO.
  Future<bool> getTrainingConsent(String uid);
  Future<void> setTrainingConsent(String uid, bool allowed);

  /// The user's theme choice ('system', 'dark' or 'light'), synced across their devices. Null when never set.
  Future<String?> getThemeMode(String uid);
  Future<void> setThemeMode(String uid, String mode);

  /// ARO Code: new packages with no warning signs install without asking (docs/ARO_ENVIRONMENTS.md 2.5). Off by default.
  Future<bool> getAutoPackages(String uid);
  Future<void> setAutoPackages(String uid, bool on);
}
