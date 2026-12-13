import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/connect_client.dart';
import 'package:corebridge_mobile/domain/entities/aro_connection.dart';
import 'package:corebridge_mobile/presentation/widgets/connect_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

/// The server's connections, without a network.
class _FakeConnect extends ConnectClient {
  final List<AroConnection> connections;
  _FakeConnect(this.connections) : super('');

  @override
  Future<List<AroConnection>> list({String? kind}) async => connections;
}

Widget _card(Map<String, dynamic> event, List<AroConnection> connections) => ProviderScope(
      overrides: [connectClientProvider.overrideWithValue(_FakeConnect(connections))],
      child: MaterialApp(home: Scaffold(body: ConnectCard(item: connectItem(event, DateTime(2026, 12, 13))))),
    );

void main() {
  test('a one-tap GitHub connection says so; older connections are tokens', () {
    final app = AroConnection.fromMap({'id': 'c1', 'provider': 'github', 'login': 'octo', 'auth': 'oauth'});
    final token = AroConnection.fromMap({'id': 'c2', 'provider': 'github', 'login': 'octo'});
    expect(app.isApp, isTrue);
    expect(token.isApp, isFalse);
    expect(token.auth, 'token');
  });

  test('a connect event becomes a chat item that keeps what the card needs', () {
    final item = connectItem({'type': 'connect', 'provider': 'github', 'label': 'GitHub', 'status': 'missing', 'oneTap': true, 'reason': 'to push'},
        DateTime(2026, 12, 13));
    expect(item.kind, 'connect');
    expect(item.text, 'GitHub');
    expect(item.detail, 'github');
    expect(item.input, contains('"oneTap":true'));
  });

  testWidgets('Connect card: one tap for GitHub, nothing to paste', (tester) async {
    await tester
        .pumpWidget(_card({'provider': 'github', 'label': 'GitHub', 'status': 'missing', 'oneTap': true, 'reason': 'to create the repository'}, []));
    await tester.pumpAndSettle();
    expect(find.text('Connect GitHub'), findsWidgets);
    expect(find.textContaining('ARO needs your GitHub account to create the repository.'), findsOneWidget);
    expect(find.textContaining('Install & Authorize'), findsOneWidget);
    expect(find.textContaining('paste'), findsOneWidget, reason: 'says there is nothing to copy or paste');
  });

  testWidgets('Connect card: Supabase opens its form; a refused key asks to connect again', (tester) async {
    await tester.pumpWidget(_card({'provider': 'supabase', 'label': 'Supabase', 'status': 'needs_reauth', 'oneTap': false}, []));
    await tester.pumpAndSettle();
    expect(find.text('Connect Supabase again'), findsOneWidget);
    expect(find.textContaining("stopped accepting ARO's key"), findsOneWidget);
  });

  testWidgets('Connect card: already connected shows the account and what to do next', (tester) async {
    final octo = AroConnection.fromMap({'id': 'c1', 'provider': 'github', 'login': 'octo', 'auth': 'oauth'});
    await tester.pumpWidget(_card({'provider': 'github', 'label': 'GitHub', 'status': 'missing', 'oneTap': true}, [octo]));
    await tester.pumpAndSettle();
    expect(find.text('GitHub connected as @octo'), findsOneWidget);
    expect(find.textContaining('Work in'), findsOneWidget);
    expect(find.widgetWithText(FilledButton, 'Connect GitHub'), findsNothing);
  });
}
