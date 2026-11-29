import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/domain/entities/aro_job.dart';
import 'package:corebridge_mobile/presentation/screens/history_screen.dart';
import 'package:corebridge_mobile/presentation/widgets/chat_message_bubble.dart';
import 'package:corebridge_mobile/presentation/widgets/plan_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Map<String, dynamic> _job(String state, {String stage = '', double progress = 0, String? asset, String? error}) => {
      'id': 'j-$state', 'plan_id': 'p1', 'engine': 'research.report', 'title': 'Research and write the report', 'state': state,
      'stage': stage, 'progress': progress, 'asset_id': asset, 'error_message': error, 'quote_credits': 0,
    };

AroPlan _plan(String state, List<Map<String, dynamic>> jobs, {List<String> notes = const []}) => AroPlan.fromMap({
      'id': 'p1', 'title': 'Research: solar in Kano', 'summary': 'ARO searches the web and writes a report.', 'state': state,
      'total_credits': 0, 'notes': notes, 'jobs': jobs,
    });

Future<void> _pump(WidgetTester tester, Widget child) =>
    tester.pumpWidget(MaterialApp(theme: AppTheme.dark(), home: Scaffold(body: SingleChildScrollView(child: child))));

void main() {
  test('plans and jobs parse; progress and status follow the jobs', () {
    final plan = _plan('approved', [_job('completed', asset: 'a1'), _job('running', stage: 'Searching the web', progress: 0.5)]);
    expect(plan.isRunning, isTrue);
    expect(plan.progress, 0.75);
    expect(plan.jobs[1].statusLine, 'Searching the web');
    expect(AroJob.fromMap(_job('failed', error: 'No web sources')).statusLine, 'No web sources');
    expect(JobState.parse('weird'), JobState.failed);
    expect(_plan('approved', [_job('completed'), _job('cancelled')]).isFinished, isTrue);
  });

  test('plan blocks in chat are recognised; anything else is ignored', () {
    expect(planIdFrom('{"plan_id":"0b6f4f3e-1b2c-4d5e-8f90-123456789abc"}'), '0b6f4f3e-1b2c-4d5e-8f90-123456789abc');
    expect(planIdFrom('{"plan_id":"../../etc"}'), isNull);
    expect(planIdFrom('not json'), isNull);
  });

  testWidgets('a proposed plan asks for approval and lists what ARO cannot do yet', (tester) async {
    var approved = false, cancelled = false, inChat = false;
    await _pump(tester, PlanCardView(
      plan: _plan('proposed', [_job('waiting_for_user_approval')], notes: ['Producing the music and vocals: the Music Studio is coming soon.']),
      onApprove: () => approved = true,
      onCancel: () => cancelled = true,
      onAnswerInChat: () => inChat = true,
      onOpenResult: (_) {},
    ));
    expect(find.text('Plan · waiting for your approval'), findsOneWidget);
    expect(find.text('Free'), findsOneWidget);
    expect(find.textContaining('Music Studio is coming soon'), findsOneWidget);
    await tester.tap(find.text('Approve'));
    await tester.tap(find.text('Cancel'));
    await tester.tap(find.text('Answer in chat instead'));
    expect([approved, cancelled, inChat], [true, true, true]);
  });

  testWidgets('a running plan shows progress and can be cancelled; a finished one opens its result', (tester) async {
    await _pump(tester, PlanCardView(
      plan: _plan('approved', [_job('reviewing', stage: 'Checking key claims against sources', progress: 0.75)]),
      onApprove: () {}, onCancel: () {}, onOpenResult: (_) {},
    ));
    expect(find.text('Working in the background · 75%'), findsOneWidget);
    expect(find.text('Checking key claims against sources'), findsOneWidget);
    expect(find.byType(LinearProgressIndicator), findsOneWidget);
    expect(find.text('Approve'), findsNothing);

    AroJob? opened;
    await _pump(tester, PlanCardView(
      plan: _plan('approved', [_job('completed', asset: 'a1')]),
      onApprove: () {}, onCancel: () {}, onOpenResult: (j) => opened = j,
    ));
    expect(find.text('Plan · done'), findsOneWidget);
    await tester.tap(find.text('Open result'));
    expect(opened?.assetId, 'a1');
  });

  testWidgets('a failed job says why in History', (tester) async {
    await _pump(tester, JobHistoryCard(job: AroJob.fromMap(_job('failed', error: 'No web sources could be found.')), timeLabel: 'Nov 29'));
    expect(find.text('No web sources could be found. · Nov 29'), findsOneWidget);
  });
}
