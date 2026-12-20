// Office files in chat: a finished workbook and slide deck show as result cards with what was checked, the right
// icon and Download. With ARO_SHOTS set, it also saves screenshots in both themes.

import 'dart:io';
import 'dart:ui' as ui;
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/theme_controller.dart';
import 'package:corebridge_mobile/domain/entities/aro_asset.dart';
import 'package:corebridge_mobile/domain/entities/aro_job.dart';
import 'package:corebridge_mobile/presentation/widgets/chat_result.dart';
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

const _xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const _pptx = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

AroAsset _workbook({int bad = 0}) => AroAsset(
      id: 'a1', kind: AssetKind.dataset, title: 'Shop budget 2027', mime: _xlsx, hasFile: true, bytes: 8200, updatedAt: DateTime(2027, 1, 8),
      meta: {
        'sheets': [{'name': 'Budget'}, {'name': 'Notes'}],
        'checks': {'formulas': 14, 'formula_problems': List.filled(bad, {'cell': 'B9'})},
      },
    );

AroAsset _deck({int fit = 9}) => AroAsset(
      id: 'a2', kind: AssetKind.document, title: 'Delivery startup pitch', mime: _pptx, hasFile: true, bytes: 41000, updatedAt: DateTime(2027, 1, 8),
      meta: {'checks': {'slides': 9, 'slides_fit': fit}},
    );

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

  test('what was checked, in one line', () {
    expect(officeSummary(_workbook()), '2 sheets · 14 formulas checked');
    expect(officeSummary(_workbook(bad: 1)), '2 sheets · 1 formula shows an error');
    expect(officeSummary(_deck()), '9 slides · every slide fits');
    expect(officeSummary(_deck(fit: 7)), '9 slides · text may overflow on 2 slides');
    final charted = AroAsset(
      id: 'a3', kind: AssetKind.dataset, title: 'Sales', mime: _xlsx, updatedAt: DateTime(2027),
      meta: {'sheets': [{'name': 'Sales'}], 'checks': {'formulas': 3, 'formula_problems': [], 'charts': 2}},
    );
    expect(officeSummary(charted), '1 sheet · 3 formulas checked · 2 charts');
    final chartDeck = AroAsset(id: 'a4', kind: AssetKind.document, title: 'Results', mime: _pptx, updatedAt: DateTime(2027), meta: {'checks': {'slides': 6, 'slides_fit': 6, 'charts': 1}});
    expect(officeSummary(chartDeck), '6 slides · 1 chart · every slide fits');
    expect(officeSummary(AroAsset(id: 'x', kind: AssetKind.document, title: 'Notes', updatedAt: DateTime(2027))), isNull);
    expect(kindForMime(_xlsx), AssetKind.dataset);
    expect(kindForMime(_pptx), AssetKind.document);
    expect(mimeForFileName('Budget.XLSX'), _xlsx);
    expect(mimeForFileName('deck.pptx'), _pptx);
  });

  for (final mode in [ThemeMode.light, ThemeMode.dark]) {
    testWidgets('a finished workbook and deck show in the chat with Download (${mode.name})', (t) async {
      t.view.physicalSize = const Size(390 * 3, 700 * 3);
      t.view.devicePixelRatio = 3;
      addTearDown(t.view.reset);
      final plan = AroPlan.fromMap({
        'id': 'p1', 'title': 'Workbook and slides: shop budget and pitch', 'summary': 'ARO builds an Excel workbook with working formulas and a PowerPoint deck, checks both open, and saves them to your Library.',
        'state': 'approved', 'total_credits': 0, 'notes': const [],
        'jobs': [
          {'id': 'j1', 'plan_id': 'p1', 'engine': 'sheet.xlsx', 'title': 'Build the workbook', 'state': 'completed', 'stage': '', 'progress': 1, 'asset_id': 'a1', 'quote_credits': 0},
          {'id': 'j2', 'plan_id': 'p1', 'engine': 'slides.pptx', 'title': 'Build the slides', 'state': 'completed', 'stage': '', 'progress': 1, 'asset_id': 'a2', 'quote_credits': 0},
        ],
      });
      final downloads = <String>[];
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
                    resultBuilder: (job) {
                      final a = job.assetId == 'a1' ? _workbook() : _deck();
                      return ChatResultView(asset: a, onDownload: () => downloads.add(a.id), onOpen: () {});
                    },
                  ),
                ),
              ),
            ),
          ),
        ),
      ));
      await t.pumpAndSettle();

      expect(find.text('2 sheets · 14 formulas checked'), findsOneWidget);
      expect(find.text('9 slides · every slide fits'), findsOneWidget);
      expect(find.byIcon(Icons.table_chart_rounded), findsOneWidget);
      expect(find.byIcon(Icons.slideshow_rounded), findsOneWidget);
      expect(find.text('Saved in Library'), findsNWidgets(2));
      expect(find.text('Free'), findsOneWidget);
      await t.tap(find.byKey(const ValueKey('result-download')).first);
      await t.tap(find.byKey(const ValueKey('result-download')).last);
      expect(downloads, ['a1', 'a2']);
      expect(t.takeException(), isNull, reason: 'no overflow');

      if (_shots != null) {
        await t.runAsync(() async {
          final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
          final image = await boundary.toImage(pixelRatio: 2);
          final png = await image.toByteData(format: ui.ImageByteFormat.png);
          File('$_shots/office-${mode.name}.png').writeAsBytesSync(png!.buffer.asUint8List());
        });
      }
    });
  }
}
