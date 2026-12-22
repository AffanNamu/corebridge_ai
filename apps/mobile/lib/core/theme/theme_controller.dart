import 'dart:async';

import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../data/local/local_cache.dart';
import '../di/providers.dart';
import 'app_theme.dart';

/// The user's theme choice: follow the device, or always dark, or always light.
enum AroThemeChoice {
  system('System default', ThemeMode.system, Icons.brightness_auto_rounded),
  dark('Dark', ThemeMode.dark, Icons.dark_mode_rounded),
  light('Light', ThemeMode.light, Icons.light_mode_rounded);

  final String label;
  final ThemeMode mode;
  final IconData icon;
  const AroThemeChoice(this.label, this.mode, this.icon);

  static AroThemeChoice parse(String? v) => values.firstWhere((c) => c.name == v, orElse: () => AroThemeChoice.system);
}

/// Holds the theme choice. It is saved on the device (so it is there before sign-in, on the next launch) and on the
/// account (users/{uid}.themeMode), so the same choice follows the user to their other devices.
class ThemeController extends StateNotifier<AroThemeChoice> {
  ThemeController(this._ref) : super(AroThemeChoice.parse(LocalCache.themeMode)) {
    _auth = _ref.listen<AsyncValue<User?>>(authStateProvider, (_, next) {
      final uid = next.valueOrNull?.uid;
      if (uid != null) unawaited(_pullFromAccount(uid));
    }, fireImmediately: true);
  }

  final Ref _ref;
  ProviderSubscription<AsyncValue<User?>>? _auth;

  /// Picks a theme: applies at once (no restart), then saves it here and on the account.
  Future<void> choose(AroThemeChoice choice) async {
    state = choice;
    await LocalCache.setThemeMode(choice.name);
    final uid = _ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    try {
      await _ref.read(userSettingsRepositoryProvider).setThemeMode(uid, choice.name);
    } catch (_) {
      // Offline or signed out mid-way: the device copy still holds; the account catches up next time.
    }
  }

  /// After sign-in, the account's choice wins (it is the one the user made last on any device).
  Future<void> _pullFromAccount(String uid) async {
    try {
      final remote = await _ref.read(userSettingsRepositoryProvider).getThemeMode(uid);
      if (remote == null || !mounted) return;
      final choice = AroThemeChoice.parse(remote);
      if (choice != state) state = choice;
      await LocalCache.setThemeMode(choice.name);
    } catch (_) {
      // Keep the device's choice.
    }
  }

  @override
  void dispose() {
    _auth?.close();
    super.dispose();
  }
}

final themeControllerProvider = StateNotifierProvider<ThemeController, AroThemeChoice>((ref) => ThemeController(ref));

/// Sits just under MaterialApp: keeps [AppColors] on the active theme's palette and, when the theme or the app's language
/// changes, rebuilds every widget in place (state, scroll positions and the open screen are kept), so the switch needs no
/// restart.
class AroThemeScope extends StatefulWidget {
  final Widget child;

  /// The language of the texts on the screen (core/l10n/tr.dart).
  final String language;
  const AroThemeScope({super.key, this.language = '', required this.child});

  @override
  State<AroThemeScope> createState() => _AroThemeScopeState();
}

class _AroThemeScopeState extends State<AroThemeScope> {
  late String _language = widget.language;

  @override
  Widget build(BuildContext context) {
    final palette = AroPalette.of(Theme.of(context).brightness);
    if (!identical(palette, AppColors.palette) || _language != widget.language) {
      AppColors.use(palette);
      _language = widget.language;
      // Widgets read AppColors and the language directly, so mark every one below for a rebuild.
      void rebuild(Element e) {
        e.markNeedsBuild();
        e.visitChildren(rebuild);
      }

      (context as Element).visitChildren(rebuild);
    }
    return widget.child;
  }
}
