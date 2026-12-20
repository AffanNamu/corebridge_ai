// Browser tasks in a plan card: what the task waits for (an approval with what will be sent, the user's turn in the
// browser, a question) and the answer it sends back with the card's key. With ARO_SHOTS set, it saves screenshots.

import 'dart:io';
import 'dart:ui' as ui;
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/theme_controller.dart';
import 'package:corebridge_mobile/domain/entities/aro_job.dart';
import 'package:corebridge_mobile/presentation/widgets/browser_task_card.dart';
import 'package:corebridge_mobile/presentation/widgets/plan_card.dart';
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

AroPlan _plan(Map<String, dynamic> waiting, {String engine = 'browser.task', String state = 'waiting_for_user_approval'}) => AroPlan.fromMap({
      'id': 'p1', 'title': 'Browser task: grants.example', 'state': 'approved', 'total_credits': 0,
      'summary': 'ARO opens grants.example in the browser on your computer and works through it step by step.',
      'notes': const [],
      'jobs': [
        {
          'id': 'j1', 'plan_id': 'p1', 'engine': engine, 'title': 'Work on grants.example', 'state': state, 'stage': 'Waiting for you', 'progress': 0.3,
          'output': {'task_state': 'WAITING_FOR_APPROVAL', 'url': 'https://grants.example/apply', 'step': 7, 'waiting': waiting},
        },
      ],
    });

const _send = {
  'kind': 'approval',
  'text': 'ARO wants to press "Submit application", which sends this form.',
  'details': ['Page: Grant application — https://grants.example/apply', 'Full name: Test Person', 'Email: test@example.org', 'Country: Kenya'],
  'key': 'k-send-1',
};
const _check = {
  'kind': 'user',
  'text': 'This page shows a human check. ARO never tries to pass these: complete it yourself in the browser window on your computer, then tap Carry on.',
  'details': <String>[],
  'key': 'k-check-1',
};

Future<GlobalKey> _pump(WidgetTester t, AroPlan plan, ThemeMode mode, void Function(AroJob, Map<String, dynamic>) onReply) async {
  t.view.physicalSize = const Size(390 * 3, 760 * 3);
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
        home: Scaffold(
          body: SafeArea(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(16),
              child: PlanCardView(plan: plan, onApprove: () {}, onCancel: () {}, onOpenResult: (_) {}, onReply: onReply),
            ),
          ),
        ),
      ),
    ),
  ));
  await t.pumpAndSettle();
  return key;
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

  test('only a browser task with a waiting card shows one', () {
    expect(BrowserWait.of(_plan(_send).jobs.single)?.key, 'k-send-1');
    expect(BrowserWait.of(_plan(_send, engine: 'code.project').jobs.single), isNull);
    expect(BrowserWait.of(_plan(_send, state: 'running').jobs.single), isNull);
    expect(BrowserWait.of(_plan({'kind': 'approval'}).jobs.single), isNull, reason: 'no key, no card');
  });

  for (final mode in [ThemeMode.light, ThemeMode.dark]) {
    testWidgets('a send waits for Allow, showing what is sent (${mode.name})', (t) async {
      final replies = <Map<String, dynamic>>[];
      final key = await _pump(t, _plan(_send), mode, (_, r) => replies.add(r));
      expect(find.text('ARO asks before it does this'), findsOneWidget);
      expect(find.text('Full name: Test Person'), findsOneWidget);
      expect(find.text('Waiting for you · step 7'), findsOneWidget);
      expect(find.text('Cancel'), findsOneWidget, reason: 'a waiting task can still be cancelled');
      await _shot(t, key, 'browser-approval-${mode.name}');
      await t.tap(find.text('Allow'));
      await t.tap(find.text('No'));
      expect(replies, [
        {'approve': true, 'key': 'k-send-1'},
        {'approve': false, 'key': 'k-send-1'},
      ]);
      expect(t.takeException(), isNull, reason: 'no overflow');
    });
  }

  testWidgets("a human check is the user's turn; they hand back with one tap", (t) async {
    final replies = <Map<String, dynamic>>[];
    final key = await _pump(t, _plan(_check), ThemeMode.dark, (_, r) => replies.add(r));
    expect(find.text('Your turn, in the browser on your computer'), findsOneWidget);
    expect(find.text('https://grants.example/apply'), findsOneWidget);
    await _shot(t, key, 'browser-handover-dark');
    await t.tap(find.text("I've done it, carry on"));
    expect(replies, [{'resume': true, 'key': 'k-check-1'}]);
  });

  testWidgets('a question sends the typed answer, not an empty one', (t) async {
    final replies = <Map<String, dynamic>>[];
    await _pump(t, _plan({'kind': 'question', 'text': 'Which country should I choose?', 'key': 'k-q-1'}), ThemeMode.light, (_, r) => replies.add(r));
    await t.tap(find.text('Send'));
    expect(replies, isEmpty);
    await t.enterText(find.byType(TextField), 'Kenya');
    await t.tap(find.text('Send'));
    expect(replies, [{'answer': 'Kenya', 'key': 'k-q-1'}]);
  });
}
