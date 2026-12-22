import 'dart:io';

import 'package:corebridge_mobile/core/studios/studio_catalog.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/presentation/router/app_router.dart';
import 'package:corebridge_mobile/presentation/screens/auth_screen.dart';
import 'package:corebridge_mobile/presentation/screens/onboarding_screen.dart';
import 'package:corebridge_mobile/presentation/screens/studios_screen.dart';
import 'package:corebridge_mobile/presentation/shell/app_shell.dart';
import 'package:corebridge_mobile/presentation/widgets/chat_home.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

Widget _app(Widget child) => ProviderScope(child: MaterialApp(theme: AppTheme.dark(), home: child));

void main() {
  group('navigation', () {
    test('signed out: welcome first, then log in; signed in: never back to them', () {
      expect(authRedirect(location: '/chat', isLoggedIn: false, onboardingSeen: false), '/welcome');
      expect(authRedirect(location: '/chat', isLoggedIn: false, onboardingSeen: true), '/auth');
      expect(authRedirect(location: '/auth', isLoggedIn: false, onboardingSeen: false), isNull);
      expect(authRedirect(location: '/welcome', isLoggedIn: true, onboardingSeen: true), '/chat');
      expect(authRedirect(location: '/auth', isLoggedIn: true, onboardingSeen: false), '/chat');
      expect(authRedirect(location: '/library', isLoggedIn: true, onboardingSeen: true), isNull);
    });

    test('every place in the menu has a route, and every old screen is still in the menu', () {
      final router = File('lib/presentation/router/app_router.dart').readAsStringSync();
      for (final path in AppShell.allPaths) {
        expect(router.contains("path: '$path'"), isTrue, reason: '$path has no route');
      }
      // Code Studio is in the Studios list of the menu.
      expect(studioById('code')!.route, '/code');
      for (final old in ['/chat', '/projects', '/artifacts', '/files', '/knowledge-base', '/prompt-library', '/history',
        '/settings', '/memory', '/api-providers', '/usage-stats', '/plan']) {
        expect(AppShell.allPaths, contains(old));
      }
    });

    test('the menu starts with the four main places (there is no bottom bar)', () {
      expect(AppShell.tabs.map((t) => t.label), ['Chat', 'Studios', 'Projects', 'Library']);
    });
  });

  group('studios', () {
    test('ARO Vision, Live Practice and eight Studios; only the ones that work today say so', () {
      expect(studios.map((s) => s.id).toSet().length, 10);
      final live = studios.where((s) => s.isLive).map((s) => s.id).toSet();
      expect(live, {'vision', 'practice', 'code', 'research', 'video', 'music', '3d', 'image', 'electronics'});
      expect(studioById('video')!.status, StudioStatus.preview);
      expect(studioById('code')!.route, '/code');
      expect(studioById('nope'), isNull);
    });

    testWidgets('the hub lists every Studio with its status and opens it', (tester) async {
      Studio? opened;
      await tester.pumpWidget(_app(Scaffold(body: StudiosGrid(onOpen: (s) => opened = s))));
      expect(find.text('Studios'), findsOneWidget);
      for (final s in studios.take(4)) {
        expect(find.text(s.name), findsOneWidget);
      }
      expect(find.text('Preview'), findsWidgets);
      await tester.tap(find.text('Video Studio'));
      expect(opened?.id, 'video');
      await tester.scrollUntilVisible(find.text(studioById('code')!.name), 200, scrollable: find.byType(Scrollable).first);
      expect(find.text('Available'), findsWidgets);
      await tester.scrollUntilVisible(find.text('Coming soon'), 200, scrollable: find.byType(Scrollable).first);
    });

    testWidgets('a Studio that is not built yet says so and has no Open button', (tester) async {
      await tester.pumpWidget(_app(StudioDetailView(studio: studioById('voice')!, onAskAro: () {})));
      expect(find.text('What it will do'), findsOneWidget);
      expect(find.textContaining('paid per use'), findsOneWidget);
      expect(find.textContaining('Open Voice Studio'), findsNothing);
    });

    testWidgets('a live Studio can be opened', (tester) async {
      var opened = false;
      await tester.pumpWidget(_app(StudioDetailView(studio: studioById('code')!, onAskAro: () {}, onOpen: () => opened = true)));
      expect(find.text('What you can do'), findsOneWidget);
      await tester.ensureVisible(find.text('Open Code Studio'));
      await tester.tap(find.text('Open Code Studio'));
      expect(opened, isTrue);
    });
  });

  testWidgets('chat home is just a greeting: no Studio tiles', (tester) async {
    await tester.pumpWidget(_app(const Scaffold(body: ChatHomeView(name: 'Affan'))));
    expect(find.text('Hi Affan'), findsOneWidget);
    expect(find.text('What would you like to create today?'), findsOneWidget);
    for (final label in ['Video', 'Music', '3D', 'Image', 'More']) {
      expect(find.text(label), findsNothing);
    }
  });

  testWidgets('welcome screen offers Get Started and Log in', (tester) async {
    tester.view.physicalSize = const Size(1080, 2340);
    tester.view.devicePixelRatio = 2.75;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(_app(const OnboardingScreen()));
    expect(find.text('Get Started'), findsOneWidget);
    expect(find.text('Log in'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('log in / sign up switch, and empty fields are caught before Firebase', (tester) async {
    tester.view.physicalSize = const Size(1080, 2340);
    tester.view.devicePixelRatio = 2.75;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(_app(const AuthScreen()));
    expect(find.text('Welcome Back'), findsOneWidget);
    await tester.tap(find.text('Sign Up'));
    await tester.pumpAndSettle();
    expect(find.text('Create your account'), findsOneWidget);
    await tester.tap(find.text('Create Account'));
    await tester.pump();
    expect(find.text('Enter your email and password.'), findsOneWidget);
    expect(find.textContaining('not available yet'), findsNothing);
    for (final name in ['Google', 'Apple', 'Microsoft', 'GitHub']) {
      expect(find.byKey(ValueKey('social-$name')), findsOneWidget);
      expect(find.bySemanticsLabel('Continue with $name'), findsOneWidget);
    }
  });
}
