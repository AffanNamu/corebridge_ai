import 'dart:convert';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/domain/entities/aro_asset.dart';
import 'package:corebridge_mobile/presentation/widgets/asset_widgets.dart';
import 'package:corebridge_mobile/presentation/widgets/chat_result.dart';
import 'package:corebridge_mobile/presentation/widgets/report_text.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

AroAsset _asset(Map<String, dynamic> meta) => AroAsset.fromMap({
      'id': 'a', 'kind': 'text', 'title': 'Filter', 'mime': 'text/markdown', 'meta': meta,
      'created_at': '2026-12-22T10:00:00Z', 'updated_at': '2026-12-22T10:00:00Z',
    });

void main() {
  test('a report is cut where its tables are, not inside code', () {
    final parts = reportParts('# A\n\n| No. | What |\n|---|:--|\n| R1 | `a|b` \\| c |\n| R2 |\n\ntext\n\n```\na | b\n--|--\n```\n');
    expect(parts.length, 3);
    expect(jsonEncode(parts[1].table), jsonEncode([['No.', 'What'], ['R1', '`a|b` | c'], ['R2', '']]));
    expect(parts[2].text.contains('a | b\n--|--'), isTrue);
    expect(reportParts('').isEmpty, isTrue);
  });

  test('the line under a result says what the tools found', () {
    expect(electronicsSummary(_asset({'checks': {'kind': 'logic', 'passed': true, 'met': '24 of 24 checks passed', 'proven': true, 'mhz': 110.4}})), 'Tested in software: 24 of 24 checks passed · rules proven · 110.4 MHz');
    expect(electronicsSummary(_asset({'checks': {'kind': 'circuit', 'passed': false, 'met': '3 of 4 requirements met'}})), 'Not finished: 3 of 4 requirements met');
    expect(electronicsSummary(_asset({'checks': {'kind': 'chip', 'passed': true, 'met': '0.55 × 0.55 mm, 17,236 cells, 50 MHz', 'clock_mhz': 50}})), 'Checked in software: 0.55 × 0.55 mm, 17,236 cells, 50 MHz');
    expect(electronicsSummary(_asset({'checks': {'sheets': 2}})), isNull);
    expect(electronicsSummary(_asset({})), isNull);
    expect(hasThumbnail(_asset({'poster_path': 'u/electronics/x/plot.png'})), isTrue);
    expect(hasThumbnail(_asset({})), isFalse);
  });

  for (final width in [360.0, 1000.0]) {
    testWidgets('the real chip report is readable at $width wide', (t) async {
      t.view.physicalSize = Size(width, 1600);
      t.view.devicePixelRatio = 1;
      addTearDown(t.view.reset);
      const report = '# 4 × 4 multiplier\n\n**Result: every requirement is met.**\n\n## Requirements\n\n'
          '| No. | Requirement | Asked by | Shown by | Result |\n|---|---|---|---|---|\n'
          '| R1 | A column of A and a row of B are taken with a ready/valid handshake, with pauses allowed, and none is lost or doubled | You | 20 checks and 4 proven rules | Proven and tested |\n'
          '| R2 | No overflow | ARO | 2 checks | **Failed** |\n\n## Code\n\n```systemverilog\nmodule systolic #(parameter int N = 4, parameter int DATA_W = 8, parameter int ACC_W = 24) (input logic clk);\nendmodule\n```\n';
      await t.pumpWidget(MaterialApp(theme: AppTheme.light(), home: const Scaffold(body: SingleChildScrollView(padding: EdgeInsets.all(16), child: ReportText(report)))));
      await t.pump();
      expect(t.takeException(), isNull);
      expect(find.byType(Table), findsOneWidget);
      expect(find.textContaining('|---'), findsNothing);
      expect(t.getSize(find.byType(Table)).width, greaterThanOrEqualTo(width - 32));
      // The number keeps one line, the long sentence wraps.
      expect(t.getSize(find.text('R1', findRichText: true)).height, lessThan(24));
      if (width < 500) {
        final long = find.textContaining('ready/valid', findRichText: true);
        expect(t.getSize(long).width, lessThanOrEqualTo(240));
        expect(t.getSize(long).height, greaterThan(40));
      }
    });
  }
}
