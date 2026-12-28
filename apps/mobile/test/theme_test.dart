import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/studios/studio_catalog.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/theme_controller.dart';
import 'package:corebridge_mobile/data/remote/firebase/firebase_service.dart';
import 'package:corebridge_mobile/domain/entities/user_api_keys.dart';
import 'package:corebridge_mobile/domain/repositories/user_settings_repository.dart';
import 'package:corebridge_mobile/presentation/widgets/aro_ui.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'pictures.dart';

class _User implements User {
  @override
  final String uid;
  _User(this.uid);
  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}

class _Firebase implements FirebaseService {
  String? uid;
  _Firebase(this.uid);
  @override
  String? get currentUserId => uid;
  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}

class _Settings implements UserSettingsRepository {
  final saved = <String, String>{};
  String? remote;
  _Settings({this.remote});
  @override
  Future<String?> getThemeMode(String uid) async => remote;
  @override
  Future<void> setThemeMode(String uid, String mode) async => saved[uid] = mode;
  @override
  Future<UserApiKeys> getApiKeys(String uid) async => const UserApiKeys();
  @override
  Future<void> saveApiKeys(String uid, UserApiKeys apiKeys) async {}
  @override
  Future<bool> getTrainingConsent(String uid) async => false;
  @override
  Future<void> setTrainingConsent(String uid, bool allowed) async {}
  @override
  Future<bool> getAutoPackages(String uid) async => false;
  @override
  Future<void> setAutoPackages(String uid, bool on) async {}
}

/// Paints with AppColors and counts taps, so a test can see both the colour and that state survives a theme switch.
class _Probe extends StatefulWidget {
  const _Probe();
  @override
  State<_Probe> createState() => _ProbeState();
}

class _ProbeState extends State<_Probe> {
  int taps = 0;
  @override
  Widget build(BuildContext context) => GestureDetector(
        onTap: () => setState(() => taps++),
        child: Container(key: const ValueKey('probe'), color: AppColors.canvas, child: Text('taps $taps', style: TextStyle(color: AppColors.textPrimary))),
      );
}

Widget _app(ThemeMode mode, {Widget home = const _Probe()}) => MaterialApp(
      theme: AppTheme.light(),
      darkTheme: AppTheme.dark(),
      themeMode: mode,
      themeAnimationDuration: Duration.zero,
      builder: (context, child) => AroThemeScope(child: child!),
      home: Scaffold(body: home),
    );

Color _probeColour(WidgetTester t) => (t.widget(find.byKey(const ValueKey('probe'))) as Container).color!;

