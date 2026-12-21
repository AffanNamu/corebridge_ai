// ARO Code's "Install packages without asking" setting (docs/ARO_ENVIRONMENTS.md 2.5): off by default, saved with the
// user's account when changed, and sent with every run as autoPackages.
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
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

class _Firebase implements FirebaseService {
  @override
  String? get currentUserId => 'u1';
  @override
  dynamic noSuchMethod(Invocation i) => throw UnimplementedError('${i.memberName}');
}

class _Settings implements UserSettingsRepository {
  bool auto;
  final saved = <bool>[];
  _Settings({this.auto = false});
  @override
  Future<UserApiKeys> getApiKeys(String uid) async => const UserApiKeys();
  @override
  Future<bool> getAutoPackages(String uid) async => auto;
  @override
  Future<void> setAutoPackages(String uid, bool on) async {
    saved.add(on);
    auto = on;
  }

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
  final sent = <bool>[];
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
    sent.add(autoPackages);
    yield const AgentEvent('done', {'type': 'done', 'status': 'completed'});
  }
}

void main() {
  const repo = GitHubRepo(provider: 'github', host: 'github.com', owner: 'acme', name: 'app', defaultBranch: 'main', isPrivate: true, canPush: true);

  Future<void> open(WidgetTester t, _Settings settings, _Agent agent) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 1400);
    addTearDown(t.view.reset);
    await t.pumpWidget(ProviderScope(
      overrides: [
        firebaseServiceProvider.overrideWithValue(_Firebase()),
        userSettingsRepositoryProvider.overrideWithValue(settings),
        connectClientProvider.overrideWithValue(_Connect()),
        gitHubApiProvider.overrideWithValue(_GitHub()),
        mcpServersRepositoryProvider.overrideWithValue(_Mcp()),
        agentSessionRepositoryProvider.overrideWithValue(_Sessions()),
        agentClientProvider.overrideWithValue(agent),
      ],
      child: MaterialApp(theme: AppTheme.dark(), home: const RepoAgentScreen(repo: repo)),
    ));
    await t.pump(const Duration(milliseconds: 300));
  }

  Future<void> send(WidgetTester t) async {
    await t.enterText(find.byType(TextField).first, 'Add a date picker');
    await t.pump();
    await t.tap(find.byTooltip('Send'));
    for (var i = 0; i < 10; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
  }

  testWidgets('off by default: ARO asks before new packages, and runs say so', (t) async {
    final settings = _Settings();
    final agent = _Agent();
    await open(t, settings, agent);
    final tile = t.widget<SwitchListTile>(find.byKey(const ValueKey('auto-packages')));
    expect(tile.value, isFalse);
    expect(find.textContaining("ARO asks before adding a package your project doesn't use yet"), findsOneWidget);
    await send(t);
    expect(agent.sent, [false]);
  });

  testWidgets('turning it on saves it and sends it with the run', (t) async {
    final settings = _Settings();
    final agent = _Agent();
    await open(t, settings, agent);
    await t.tap(find.byKey(const ValueKey('auto-packages')));
    await t.pump();
    expect(settings.saved, [true]);
    expect(find.textContaining('Look-alike names, brand-new or rarely downloaded packages and other registries still ask.'), findsOneWidget);
    await send(t);
    expect(agent.sent, [true]);
  });

  testWidgets('a saved choice is loaded', (t) async {
    await open(t, _Settings(auto: true), _Agent());
    expect(t.widget<SwitchListTile>(find.byKey(const ValueKey('auto-packages'))).value, isTrue);
  });
}
