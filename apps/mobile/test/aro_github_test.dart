import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/aro_keys_client.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/presentation/screens/aro_github_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class FakeKeys extends AroKeysClient {
  final keys = <AroApiKey>[];
  final revoked = <String>[];
  FakeKeys() : super('https://functions.example');

  @override
  Future<List<AroApiKey>> list() async => List.of(keys);

  @override
  Future<({AroApiKey key, String secret})> create(String name) async {
    final key = AroApiKey(id: 'k${keys.length + 1}', name: name, prefix: 'aro_sk_AbCd', createdAt: DateTime(2026, 11, 29));
    keys.add(key);
    return (key: key, secret: 'aro_sk_AbCd${'x' * 36}');
  }

  @override
  Future<bool> revoke(String id) async {
    revoked.add(id);
    keys.removeWhere((k) => k.id == id);
    return true;
  }
}

void main() {
  testWidgets('make a key (shown once), see it listed, revoke it; the workflow is shown', (tester) async {
    tester.view.physicalSize = const Size(1200, 2600);
    addTearDown(tester.view.resetPhysicalSize);
    final fake = FakeKeys();
    await tester.pumpWidget(ProviderScope(
      overrides: [aroKeysClientProvider.overrideWithValue(fake)],
      child: MaterialApp(theme: AppTheme.dark(), home: const AroGitHubScreen()),
    ));
    await tester.pumpAndSettle();
    expect(find.textContaining('AffanNamu/corebridge_ai/integrations/github-action@master'), findsOneWidget);
    expect(find.textContaining('secrets.ARO_API_KEY'), findsOneWidget);

    await tester.tap(find.text('New API key'));
    await tester.pumpAndSettle();
    await tester.enterText(find.byType(TextField), 'acme/app');
    await tester.tap(find.text('Create'));
    await tester.pumpAndSettle();
    expect(find.text('Copy your key now'), findsOneWidget);
    expect(find.byKey(const Key('aro-key-secret')), findsOneWidget);
    await tester.tap(find.text('I saved it'));
    await tester.pumpAndSettle();

    expect(find.text('acme/app'), findsOneWidget);
    expect(find.textContaining('never used'), findsOneWidget);
    expect(find.byKey(const Key('aro-key-secret')), findsNothing, reason: 'the key is not shown again');

    await tester.tap(find.byTooltip(RegExp('^More for ')).first);
    await tester.pumpAndSettle();
    await tester.tap(find.text('Revoke'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Revoke'));
    await tester.pumpAndSettle();
    expect(fake.revoked, ['k1']);
    expect(find.text('acme/app'), findsNothing);
  });
}