void main() {
  tearDown(() => AppColors.use(AroPalette.dark));

  test('both themes use the brand colours from the spec', () {
    expect(AroPalette.dark.canvas, const Color(0xFF03100B));
    expect(AroPalette.dark.accent, AroBrand.emerald);
    expect(AroPalette.light.canvas, const Color(0xFFF4FAF6));
    expect(AroPalette.light.accent, const Color(0xFF0D9E62));
    expect(AppTheme.dark().brightness, Brightness.dark);
    expect(AppTheme.light().brightness, Brightness.light);
    // Pages are see-through: the shared background is under each of them.
    expect(AppTheme.light().scaffoldBackgroundColor, Colors.transparent);
    // Small green text in the light theme is the dark green, never the bright accent.
    expect(AroPalette.light.accentText, isNot(AroPalette.light.accent));
  });

  testWidgets('switching theme repaints every widget at once and keeps their state', (t) async {
    await t.pumpWidget(_app(ThemeMode.dark));
    expect(_probeColour(t), AroPalette.dark.canvas);
    await t.tap(find.byType(_Probe));
    await t.pump();
    expect(find.text('taps 1'), findsOneWidget);

    await t.pumpWidget(_app(ThemeMode.light));
    await t.pump();
    expect(AppColors.palette, same(AroPalette.light));
    expect(_probeColour(t), AroPalette.light.canvas, reason: 'a const child still repaints with the new colours');
    expect(find.text('taps 1'), findsOneWidget, reason: 'no restart: state is kept');

    await t.pumpWidget(_app(ThemeMode.dark));
    await t.pump();
    expect(_probeColour(t), AroPalette.dark.canvas);
  });

  testWidgets('System default follows the device brightness', (t) async {
    t.platformDispatcher.platformBrightnessTestValue = Brightness.light;
    addTearDown(t.platformDispatcher.clearPlatformBrightnessTestValue);
    await t.pumpWidget(_app(ThemeMode.system));
    expect(_probeColour(t), AroPalette.light.canvas);

    t.platformDispatcher.platformBrightnessTestValue = Brightness.dark;
    await t.pump();
    await t.pump();
    expect(_probeColour(t), AroPalette.dark.canvas);
  });

  test('the choice is saved to the account and an account choice is applied after sign-in', () async {
    final settings = _Settings(remote: 'light');
    final auth = StreamController<User?>();
    final container = ProviderContainer(overrides: [
      firebaseServiceProvider.overrideWithValue(_Firebase('u1')),
      userSettingsRepositoryProvider.overrideWithValue(settings),
      authStateProvider.overrideWith((ref) => auth.stream),
    ]);
    addTearDown(container.dispose);
    addTearDown(auth.close);

    expect(container.read(themeControllerProvider), AroThemeChoice.system, reason: 'default before any choice');
    auth.add(_User('u1'));
    await Future<void>.delayed(Duration.zero);
    await Future<void>.delayed(Duration.zero);
    expect(container.read(themeControllerProvider), AroThemeChoice.light, reason: 'the account remembers the last choice');

    await container.read(themeControllerProvider.notifier).choose(AroThemeChoice.dark);
    expect(container.read(themeControllerProvider), AroThemeChoice.dark);
    expect(settings.saved['u1'], 'dark');
    expect(AroThemeChoice.parse('nonsense'), AroThemeChoice.system);
  });

  testWidgets('shared components follow the theme', (t) async {
    final studio = studioById('video')!;
    Widget card() => GlassCard(tint: studio.colors, child: Column(children: [StudioIcon(studio: studio), const GradientButton(label: 'Go')]));
    await t.pumpWidget(_app(ThemeMode.dark, home: card()));
    final darkTone = studio.colors.first;
    expect(find.text('Go'), findsOneWidget);
    expect((t.widget(find.text('Go')) as Text).style!.color, AroPalette.dark.onAccent);

    await t.pumpWidget(_app(ThemeMode.light, home: card()));
    await t.pump();
    expect(studio.colors.first, isNot(darkTone), reason: 'Studio tints follow the theme');
    expect((t.widget(find.text('Go')) as Text).style!.color, AroPalette.light.onAccent);
    // In the light theme the Studio icon is a solid green, readable on white.
    expect(find.byType(ShaderMask), findsNothing);
  });

  testWidgets('the logo is the approved icon file, never a drawn stand-in', (t) async {
    await t.pumpWidget(_app(ThemeMode.dark, home: const AroLogoMark(size: 40)));
    final img = t.widget<Image>(pictures);
    final provider = img.image is ResizeImage ? (img.image as ResizeImage).imageProvider : img.image;
    expect((provider as AssetImage).assetName, aroIconAsset);
    // The approved icon ships with the app: a square PNG.
    final bytes = File(aroIconAsset).readAsBytesSync();
    expect(bytes.sublist(1, 4), 'PNG'.codeUnits);
    final width = ByteData.sublistView(bytes, 16, 20).getUint32(0), height = ByteData.sublistView(bytes, 20, 24).getUint32(0);
    expect(width, height);
    expect(find.byType(CustomPaint).evaluate().where((e) => (e.widget as CustomPaint).painter != null), isEmpty);
  });
}
