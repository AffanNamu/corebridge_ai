import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/knowledge_client.dart';
import 'package:corebridge_mobile/core/studios/parts.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/presentation/widgets/electronics/part_lookup.dart';

Map<String, dynamic> _row(int id, String name) => {'id': id, 'name': name, 'about': 'Dual op-amp', 'package': 'DIP-8_W7.62mm', 'pin_count': 2, 'sheet': 'https://maker.example/a.pdf'};

class _Library extends KnowledgeClient {
  final asked = <String>[];
  _Library() : super('https://test');
  @override
  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic> payload = const {}]) async {
    asked.add('$action ${payload['query'] ?? payload['id']} ${payload['offset'] ?? ''}'.trim());
    final real = Platform.environment['ARO_PARTS'];
    if (real != null) return jsonDecode(File('$real/${action == 'part_get' ? 'pg' : 'pf'}.json').readAsStringSync()) as Map<String, dynamic>;
    if (payload['query'] == 'broken') throw const HttpException('Something went wrong. Try again shortly.');
    if (action == 'part_get') {
      return {'part': {..._row(payload['id'] as int, 'LM358'), 'pins': [['1', '~{RESET}/PC6', 'in/out', ['I2C1_SCL', 'TIM4_CH1']], ['2', 'GND', 'power in']]}};
    }
    if (payload['query'] == 'nothing') return {'match': 'search', 'whole': false, 'more': false, 'parts': []};
    if (payload['query'] == 'LM358N') return {'match': 'order', 'whole': true, 'more': false, 'parts': [_row(1, 'LM358')]};
    return payload['offset'] == 0 ? {'match': 'search', 'whole': false, 'more': true, 'parts': [_row(1, 'LM358'), _row(2, 'LM393')]} : {'match': 'search', 'whole': false, 'more': false, 'parts': [_row(2, 'LM393'), _row(3, 'TL072')]};
  }
}

void main() {
  test('pins: a line above for active-low names, found by their other uses', () {
    final pin = PartPin.fromList(['42', '~{RESET}/PC6', 'in/out', ['I2C1_SCL']]);
    expect(pin.pieces, [(text: 'RESET', low: true), (text: '/PC6', low: false)]);
    expect([pin.has('i2c1'), pin.has('reset/pc6'), pin.has('42'), pin.has('4'), pin.has('')], [true, true, true, false, true]);
    expect(pin.kindLabel, 'Input or output');
  });

  Future<(_Library, List<String>, GlobalKey)> open(WidgetTester t, {Size size = const Size(780, 1688)}) async {
    t.view.devicePixelRatio = 2;
    t.view.physicalSize = size;
    addTearDown(t.view.reset);
    final library = _Library(), used = <String>[], key = GlobalKey();
    await t.pumpWidget(ProviderScope(
      overrides: [knowledgeClientProvider.overrideWithValue(library)],
      child: RepaintBoundary(key: key, child: MaterialApp(debugShowCheckedModeBanner: false, theme: AppTheme.dark(), home: Scaffold(backgroundColor: AppColors.surface, body: SafeArea(child: SingleChildScrollView(padding: const EdgeInsets.all(20), child: PartLookup(onUse: used.add)))))),
    ));
    return (library, used, key);
  }

  Future<void> search(WidgetTester t, String text) async {
    await t.enterText(find.byType(TextField).first, text);
    await t.testTextInput.receiveAction(TextInputAction.search);
    await t.pumpAndSettle();
  }

  testWidgets('one result opens at once with its pins, and goes into the design', (t) async {
    final (library, used, _) = await open(t);
    await search(t, 'LM358N');
    expect(library.asked, ['parts_find LM358N 0', 'part_get 1']);
    expect(find.textContaining('Found by its ordering code'), findsWidgets);
    expect(find.text('I2C1_SCL, TIM4_CH1'), findsOneWidget);
    expect(find.text('Supply'), findsOneWidget);
    await t.tap(find.text('Use in my design'));
    await t.pumpAndSettle();
    expect(used, ['LM358']);
    expect(find.text('Added to your brief'), findsOneWidget);
  });

  testWidgets('a search lists the parts, says when nothing fits all words, and loads more', (t) async {
    final library = (await open(t)).$1;
    await search(t, 'dual amplifier');
    expect(find.text('Nothing matches every word. These are the nearest parts.'), findsOneWidget);
    await t.tap(find.text('Show more'));
    await t.pumpAndSettle();
    expect([for (final n in ['LM358', 'LM393', 'TL072']) find.text(n).evaluate().length], [1, 1, 1]);
    expect(find.text('Show more'), findsNothing);
    await t.tap(find.text('TL072'));
    await t.pumpAndSettle();
    expect(library.asked.last, 'part_get 3');
  });

  testWidgets('nothing found and a fault are said in plain words', (t) async {
    await open(t);
    await search(t, 'nothing');
    expect(find.textContaining('Nothing found.'), findsOneWidget);
    await search(t, 'broken');
    expect(find.text('Something went wrong. Try again shortly.'), findsOneWidget);
  });

  // For looking at it: ARO_SHOTS=<folder> ARO_PARTS=<folder with real answers of the server>.
  testWidgets('pictures', (t) async {
    final shots = Platform.environment['ARO_SHOTS']!;
    for (final (family, files) in const [('Inter', ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf']), ('MaterialIcons', ['MaterialIcons-Regular.otf'])]) {
      final loader = FontLoader(family);
      for (final f in files) {
        loader.addFont(Future.value(ByteData.sublistView(File('/root/flutter/bin/cache/artifacts/material_fonts/$f').readAsBytesSync())));
      }
      await loader.load();
    }
    final key = (await open(t)).$3;
    Future<void> shoot(String name) => t.runAsync(() async {
          final image = await (key.currentContext!.findRenderObject()! as RenderRepaintBoundary).toImage(pixelRatio: 2);
          File('$shots/$name.png').writeAsBytesSync((await image.toByteData(format: ui.ImageByteFormat.png))!.buffer.asUint8List());
        });
    await shoot('app_0');
    await search(t, '3.3 V regulator 500 mA');
    await shoot('app_1');
    await t.tap(find.textContaining('LP38693').first);
    await t.pumpAndSettle();
    await shoot('app_2');
    await t.enterText(find.byType(TextField).last, 'I2C1');
    await t.pumpAndSettle();
    await shoot('app_3');
  }, skip: Platform.environment['ARO_SHOTS'] == null);
}
