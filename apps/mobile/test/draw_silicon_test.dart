// A tested chip design can be drawn as silicon from its own page (docs/CHIP_LAYOUT.md), and only while that is switched on.
import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/jobs_client.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/domain/entities/aro_asset.dart';
import 'package:corebridge_mobile/domain/entities/aro_job.dart';
import 'package:corebridge_mobile/presentation/widgets/draw_silicon.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _Jobs implements JobsClient {
  final Set<String> on;
  final sent = <(String, Map<String, dynamic>)>[];
  _Jobs(this.on);
  @override
  Future<List<Map<String, dynamic>>> engines() async => [for (final id in on) {'id': id}];
  @override
  Future<AroPlan> submit({required String engine, required Map<String, dynamic> input, String? title, String? projectId, String? conversationId}) async {
    sent.add((engine, input));
    return getPlan('p1');
  }

  @override
  Future<AroPlan> getPlan(String planId) async => AroPlan.fromMap(const {
        'id': 'p1', 'title': 'Draw the silicon', 'state': 'approved',
        'jobs': [
          {'id': 'j1', 'plan_id': 'p1', 'engine': 'electronics.chip', 'title': 'Draw the silicon', 'state': 'completed'},
        ],
      });
  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError('${invocation.memberName}');
}

AroAsset _asset(Map<String, dynamic>? checks) => AroAsset(
      id: 'a1', kind: AssetKind.text, title: 'Matrix multiplier', currentVersion: 1, updatedAt: DateTime(2026), meta: {if (checks != null) 'checks': checks},
    );

Future<void> _show(WidgetTester tester, _Jobs jobs) async {
  await tester.pumpWidget(ProviderScope(
    overrides: [jobsClientProvider.overrideWithValue(jobs)],
    child: MaterialApp(theme: AppTheme.light(), home: Scaffold(body: SingleChildScrollView(child: DrawSilicon(asset: _asset({'kind': 'logic', 'passed': true}))))),
  ));
  await tester.pumpAndSettle();
}

void main() {
  test('only a digital design that passed its tests can be drawn', () {
    expect(canBeDrawn(_asset({'kind': 'logic', 'passed': true})), isTrue);
    for (final checks in [null, {'kind': 'logic', 'passed': false}, {'kind': 'circuit', 'passed': true}, {'kind': 'chip', 'passed': true}]) {
      expect(canBeDrawn(_asset(checks)), isFalse, reason: '$checks');
    }
  });

  testWidgets('one tap starts the drawing of this design, once', (tester) async {
    final jobs = _Jobs({'electronics.design', 'electronics.chip'});
    await _show(tester, jobs);
    final button = find.byKey(const ValueKey('draw-silicon'));
    await tester.tap(button);
    await tester.pumpAndSettle();
    expect(jobs.sent.single.$1, 'electronics.chip');
    expect(jobs.sent.single.$2['from_assets'], ['a1']);
    expect(tester.widget<FilledButton>(button).onPressed, isNull);
  });

  testWidgets('while it is switched off, nothing is offered', (tester) async {
    await _show(tester, _Jobs({'electronics.design'}));
    expect(find.byKey(const ValueKey('draw-silicon')), findsNothing);
    expect(find.textContaining('silicon'), findsNothing);
  });
}
