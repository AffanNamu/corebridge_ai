import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/api_client.dart';
import 'package:corebridge_mobile/core/providers/selected_model_provider.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/presentation/screens/usage_stats_screen.dart';
import 'package:corebridge_mobile/presentation/widgets/model_picker_chip.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class FakeRouter extends AiRouterClient {
  final bool admin;
  FakeRouter({this.admin = false}) : super('https://functions.example');

  @override
  Future<Map<String, dynamic>> usage({int days = 30}) async => {
        'credits': 14,
        'totals': {
          'today': {'requests': 6, 'credits': 6, 'tokens': 1965, 'areas': {'chat': 2, 'agent': 1, 'job': 0}},
          'month': {'requests': 41, 'credits': 12, 'tokens': 52000, 'areas': {'chat': 30, 'agent': 8, 'job': 3}},
        },
        'daily': [for (var i = 0; i < 30; i++) {'day': '2026-11-${(i + 1).toString().padLeft(2, '0')}', 'requests': i == 29 ? 6 : i % 3, 'credits': 0, 'tokens': 100}],
        'by_model': [
          {'model_id': 'aro-1.5', 'name': 'ARO 1.5', 'requests': 33, 'credits': 0},
          {'model_id': 'aro-code', 'name': 'ARO 1.5 · Code', 'requests': 8, 'credits': 12},
        ],
        'jobs': {'completed': 3, 'credits': 4},
        'is_admin': admin,
        'allowance': admin
            ? null
            : {
                'allowed': true,
                'max_concurrent_agents': 2,
                'window': {'hours': 3, 'input_used': 300000, 'output_used': 200000, 'total_limit': 2000000, 'resets_at': '2026-12-01T18:00:00Z'},
                'day': {'used': 1200000, 'limit': 8000000},
                'month': {'used': 9000000, 'limit': 60000000},
              },
        'ledger': [
          {'delta': -6, 'reason': 'usage', 'model_id': 'aro-code', 'at': '2026-11-30T10:00:00Z'},
          {'delta': 20, 'reason': 'purchase', 'model_id': null, 'at': '2026-11-29T09:00:00Z'},
        ],
      };

  @override
  Future<Map<String, dynamic>> overview() async => {
        'plan': {'id': 'free', 'name': 'Free'},
        'models': [
          {'id': 'aro-1.5', 'name': 'ARO 1.5', 'included': true, 'daily_limit': 30, 'used_today': 6},
          {'id': 'aro-code', 'name': 'ARO 1.5 · Code', 'included': true, 'daily_limit': 5, 'used_today': 5},
          {'id': 'aro-vision', 'name': 'ARO 1.5 · Vision', 'included': false, 'daily_limit': null, 'used_today': 0},
        ],
      };
}

void main() {
  testWidgets('usage page: meters, today and month, chart, models and credit history', (tester) async {
    tester.view.physicalSize = const Size(900, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ProviderScope(
      overrides: [aiRouterClientProvider.overrideWithValue(FakeRouter())],
      child: MaterialApp(theme: AppTheme.dark(), home: const UsageStatsScreen()),
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.text('Plan: Free'), findsOneWidget);
    expect(find.text('6 of 30 today'), findsOneWidget);
    expect(find.text('5 of 5 today'), findsOneWidget);
    expect(find.textContaining('Vision'), findsNothing, reason: 'models not in the plan have no meter');
    expect(find.text('Today'), findsOneWidget);
    expect(find.text('This month'), findsOneWidget);
    expect(find.text('41'), findsOneWidget);
    expect(find.text('52.0k'), findsOneWidget);
    expect(find.text('Busiest day: 6 requests'), findsOneWidget);
    expect(find.text('8 requests · 12 credits'), findsOneWidget);
    expect(find.text('3 finished · 4 credits'), findsOneWidget);
    expect(find.text('Balance: 14 credits'), findsOneWidget);
    expect(find.text('+20'), findsOneWidget);
    expect(find.text('Used · aro-code'), findsOneWidget);
    // Token allowance: the 3-hour window, today, this month.
    expect(find.text('ARO tokens'), findsOneWidget);
    expect(find.text('This 3-hour window'), findsOneWidget);
    expect(find.text('500.0k of 2.0M'), findsOneWidget);
    expect(find.text('1.2M of 8.0M'), findsOneWidget);
    expect(find.text('9.0M of 60.0M'), findsOneWidget);
    expect(find.text('Up to 2 ARO Code tasks at once.'), findsOneWidget);
  });

  testWidgets('admins see that no limits apply', (tester) async {
    tester.view.physicalSize = const Size(900, 3000);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ProviderScope(
      overrides: [aiRouterClientProvider.overrideWithValue(FakeRouter(admin: true))],
      child: MaterialApp(theme: AppTheme.dark(), home: const UsageStatsScreen()),
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.textContaining('Unlimited: you are an admin'), findsOneWidget);
    expect(find.text('This 3-hour window'), findsNothing);
  });

  testWidgets('chat Mode chip: pick a mode, then back to Normal; hidden in ARO Code', (tester) async {
    final container = ProviderContainer();
    addTearDown(container.dispose);
    await tester.pumpWidget(UncontrolledProviderScope(
      container: container,
      child: MaterialApp(theme: AppTheme.dark(), home: const Scaffold(body: SingleChildScrollView(scrollDirection: Axis.horizontal, child: ModelPickerChip()))),
    ));
    expect(find.text('Mode'), findsOneWidget);
    await tester.tap(find.text('Mode'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Teach me').last);
    await tester.pumpAndSettle();
    expect(container.read(chatModeProvider), 'teach');
    expect(find.text('Teach me'), findsOneWidget);

    await tester.tap(find.text('Teach me'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Normal'));
    await tester.pumpAndSettle();
    expect(container.read(chatModeProvider), isNull);

    await tester.pumpWidget(UncontrolledProviderScope(
      container: container,
      child: MaterialApp(theme: AppTheme.dark(), home: const Scaffold(body: SingleChildScrollView(scrollDirection: Axis.horizontal, child: ModelPickerChip(showChatMode: false)))),
    ));
    expect(find.text('Mode'), findsNothing);
  });
}
