// Live browser take-over (stage 8): the control buttons under a running browser task, and the page while the user
// has control (tap, type, keys, scroll, hand back). With ARO_SHOTS set, it saves screenshots; ARO_TAKEOVER_FRAME can
// point at a real page picture for them.

import 'dart:io';
import 'dart:ui' as ui;

import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/theme_controller.dart';
import 'package:corebridge_mobile/domain/entities/aro_job.dart';
import 'package:corebridge_mobile/presentation/widgets/browser_takeover.dart';
import 'package:corebridge_mobile/presentation/widgets/plan_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'pictures.dart';

final _shots = Platform.environment['ARO_SHOTS'];
final _frameBytes = File(Platform.environment['ARO_TAKEOVER_FRAME'] ?? 'test/fixtures/takeover-frame.jpg').readAsBytesSync();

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

AroPlan _plan({String owner = 'aro', bool takeover = true, String state = 'running', Map<String, dynamic>? waiting}) => AroPlan.fromMap({
      'id': 'p1', 'title': 'Browser task: shop.example', 'state': 'approved', 'total_credits': 0,
      'summary': 'ARO opens shop.example in the browser on your computer and works through it step by step.',
      'notes': const [],
      'jobs': [
        {
          'id': 'j1', 'plan_id': 'p1', 'engine': 'browser.task', 'title': 'Pay for the order', 'state': state, 'stage': 'Choosing the next step', 'progress': 0.5,
          'control': {'owner': owner, 'inputs': 0},
          'output': {
            'task_state': 'RUNNING', 'url': 'https://shop.example/checkout', 'title': 'Checkout', 'step': 6, 'fields_filled': 1, 'live': 'hidden',
            'takeover': takeover,
            'steps': const [{'tool': 'browser_navigate', 'what': 'Opened https://shop.example/checkout', 'result': 'done'}],
            if (waiting != null) 'waiting': waiting,
          },
        },
      ],
    });

class _Calls {
  final ops = <String>[];
  final inputs = <List<Map<String, dynamic>>>[];
  Object? fail;
}

Future<GlobalKey> _pump(WidgetTester t, AroPlan plan, _Calls calls, {ThemeMode mode = ThemeMode.dark}) async {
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
        home: Scaffold(
          body: SafeArea(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(16),
              child: PlanCardView(
                plan: plan,
                onApprove: () {},
                onCancel: () {},
                onOpenResult: (_) {},
                onReply: (_, __) {},
                onBrowserControl: (_, op) => calls.ops.add(op),
                onBrowserInput: (_, actions) async {
                  calls.inputs.add(actions);
                  if (calls.fail != null) throw calls.fail!;
                  return BrowserFrame(bytes: _frameBytes, mime: 'image/jpeg', url: 'https://shop.example/checkout', title: 'Checkout');
                },
              ),
            ),
          ),
        ),
      ),
    ),
  ));
  await t.pump();
  // Let the picture decode.
  await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 150)));
  await t.pump(const Duration(milliseconds: 100));
  return key;
}

