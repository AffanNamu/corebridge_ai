// Workspace after a dropped connection: the run pauses with a plain message and Continue. Continue sends the cut-off
// message again with the task's session id, so the server either recovers its newer checkpoint or starts the task.
import 'dart:io';

import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/agent_client.dart';
import 'package:corebridge_mobile/core/network/connect_client.dart';
import 'package:corebridge_mobile/core/network/studio_client.dart';
import 'package:corebridge_mobile/core/network/tool_servers_client.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/utils/cancel_token.dart';
import 'package:corebridge_mobile/data/remote/firebase/firebase_service.dart';
import 'package:corebridge_mobile/data/repositories_impl/mcp_servers_repository.dart';
import 'package:corebridge_mobile/data/repositories_impl/workspace_session_repository.dart';
import 'package:corebridge_mobile/domain/entities/agent_session.dart';
import 'package:corebridge_mobile/domain/entities/mcp_server.dart';
import 'package:corebridge_mobile/domain/entities/user_api_keys.dart';
import 'package:corebridge_mobile/domain/entities/workspace_session.dart';
import 'package:corebridge_mobile/domain/repositories/user_settings_repository.dart';
import 'package:corebridge_mobile/presentation/screens/workspace_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _Firebase implements FirebaseService {
  @override
  String? get currentUserId => 'u1';
  @override
  dynamic noSuchMethod(Invocation i) => throw UnimplementedError('${i.memberName}');
}

class _Settings implements UserSettingsRepository {
  @override
  Future<UserApiKeys> getApiKeys(String uid) async => const UserApiKeys();
  @override
  dynamic noSuchMethod(Invocation i) => throw UnimplementedError('${i.memberName}');
}

class _Mcp implements McpServersStore {
  @override
  Future<List<McpServer>> load(String uid) async => const [];
  @override
  Future<void> clear(String uid) async {}
}

class _Workspaces implements WorkspaceSessionRepository {
  @override
  Future<WorkspaceSession> save(WorkspaceSession s) async => s.copyWith(id: 'w1');
  @override
  dynamic noSuchMethod(Invocation i) => throw UnimplementedError('${i.memberName}');
}

class _Studio extends StudioClient {
  final calls = <({bool continueRun, String? sessionId, bool hasState, String? message, bool resend})>[];
  _Studio() : super('x');

  @override
  Stream<AgentEvent> run({
    required String provider,
    required String model,
    required String apiKey,
    String? message,
    bool continueRun = false,
    Map<String, dynamic>? state,
    String? sessionId,
    bool resend = false,
    Map<String, dynamic>? confirm,
    List<Map<String, String>> images = const [],
    CancelToken? cancelToken,
  }) async* {
    calls.add((continueRun: continueRun, sessionId: sessionId, hasState: state != null, message: message, resend: resend));
    if (calls.length == 1) {
      yield const AgentEvent('status', {'type': 'status', 'text': 'Thinking…'});
      throw const HttpException('Connection closed while receiving data, uri = https://example.supabase.co/functions/v1/aro-studio');
    }
    yield const AgentEvent('text', {'type': 'text', 'text': 'Here is your plan.'});
    yield const AgentEvent('done', {'type': 'done', 'status': 'completed'});
  }
}

void main() {
  testWidgets('a dropped connection pauses Workspace, and Continue sends the message again with the same session id', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 1400);
    addTearDown(t.view.reset);
    final studio = _Studio();
    await t.pumpWidget(ProviderScope(
      overrides: [
        firebaseServiceProvider.overrideWithValue(_Firebase()),
        userSettingsRepositoryProvider.overrideWithValue(_Settings()),
        mcpServersRepositoryProvider.overrideWithValue(_Mcp()),
        toolServersClientProvider.overrideWithValue(ToolServersClient(ConnectClient(''))),
        workspaceSessionRepositoryProvider.overrideWithValue(_Workspaces()),
        studioClientProvider.overrideWithValue(studio),
      ],
      child: MaterialApp(theme: AppTheme.dark(), home: const WorkspaceScreen()),
    ));
    await t.pump(const Duration(milliseconds: 300));

    await t.enterText(find.byType(TextField).first, 'Plan a 3-day trip');
    await t.pump();
    await t.tap(find.byIcon(Icons.arrow_upward_rounded));
    for (var i = 0; i < 10; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    expect(studio.calls, hasLength(1));
    final id = studio.calls.first.sessionId;
    expect(id, matches(RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')));
    expect(find.text(droppedConnectionMessage), findsOneWidget);
    expect(find.textContaining('Connection closed while receiving data'), findsNothing);

    await t.tap(find.text('Continue'));
    for (var i = 0; i < 10; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    expect(studio.calls, hasLength(2));
    final again = studio.calls[1];
    expect([again.continueRun, again.resend, again.hasState, again.sessionId, again.message], [true, true, false, id, 'Plan a 3-day trip']);
    expect(find.text('Here is your plan.'), findsOneWidget);
    expect(find.text('Continue'), findsNothing);
  });
}
