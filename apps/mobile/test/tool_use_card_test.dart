// The Usage screen's "Tools ARO used for you" card (stage 4 metering totals). With ARO_SHOTS set, saves a screenshot.
import 'dart:io';
import 'dart:ui' as ui;

import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/presentation/widgets/tool_use_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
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

const _resources = {
  'days': 30,
  'calls': 42,
  'failed': 2,
  'by_kind': {'search_request': 9, 'web_fetch': 14, 'sandbox_seconds': 125.4, 'service_call': 11, 'tool_call': 8, 'gpu_seconds': 0},
  'top_tools': [
    {'tool': 'read_webpage', 'calls': 14, 'seconds': 21.5},
    {'tool': 'read_file', 'calls': 11, 'seconds': 4.2},
    {'tool': 'web_search', 'calls': 9, 'seconds': 12},
    {'tool': 'run_command', 'calls': 6, 'seconds': 125.4},
  ],
};

void main() {
  setUpAll(() async {
    if (_shots == null) return;
    const roboto = ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf'];
    for (final f in ['Inter', 'Roboto', 'FlutterTest']) {
      await _font(f, roboto);
    }
    Directory(_shots!).createSync(recursive: true);
  });

  test('labels: seconds become time, tool ids become words', () {
    expect(ToolUseCard.duration(5), '5s');
    expect(ToolUseCard.duration(125.4), '2m 5s');
    expect(ToolUseCard.duration(3725), '1h 2m');
    expect(ToolUseCard.amount('sandbox_seconds', 61), '1m 1s');
    expect(ToolUseCard.amount('web_fetch', 14), '14');
    expect(ToolUseCard.toolName('read_webpage'), 'Read webpage');
    expect(ToolUseCard.toolName('browser.open'), 'Browser open');
    expect(ToolUseCard.toolName(''), 'Tool');
  });

  for (final dark in [true, false]) {
    testWidgets('the card shows totals by kind and the most-used tools (${dark ? 'dark' : 'light'})', (t) async {
      t.view.physicalSize = const Size(390 * 3, 620 * 3);
      t.view.devicePixelRatio = 3;
      addTearDown(t.view.reset);
      final key = GlobalKey();
      await t.pumpWidget(RepaintBoundary(
        key: key,
        child: MaterialApp(
          debugShowCheckedModeBanner: false,
          theme: dark ? AppTheme.dark() : AppTheme.light(),
          home: Scaffold(
            body: SafeArea(
              child: Padding(
                padding: const EdgeInsets.all(16),
                child: Container(
                  padding: const EdgeInsets.all(14),
                  decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(16), border: Border.all(color: AppColors.border)),
                  child: const Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                    Text('Tools ARO used for you', style: TextStyle(fontWeight: FontWeight.w600)),
                    SizedBox(height: 10),
                    ToolUseCard(resources: _resources),
                  ]),
                ),
              ),
            ),
          ),
        ),
      ));
      await t.pumpAndSettle();
      expect(find.text('42 tool calls · 2 failed'), findsOneWidget);
      expect(find.text('Web searches'), findsOneWidget);
      expect(find.text('2m 5s'), findsOneWidget);
      expect(find.text('GPU time'), findsNothing, reason: 'kinds with nothing used are left out');
      expect(find.text('Read webpage'), findsOneWidget);
      expect(find.text('14 · 22s'), findsOneWidget);
      if (_shots != null) {
        await t.runAsync(() async {
          final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
          final image = await boundary.toImage(pixelRatio: 2);
          final png = await image.toByteData(format: ui.ImageByteFormat.png);
          File('$_shots/tool-use-${dark ? 'dark' : 'light'}.png').writeAsBytesSync(png!.buffer.asUint8List());
        });
      }
    });
  }

  testWidgets('nothing used yet says so', (t) async {
    await t.pumpWidget(MaterialApp(theme: AppTheme.dark(), home: const Scaffold(body: ToolUseCard(resources: {'calls': 0}))));
    expect(find.textContaining('No tools used yet'), findsOneWidget);
  });
}