Future<void> _tap(WidgetTester t, Finder f) async {
  await t.ensureVisible(f);
  await t.pump(const Duration(milliseconds: 100));
  await t.tap(f);
  await t.pump();
  await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
  await t.pump();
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

  test('the page size comes from the picture', () {
    final size = jpegSize(Uint8List.fromList(_frameBytes));
    expect(size, isNotNull);
    expect(size!.width / size.height, closeTo(16 / 9, 0.01));
    expect(jpegSize(Uint8List.fromList([0x89, 0x50, 0x4E, 0x47, 0, 0, 0, 0, 0, 0, 0])), isNull, reason: 'not a JPEG');
  });

  test('who has control is read from the job', () {
    expect(_plan(owner: 'user').jobs.single.controlOwner, 'user');
    expect(_plan(owner: 'paused').jobs.single.controlOwner, 'paused');
    expect(AroJob.fromMap(const {'id': 'x', 'state': 'running'}).controlOwner, 'aro');
  });

  testWidgets('while ARO works: Take control, Pause and Stop', (t) async {
    final calls = _Calls();
    final key = await _pump(t, _plan(), calls);
    expect(find.text('Take control'), findsOneWidget);
    expect(find.text('Pause'), findsOneWidget);
    expect(find.text('Stop'), findsOneWidget);
    expect(find.text('Live'), findsOneWidget);
    await _shot(t, key, 'takeover-bar-dark');
    await _tap(t, find.text('Take control'));
    await _tap(t, find.text('Pause'));
    await _tap(t, find.text('Stop'));
    expect(calls.ops, ['take', 'pause', 'cancel']);
    expect(calls.inputs, isEmpty, reason: 'nothing is sent to the page before you have control');
  });

  testWidgets('an older ARO Bridge: Pause and Stop, no Take control', (t) async {
    final calls = _Calls();
    await _pump(t, _plan(takeover: false), calls);
    expect(find.text('Take control'), findsNothing);
    expect(find.text('Pause'), findsOneWidget);
  });

  testWidgets('paused: Carry on or Take control; no waiting card for it', (t) async {
    final calls = _Calls();
    final key = await _pump(t, _plan(owner: 'paused', state: 'waiting_for_user_approval',
        waiting: {'kind': 'paused', 'text': 'Paused. Tap Carry on when you want ARO to continue.', 'key': 'k1'}), calls);
    expect(find.text('Paused'), findsOneWidget, reason: 'the badge');
    expect(find.byKey(const ValueKey('browser-wait')), findsNothing);
    await _shot(t, key, 'takeover-paused-dark');
    await _tap(t, find.text('Carry on'));
    await _tap(t, find.text('Take control'));
    expect(calls.ops, ['give_back', 'take']);
  });

  for (final mode in [ThemeMode.dark, ThemeMode.light]) {
    testWidgets('with control: tap, type, keys, scroll and hand back (${mode.name})', (t) async {
      final calls = _Calls();
      final key = await _pump(t, _plan(owner: 'user', state: 'waiting_for_user_approval',
          waiting: {'kind': 'control', 'text': 'You have control. Use the page, then tap Hand back to ARO.', 'key': 'k1'}), calls, mode: mode);
      expect(find.text('You have control'), findsOneWidget, reason: 'the badge');
      expect(find.byKey(const ValueKey('browser-wait')), findsNothing);
      expect(find.byKey(const ValueKey('browser-takeover')), findsOneWidget);
      expect(calls.inputs, const [<Map<String, dynamic>>[]], reason: 'a fresh picture first');
      expect(find.text('Hand back to ARO'), findsOneWidget);
      expect(find.text('Take control'), findsNothing);
      await _shot(t, key, 'takeover-control-${mode.name}');

      // A tap in the middle of the picture taps the middle of the page.
      final page = find.byKey(const ValueKey('browser-takeover-page'));
      await t.ensureVisible(page);
      await t.pump();
      final size = jpegSize(Uint8List.fromList(_frameBytes))!;
      await t.tapAt(t.getCenter(page));
      await t.pump();
      await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
      await t.pump();
      final tap = calls.inputs.last.single;
      expect(tap['type'], 'tap');
      expect((tap['x'] as int) - size.width / 2, inInclusiveRange(-2, 2));
      expect((tap['y'] as int) - size.height / 2, inInclusiveRange(-2, 2));

      await t.enterText(find.byKey(const ValueKey('browser-takeover-text')), 'Ada Lovelace');
      await _tap(t, find.byKey(const ValueKey('browser-takeover-send')));
      expect(calls.inputs.last, [{'type': 'text', 'text': 'Ada Lovelace'}]);
      expect(find.text('Ada Lovelace'), findsNothing, reason: 'the field clears once sent');

      await _tap(t, find.byKey(const ValueKey('browser-key-tab')));
      expect(calls.inputs.last, [{'type': 'key', 'key': 'Tab'}]);
      await _tap(t, find.byKey(const ValueKey('browser-key-down')));
      expect(calls.inputs.last, [{'type': 'scroll', 'dy': 400}]);
      await _tap(t, find.byKey(const ValueKey('browser-key-back')));
      expect(calls.inputs.last, [{'type': 'back'}]);

      await _tap(t, find.text('Hand back to ARO'));
      expect(calls.ops, ['give_back']);
      expect(t.takeException(), isNull, reason: 'no overflow');
    });
  }

  testWidgets('right after taking control, ARO finishes its step first', (t) async {
    final calls = _Calls()..fail = const HttpException('ARO is finishing its step. Try again in a moment.');
    await _pump(t, _plan(owner: 'user'), calls);
    expect(find.text('ARO is finishing its step. The page opens for you in a moment…'), findsOneWidget);
    calls.fail = null;
    await t.pump(const Duration(milliseconds: 1600));
    await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 150)));
    await t.pump();
    expect(calls.inputs.length, 2, reason: 'it tries again by itself');
    expect(find.text('ARO is finishing its step. The page opens for you in a moment…'), findsNothing);
    expect(pictures, findsOneWidget);
  });
}
