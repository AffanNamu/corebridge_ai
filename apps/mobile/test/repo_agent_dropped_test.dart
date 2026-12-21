// ARO Code after a dropped connection (phone locked, network changed): the run pauses with a plain message and
// Continue, and every run of a task carries one session id so the server can pick up from its last saved step.
import 'dart:io';
import 'dart:ui' as ui;

import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/agent_client.dart';
import 'package:corebridge_mobile/core/network/connect_client.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/utils/cancel_token.dart';
import 'package:corebridge_mobile/data/remote/firebase/firebase_service.dart';
import 'package:corebridge_mobile/data/remote/github/github_api.dart';
import 'package:corebridge_mobile/data/repositories_impl/mcp_servers_repository.dart';
import 'package:corebridge_mobile/domain/entities/agent_session.dart';
import 'package:corebridge_mobile/domain/entities/aro_connection.dart';
import 'package:corebridge_mobile/domain/entities/github_repo.dart';
import 'package:corebridge_mobile/domain/entities/mcp_server.dart';
import 'package:corebridge_mobile/domain/entities/user_api_keys.dart';
import 'package:corebridge_mobile/domain/repositories/agent_session_repository.dart';
import 'package:corebridge_mobile/domain/repositories/user_settings_repository.dart';
import 'package:corebridge_mobile/presentation/screens/repo_agent_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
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
  Future<bool> getAutoPackages(String uid) async => false;
  @override
  dynamic noSuchMethod(Invocation i) => throw UnimplementedError('${i.memberName}');
}

const _conn = AroConnection(id: 'c1', provider: 'github', kind: 'source', host: 'github.com', login: 'acme', auth: 'oauth');

class _Connect extends ConnectClient {
  _Connect() : super('');
  @override
  Future<AroConnection?> forRepo(String uid, UserSettingsRepository settings, GitHubRepo repo) async => _conn;
  @override
  Future<AroConnection?> github(String uid, UserSettingsRepository settings) async => _conn;
}

class _GitHub extends GitHubApi {
  @override
  Future<List<String>> listBranches(String connection, String owner, String repo) async => ['main'];
}

class _Mcp implements McpServersStore {
  @override
  Future<List<McpServer>> load(String uid) async => const [];
  @override
  Future<void> clear(String uid) async {}
}

class _Sessions implements AgentSessionRepository {
  @override
  Future<AgentSession> save(AgentSession session) async => session.copyWith(id: 's1');
  @override
  dynamic noSuchMethod(Invocation i) => throw UnimplementedError('${i.memberName}');
}

class _Agent extends AgentClient {
  final calls = <({bool continueRun, String? sessionId, bool hasState, String? message, bool resend})>[];
  _Agent() : super('x');

  @override
  Stream<AgentEvent> run({
    required String provider,
    required String model,
    required String apiKey,
    required String connectionId,
    required String repoOwner,
    required String repoName,
    String? baseBranch,
    String pushMode = 'branch',
    String? message,
    bool continueRun = false,
    Map<String, dynamic>? state,
    String? sessionId,
    bool resend = false,
    String? carried,
    String? carriedFrom,
    Map<String, dynamic>? confirm,
    Map<String, dynamic>? answer,
    bool? spec,
    bool newProject = false,
    bool autoPackages = false,
    List<Map<String, String>> images = const [],
    CancelToken? cancelToken,
  }) async* {
    calls.add((continueRun: continueRun, sessionId: sessionId, hasState: state != null, message: message, resend: resend));
    if (calls.length == 1) {
      yield const AgentEvent('status', {'type': 'status', 'message': 'Reading the repository…'});
      throw const HttpException('Connection closed while receiving data, uri = https://example.supabase.co/functions/v1/aro-agent');
    }
    yield const AgentEvent('done', {'type': 'done', 'status': 'completed'});
  }
}

// ARO_SHOTS=<dir> saves a screenshot of the paused run.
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

void main() {
  setUpAll(() async {
    if (_shots == null) return;
    const roboto = ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf'];
    for (final family in ['Inter', 'Roboto', 'FlutterTest']) {
      await _font(family, roboto);
    }
    await _font('MaterialIcons', ['MaterialIcons-Regular.otf']);
    Directory(_shots!).createSync(recursive: true);
  });
  final shot = GlobalKey();

  const repo = GitHubRepo(provider: 'github', host: 'github.com', owner: 'acme', name: 'app', defaultBranch: 'main', isPrivate: true, canPush: true);

  testWidgets('a dropped connection pauses the run, and Continue resumes it with the same session id', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 844);
    addTearDown(t.view.reset);
    final agent = _Agent();
    await t.pumpWidget(ProviderScope(
      overrides: [
        firebaseServiceProvider.overrideWithValue(_Firebase()),
        userSettingsRepositoryProvider.overrideWithValue(_Settings()),
        connectClientProvider.overrideWithValue(_Connect()),
        gitHubApiProvider.overrideWithValue(_GitHub()),
        mcpServersRepositoryProvider.overrideWithValue(_Mcp()),
        agentSessionRepositoryProvider.overrideWithValue(_Sessions()),
        agentClientProvider.overrideWithValue(agent),
      ],
      child: RepaintBoundary(key: shot, child: MaterialApp(theme: AppTheme.dark(), home: const RepoAgentScreen(repo: repo))),
    ));
    await t.pump(const Duration(milliseconds: 300));

    await t.enterText(find.byType(TextField).first, 'I want you to deeply understand this repo');
    await t.pump();
    await t.tap(find.byTooltip('Send'));
    for (var i = 0; i < 10; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }

    expect(agent.calls, hasLength(1));
    final first = agent.calls.first.sessionId;
    expect(first, matches(RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')));
    expect(find.text(droppedConnectionMessage), findsOneWidget);
    expect(find.textContaining('Connection closed while receiving data'), findsNothing);
    expect(find.text('Continue'), findsOneWidget);
    if (_shots != null) {
      await t.runAsync(() async {
        final boundary = shot.currentContext!.findRenderObject()! as RenderRepaintBoundary;
        final image = await boundary.toImage(pixelRatio: 2);
        final png = await image.toByteData(format: ui.ImageByteFormat.png);
        File('$_shots/aro-code-dropped.png').writeAsBytesSync(png!.buffer.asUint8List());
      });
    }

    await t.tap(find.text('Continue'));
    for (var i = 0; i < 10; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    expect(agent.calls, hasLength(2));
    expect(agent.calls[1].continueRun, isTrue);
    expect(agent.calls[1].hasState, isFalse);
    expect(agent.calls[1].sessionId, first);
    // No state came back before the drop, so the first message goes again; the server drops it if it saved a step.
    expect(agent.calls[1].message, 'I want you to deeply understand this repo');
    expect(agent.calls[1].resend, isTrue);
    expect(agent.calls[0].resend, isFalse);
  });

  test('isDroppedConnection knows a dropped stream from other errors', () {
    expect(isDroppedConnection(const HttpException('Connection closed while receiving data')), isTrue);
    expect(isDroppedConnection(const SocketException('Software caused connection abort')), isTrue);
    expect(isDroppedConnection(Exception('Connection reset by peer')), isTrue);
    expect(isDroppedConnection(Exception('OpenRouter could not answer (500)')), isFalse);
  });
}
