import 'package:hive_flutter/hive_flutter.dart';
import '../../core/constants/app_constants.dart';

/// Lightweight offline cache. Firestore already persists its own cache;
/// this box is specifically for queuing writes that depend on the
/// ai-router Edge Function, which Firestore's offline mode cannot cover.
class LocalCache {
  static Future<void> init() async {
    await Hive.initFlutter();
    await Hive.openBox(AppConstants.pendingWritesBox);
    await Hive.openBox(AppConstants.cacheBoxConversations);
    await Hive.openBox(AppConstants.cacheBoxArtifacts);
    await Hive.openBox(_prefsBox);
  }

  static const _prefsBox = 'prefs';

  /// Whether the welcome screen was already shown on this device.
  /// False when storage isn't open (tests), so the welcome simply shows again.
  static bool get onboardingSeen {
    try {
      return Hive.isBoxOpen(_prefsBox) && Hive.box(_prefsBox).get('onboardingSeen') == true;
    } catch (_) {
      return false;
    }
  }

  /// A one-time flag on this device (false when storage isn't open).
  static bool flag(String key) {
    try {
      return Hive.isBoxOpen(_prefsBox) && Hive.box(_prefsBox).get(key) == true;
    } catch (_) {
      return false;
    }
  }

  static Future<void> setFlag(String key) async {
    try {
      if (Hive.isBoxOpen(_prefsBox)) await Hive.box(_prefsBox).put(key, true);
    } catch (_) {
      // The one-time step just runs again next time; it is safe to repeat.
    }
  }

  /// The theme chosen on this device ('system', 'dark' or 'light'); null when storage isn't open or never set.
  static String? get themeMode {
    try {
      if (!Hive.isBoxOpen(_prefsBox)) return null;
      final v = Hive.box(_prefsBox).get('themeMode');
      return v is String ? v : null;
    } catch (_) {
      return null;
    }
  }

  static Future<void> setThemeMode(String mode) async {
    try {
      if (Hive.isBoxOpen(_prefsBox)) await Hive.box(_prefsBox).put('themeMode', mode);
    } catch (_) {
      // Only means the choice is not remembered on this device; the account copy still is.
    }
  }

  /// Whether the phone gives a light tap under the finger (core/services/haptics.dart); on until the user switches it off.
  static bool get haptics {
    try {
      return !Hive.isBoxOpen(_prefsBox) || Hive.box(_prefsBox).get('haptics') != false;
    } catch (_) {
      return true;
    }
  }

  static Future<void> setHaptics(bool on) async {
    try {
      if (Hive.isBoxOpen(_prefsBox)) await Hive.box(_prefsBox).put('haptics', on);
    } catch (_) {
      // Only means the choice is not remembered on this device.
    }
  }

  /// The voice and language chosen on this device (core/l10n/speech_choice.dart).
  static Map? get speech {
    try {
      if (!Hive.isBoxOpen(_prefsBox)) return null;
      final v = Hive.box(_prefsBox).get('speech');
      return v is Map ? v : null;
    } catch (_) {
      return null;
    }
  }

  static Future<void> setSpeech(Map<String, dynamic> speech) async {
    try {
      if (Hive.isBoxOpen(_prefsBox)) await Hive.box(_prefsBox).put('speech', speech);
    } catch (_) {
      // Only means the choice is not remembered on this device; the account copy still is.
    }
  }

  static Future<void> markOnboardingSeen() async {
    try {
      if (Hive.isBoxOpen(_prefsBox)) await Hive.box(_prefsBox).put('onboardingSeen', true);
    } catch (_) {
      // Only means the welcome screen shows once more.
    }
  }

  static Box get pendingWrites => Hive.box(AppConstants.pendingWritesBox);
  static Box get conversationsCache => Hive.box(AppConstants.cacheBoxConversations);
  static Box get artifactsCache => Hive.box(AppConstants.cacheBoxArtifacts);

  static Future<void> queuePendingWrite(String key, Map<String, dynamic> payload) {
    return pendingWrites.put(key, payload);
  }

  static Future<void> clearPendingWrite(String key) {
    return pendingWrites.delete(key);
  }

  static Map<String, dynamic> allPendingWrites() {
    return Map<String, dynamic>.from(pendingWrites.toMap());
  }
}
