import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/mcp_probe_client.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/data/repositories_impl/mcp_servers_repository.dart';
import 'package:corebridge_mobile/domain/entities/mcp_server.dart';
import 'package:corebridge_mobile/presentation/screens/connected_tools_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class MemoryStore implements McpServersStore {
  List<McpServer> saved = [];
  @override
  Future<List<McpServer>> load(String uid) async => List.of(saved);
  @override
  Future<void> save(String uid, List<McpServer> servers) async => saved = List.of(servers);
}

class FakeProbe extends McpProbeClient {
  McpServer? probed;
  FakeProbe() : super('https://functions.example');
  @override
  Future<({String serverName, List<McpToolInfo> tools})> probe(McpServer server) async {
    probed = server;
    return (serverName: 'notes', tools: const [
      McpToolInfo(name: 'search_notes', description: 'Search', readOnly: true),
      McpToolInfo(name: 'add_note', description: 'Add', readOnly: false),
    ]);
  }
}

void main() {
  test('McpServer: request shape, Bearer prefix, validation', () {
    const s = McpServer(id: '1', name: 'Notes', url: 'https://mcp.example/mcp', token: 'abc');
    expect(s.toRequest(), {'name': 'Notes', 'url': 'https://mcp.example/mcp', 'headers': {'Authorization': 'Bearer abc'}});
    expect(const McpServer(id: '1', name: 'N', url: 'https://x.example', headerName: 'X-Api-Key', token: 'k').toRequest()['headers'], {'X-Api-Key': 'k'});
    expect(const McpServer(id: '1', name: 'N', url: 'https://x.example').toRequest().containsKey('headers'), isFalse);
    expect(McpServer.validate('Notes', 'http://x.example'), contains('https://'));
    expect(McpServer.validate('', 'https://x.example'), contains('short name'));
    expect(McpServer.validate('Notes', 'https://x.example/mcp'), isNull);
  });

  testWidgets('connect a tool: test it, save it, switch it off, remove it', (tester) async {
    tester.view.physicalSize = const Size(1200, 2400);
    addTearDown(tester.view.resetPhysicalSize);
    final store = MemoryStore();
    final probe = FakeProbe();
    await tester.pumpWidget(ProviderScope(
      overrides: [mcpServersRepositoryProvider.overrideWithValue(store), mcpProbeClientProvider.overrideWithValue(probe)],
      child: MaterialApp(theme: AppTheme.dark(), home: const ConnectedToolsScreen(uid: 'u1')),
    ));
    await tester.pumpAndSettle();
    expect(find.text('No tools connected yet.'), findsOneWidget);

    await tester.tap(find.text('Connect a tool'));
    await tester.pumpAndSettle();
    await tester.enterText(find.widgetWithText(TextField, 'Name'), 'Notes');
    await tester.enterText(find.widgetWithText(TextField, 'MCP server address'), 'http://mcp.example/mcp');
    await tester.tap(find.text('Test'));
    await tester.pumpAndSettle();
    expect(find.textContaining('must start with https://'), findsOneWidget);
    expect(probe.probed, isNull, reason: 'nothing is sent for an invalid address');

    await tester.enterText(find.widgetWithText(TextField, 'MCP server address'), 'https://mcp.example/mcp');
    await tester.enterText(find.widgetWithText(TextField, 'Token (optional)'), 'secret-token');
    await tester.tap(find.text('Test'));
    await tester.pumpAndSettle();
    expect(find.text('Connected: 2 tools'), findsOneWidget);
    expect(find.textContaining('search_notes  (reads only)'), findsOneWidget);
    expect(find.textContaining('add_note  (asks before use)'), findsOneWidget);
    expect(probe.probed!.headerValue, 'Bearer secret-token');

    await tester.tap(find.text('Save'));
    await tester.pumpAndSettle();
    expect(store.saved.single.name, 'Notes');
    expect(find.textContaining('mcp.example  ·  token saved'), findsOneWidget);

    await tester.tap(find.byType(Switch));
    await tester.pumpAndSettle();
    expect(store.saved.single.enabled, isFalse);

    await tester.tap(find.byTooltip('Remove'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Remove'));
    await tester.pumpAndSettle();
    expect(store.saved, isEmpty);
  });
}
