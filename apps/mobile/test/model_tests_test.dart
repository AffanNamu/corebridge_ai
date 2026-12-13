import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/jobs_client.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/domain/entities/aro_job.dart';
import 'package:corebridge_mobile/presentation/screens/admin_model_tests.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _FakeJobs extends JobsClient {
  final List<AroJob> jobs;
  Map<String, dynamic>? submitted;
  _FakeJobs(this.jobs) : super('https://example.invalid');

  @override
  Future<List<AroJob>> listJobs({String? conversationId, bool activeOnly = false, int limit = 50, String? engine}) async => jobs;

  @override
  Future<AroPlan> submit(
      {required String engine, required Map<String, dynamic> input, String? title, String? projectId, String? conversationId}) async {
    submitted = {'engine': engine, 'input': input};
    return AroPlan.fromMap(const {'id': 'p1', 'title': 'Model test', 'state': 'approved'});
  }
}

void main() {
  test('the form becomes the job input; mistakes are named', () {
    final ok = benchInput([
      BenchCandidateDraft(model: ' qwen/qwen3-coder ', inputPrice: '0.2', outputPrice: '0.8'),
      BenchCandidateDraft(provider: BenchProvider.anthropic, model: 'claude-haiku-5-5', label: 'Haiku'),
      BenchCandidateDraft(provider: BenchProvider.aro, usdPerSecond: '0,00031'),
    ], planUsd: '10', feesPercent: '15', marginPercent: '50');
    expect(ok.problem, isNull);
    expect(ok.input, {
      'candidates': [
        {
          'provider': 'openrouter',
          'model': 'qwen/qwen3-coder',
          'price': {'input': 0.2, 'output': 0.8}
        },
        {'provider': 'anthropic', 'model': 'claude-haiku-5-5', 'label': 'Haiku'},
        {'provider': 'aro', 'usd_per_second': 0.00031},
      ],
      'plan_usd': 10.0,
      'fees': 0.15,
      'margin': 0.5,
    });

    expect(benchInput([]).problem, 'Add at least one model.');
    expect(benchInput([BenchCandidateDraft()]).problem, contains('model name'));
    expect(benchInput([BenchCandidateDraft(model: 'x', inputPrice: '1')]).problem, contains('both prices'));
    expect(benchInput([BenchCandidateDraft(model: 'x')], planUsd: '0').problem, contains('Plan price'));
    expect(benchInput([BenchCandidateDraft(model: 'x')], marginPercent: '99').problem, contains('Profit'));
  });

  testWidgets('admins start a test after confirming and see finished reports', (tester) async {
    final fake = _FakeJobs([
      AroJob.fromMap(const {
        'id': 'j1',
        'engine': benchEngineId,
        'title': 'Model test',
        'state': 'completed',
        'progress': 1,
        'created_at': '2026-12-13T10:00:00Z',
        'output': {'report': '# ARO Code model test\n\n| Model | Right |\n|---|---|\n| Tiny | 5/6 |\n'},
      }),
      AroJob.fromMap(const {'id': 'j2', 'engine': 'research.report', 'title': 'Other', 'state': 'completed'}),
    ]);
    tester.view.physicalSize = const Size(1200, 2400);
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ProviderScope(
      overrides: [jobsClientProvider.overrideWithValue(fake)],
      child: MaterialApp(theme: AppTheme.dark(), home: const Scaffold(body: ModelTestsTab())),
    ));
    await tester.pumpAndSettle();

    expect(find.textContaining('Model test ·'), findsOneWidget); // only the bench job is listed
    await tester.tap(find.textContaining('Model test ·'));
    await tester.pumpAndSettle();
    expect(find.textContaining('5/6'), findsOneWidget);

    await tester.enterText(find.widgetWithText(TextFormField, 'Model name'), 'qwen/qwen3-coder');
    await tester.tap(find.byKey(const Key('bench-run')));
    await tester.pumpAndSettle();
    expect(find.textContaining('BENCH_OPENROUTER_KEY'), findsWidgets);
    await tester.tap(find.widgetWithText(FilledButton, 'Run'));
    await tester.pumpAndSettle();
    expect(fake.submitted?['engine'], benchEngineId);
    expect(((fake.submitted?['input'] as Map)['candidates'] as List).single, {'provider': 'openrouter', 'model': 'qwen/qwen3-coder'});
  });
}
