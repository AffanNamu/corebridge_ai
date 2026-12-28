// The frame of the app: the glass bar of the main places, when it shows and when it makes room, and the shared background.
import 'package:corebridge_mobile/core/providers/conversation_provider.dart';
import 'package:corebridge_mobile/core/services/haptics.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/backdrop.dart';
import 'package:corebridge_mobile/presentation/shell/app_shell.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

GoRouter _router() => GoRouter(initialLocation: '/chat', routes: [
      ShellRoute(
        builder: (_, __, child) => AppShell(child: child),
        routes: [
          for (final path in ['/chat', '/studios', '/projects', '/library', '/settings', '/image-studio'])
            GoRoute(path: path, builder: (_, __) => Scaffold(appBar: path == '/settings' ? AppBar() : null, body: Center(child: Text('page $path')))),
        ],
      ),
    ]);

Future<(GoRouter, ProviderContainer)> _open(WidgetTester t, {Size size = const Size(390, 844), TargetPlatform platform = TargetPlatform.android}) async {
  t.view.devicePixelRatio = 1;
  t.view.physicalSize = size;
  addTearDown(t.view.reset);
  final router = _router(), container = ProviderContainer();
  addTearDown(container.dispose);
  await t.pumpWidget(UncontrolledProviderScope(
    container: container,
    child: MaterialApp.router(theme: AppTheme.dark().copyWith(platform: platform), routerConfig: router),
  ));
  await t.pumpAndSettle();
  return (router, container);
}

void main() {
  final bar = find.byType(AroNavBar);

  for (final platform in [TargetPlatform.android, TargetPlatform.iOS]) {
    testWidgets('the bar leads to the four main places and back (${platform.name})', (t) async {
      await _open(t, platform: platform);
      for (final path in ['/studios', '/projects', '/library', '/chat']) {
        await t.tap(find.byKey(ValueKey('nav-$path')));
        await t.pumpAndSettle();
        expect([find.text('page $path').evaluate().length, bar.evaluate().length], [1, 1], reason: path);
      }
    });
  }

  testWidgets('the bar makes room: a conversation, the keyboard, a pushed page, a wide window', (t) async {
    final (router, container) = await _open(t);
    expect(bar, findsOneWidget);
    container.read(activeConversationIdProvider.notifier).state = 'c1';
    await t.pumpAndSettle();
    expect(bar, findsNothing);
    container.read(activeConversationIdProvider.notifier).state = null;
    await t.pumpAndSettle();
    expect(bar, findsOneWidget);
    t.view.viewInsets = const FakeViewPadding(bottom: 300);
    await t.pumpAndSettle();
    expect(bar, findsNothing);
    t.view.viewInsets = FakeViewPadding.zero;
    router.push('/image-studio');
    await t.pumpAndSettle();
    expect(bar, findsNothing);
    router.pop();
    await t.pumpAndSettle();
    expect([bar.evaluate().length, find.text('page /chat').evaluate().length], [1, 1]);
  });

  testWidgets('every page stands on the shared background, drawn for the whole window', (t) async {
    await _open(t);
    expect(find.byType(AroBackdrop), findsWidgets);
    for (final e in find.descendant(of: find.byType(AroBackdrop), matching: find.byType(Image)).evaluate()) {
      expect(e.size, const Size(390, 844));
    }
  });

  testWidgets('one light tap for one touch, and none when it is switched off', (t) async {
    final taps = <Object?>[];
    t.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, (c) async {
      if (c.method == 'HapticFeedback.vibrate') taps.add(c.arguments);
      return null;
    });
    addTearDown(() {
      Haptics.on = true;
      t.binding.defaultBinaryMessenger.setMockMethodCallHandler(SystemChannels.platform, null);
    });
    await _open(t);
    await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 100)));
    await t.tap(find.byKey(const ValueKey('nav-/studios')));
    await t.pumpAndSettle();
    expect(taps, ['HapticFeedbackType.lightImpact']);
    Haptics.on = false;
    await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 100)));
    await t.tap(find.byKey(const ValueKey('nav-/chat')));
    await t.pumpAndSettle();
    expect(taps.length, 1);
  });
}
