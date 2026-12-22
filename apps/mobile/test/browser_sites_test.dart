// The browser's site rules sheet: lists the user's rules and ARO's list, adds, changes and removes rules, and shows the
// server's refusal. With ARO_SHOTS set, it saves screenshots.

import 'dart:io';
import 'dart:ui' as ui;
import 'package:corebridge_mobile/core/network/studio_client.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/theme_controller.dart';
import 'package:corebridge_mobile/presentation/widgets/browser_sites_sheet.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final _shots = Platform.environment['ARO_SHOTS'];

Future<void> _font(String family, List<String> files) async {
  var d = File(Platform.resolvedExecutable).parent;
  while (!File('${d.path}/bin/cache/artifacts/material_fonts/Roboto-Regular.ttf').existsSync() && d.parent.path != d.path) {
    d = d.parent;
  }
  final loader = FontLoader(family);
  for (final f in files) {
    final bytes = File('${d.path}/bin/cache/artifacts/material_fonts/$f').readAsBytesSync();
    loader.addFont(Future.value(ByteData.view(bytes.buffer)));
  }
  await loader.load();
}

const _aroReason = "ARO doesn't post, message, follow or change anything on social networks for you.";

/// A fake aro-bridge: keeps rules in memory and refuses 'allow' for ARO's sites, like the server.
class _FakeSites {
  final mine = <String, String>{'bank.example': 'block', 'shop.example': 'ask'};
  final aro = const ['facebook.com', 'instagram.com', 'x.com', 'linkedin.com', 'tiktok.com', 'reddit.com'];
  final calls = <String>[];

  Future<BrowserSiteList> load() async => BrowserSiteList(
        mine: [for (final e in mine.entries) BrowserSite(host: e.key, rule: e.value)],
        aro: [for (final h in aro) BrowserSite(host: h, rule: 'read', byAro: true, reason: _aroReason)],
      );

  Future<String> save(String host, String rule) async {
    calls.add('set $host $rule');
    final h = host.toLowerCase().replaceFirst(RegExp(r'^www\.'), '');
    if (rule == 'allow' && aro.any((a) => h == a || h.endsWith('.$a'))) {
      throw const HttpException("x.com is read-only on ARO's site list. You can make it stricter, not looser.");
    }
    mine[h] = rule;
    return h;
  }

  Future<void> remove(String host) async {
    calls.add('remove $host');
    mine.remove(host);
  }
}

Future<GlobalKey> _pump(WidgetTester t, _FakeSites fake, ThemeMode mode) async {
  t.view.physicalSize = const Size(390 * 3, 844 * 3);
  t.view.devicePixelRatio = 3;
  addTearDown(t.view.reset);
  final key = GlobalKey();
  await t.pumpWidget(ProviderScope(
    child: RepaintBoundary(
      key: key,
      child: MaterialApp(
        debugShowCheckedModeBanner: false,
        theme: AppTheme.light(),
        darkTheme: AppTheme.dark(),
        themeMode: mode,
        builder: (context, child) => AroThemeScope(child: child!),
        home: Builder(
          builder: (context) => Scaffold(
            backgroundColor: AppColors.surface,
            body: SafeArea(child: BrowserSitesView(load: fake.load, save: fake.save, remove: fake.remove)),
          ),
        ),
      ),
    ),
  ));
  await t.pumpAndSettle();
  return key;
}

/// Taps [f], scrolling the sheet's list to it first (the list builds lazily, so off-screen rows don't exist yet).
Future<void> _tap(WidgetTester t, Finder f) async {
  final list = find.descendant(of: find.byType(ListView), matching: find.byType(Scrollable)).first;
  if (f.evaluate().isEmpty) await t.scrollUntilVisible(f, 200, scrollable: list);
  await t.ensureVisible(f);
  await t.pumpAndSettle();
  await t.tap(f);
  await t.pumpAndSettle();
}

Future<void> _shot(WidgetTester t, GlobalKey key, String name) async {
  if (_shots == null) return;
  await t.runAsync(() async {
    final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
    final image = await boundary.toImage(pixelRatio: 2);
    final png = await image.toByteData(format: ui.ImageByteFormat.png);
    File('$_shots/$name.png').writeAsBytesSync(png!.buffer.asUint8List());
  });
}

void main() {
  setUpAll(() async {
    if (_shots == null) return;
    const roboto = ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf'];
    await _font('Inter', roboto);
    await _font('Roboto', roboto);
    await _font('FlutterTest', roboto);
    await _font('MaterialIcons', ['MaterialIcons-Regular.otf']);
    Directory(_shots!).createSync(recursive: true);
  });

  test('every rule has a label and a meaning', () {
    for (final r in browserSiteRules) {
      expect(siteRuleLabel(r), isNot(r));
      expect(siteRuleMeaning(r), isNotEmpty);
    }
  });

  for (final mode in [ThemeMode.light, ThemeMode.dark]) {
    testWidgets('lists rules and adds, changes and removes them (${mode.name})', (t) async {
      final fake = _FakeSites();
      final key = await _pump(t, fake, mode);
      expect(find.text('bank.example'), findsOneWidget);
      expect(find.text('2 of 200'), findsOneWidget);
      expect(find.text('Blocked'), findsWidgets);
      await _tap(t, find.byKey(const Key('sites-aro')));
      expect(find.text(_aroReason), findsOneWidget);
      await t.scrollUntilVisible(find.text('facebook.com'), 200,
          scrollable: find.descendant(of: find.byType(ListView), matching: find.byType(Scrollable)).first);
      await t.drag(find.byType(ListView), const Offset(0, 3000));
      await t.pumpAndSettle();
      await _shot(t, key, 'site-rules-${mode.name}');

      await t.enterText(find.byKey(const Key('sites-host')), 'www.News.example');
      await _tap(t, find.byKey(const Key('rule-read')));
      expect(find.text(siteRuleMeaning('read')), findsWidgets);
      await _tap(t, find.byKey(const Key('sites-add')));
      expect(fake.calls.last, 'set www.News.example read');
      expect(find.text('news.example', skipOffstage: false), findsOneWidget);
      expect(find.text('3 of 200'), findsOneWidget);

      await _tap(t, find.byTooltip('More for shop.example'));
      await _tap(t, find.text('Remove'));
      expect(fake.calls.last, 'remove shop.example');
      expect(find.text('shop.example', skipOffstage: false), findsNothing);

      await _tap(t, find.descendant(of: find.byKey(const Key('site-bank.example')), matching: find.byTooltip('Change rule')));
      await t.tap(find.text('Ask every step').last);
      await t.pumpAndSettle();
      expect(fake.calls.last, 'set bank.example ask');
      expect(fake.mine['bank.example'], 'ask');
    });
  }

  testWidgets("shows the server's refusal and an empty address hint", (t) async {
    final fake = _FakeSites();
    final key = await _pump(t, fake, ThemeMode.dark);
    await t.tap(find.byKey(const Key('sites-add')));
    await t.pump();
    expect(find.text('Type a website address, like example.com.'), findsOneWidget);
    expect(fake.calls, isEmpty);
    await t.enterText(find.byKey(const Key('sites-host')), 'x.com');
    await t.tap(find.byKey(const Key('rule-allow')));
    await t.pump();
    await t.tap(find.byKey(const Key('sites-add')));
    await t.pumpAndSettle();
    expect(find.textContaining("read-only on ARO's site list"), findsOneWidget);
    expect(fake.mine.containsKey('x.com'), isFalse);
    await _shot(t, key, 'site-rules-refused-dark');
  });
}
