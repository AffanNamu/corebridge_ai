// Opening a repository by name from a code chat ("open bakery-site and add a contact page"): that repository's chat
// opens in place of this one, sends the rest of the message there, and carries the conversation so far.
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
import 'package:corebridge_mobile/presentation/widgets/repo_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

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

typedef _Call = ({String repo, String? message, String? carried, String? carriedFrom});

class _Agent extends AgentClient {
  final calls = <_Call>[];
  final bool choose;
  _Agent({this.choose = false}) : super('x');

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
    calls.add((repo: '$repoOwner/$repoName', message: message, carried: carried, carriedFrom: carriedFrom));
    if (repoName == 'app' && message!.startsWith('rename')) {
      yield const AgentEvent('text', {'type': 'text', 'text': 'Renamed Login to Sign in in 3 files.'});
      yield const AgentEvent('state', {'type': 'state', 'state': {'repo': {'owner': 'acme', 'name': 'app'}, 'workBranch': 'aro/rename', 'commits': []}});
    } else if (repoName == 'app') {
      final site = {'provider': 'github', 'host': 'github.com', 'owner': 'acme', 'name': 'bakery-site', 'connectionId': 'c1', 'defaultBranch': 'main', 'private': true, 'canPush': true};
      yield choose
          ? AgentEvent('open_repo', {'type': 'open_repo', 'choices': [site, {...site, 'owner': 'shop-team'}], 'task': 'do the same here', 'text': 'Which one?'})
          : AgentEvent('open_repo', {'type': 'open_repo', 'repo': site, 'task': 'do the same here', 'text': 'Opening acme/bakery-site.'});
    } else {
      yield const AgentEvent('text', {'type': 'text', 'text': 'Renamed it here too.'});
    }
    yield const AgentEvent('done', {'type': 'done', 'status': 'completed'});
  }
}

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

  Future<_Agent> open(WidgetTester t, {bool choose = false}) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 844);
    addTearDown(t.view.reset);
    final agent = _Agent(choose: choose);
    final router = GoRouter(initialLocation: '/code/repo', initialExtra: repo, routes: [
      GoRoute(
        path: '/code/repo',
        builder: (context, state) {
          final extra = state.extra;
          if (extra is OpenRepoRequest) return RepoAgentScreen(key: ValueKey(extra.repo.fullName), repo: extra.repo, opening: extra);
          return RepoAgentScreen(repo: extra as GitHubRepo);
        },
      ),
    ]);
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
      child: RepaintBoundary(key: shot, child: MaterialApp.router(theme: AppTheme.dark(), routerConfig: router)),
    ));
    await t.pump(const Duration(milliseconds: 300));
    return agent;
  }

  Future<void> send(WidgetTester t, String text) async {
    await t.enterText(find.byType(TextField).first, text);
    await t.pump();
    await t.tap(find.byTooltip('Send'));
    for (var i = 0; i < 15; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
  }

  testWidgets('"open bakery-site and do the same here" opens that chat, sends the task, and carries the conversation', (t) async {
    final agent = await open(t);
    await send(t, 'rename Login to Sign in');
    await send(t, 'open bakery-site and do the same here');
    for (var i = 0; i < 15; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }

    expect(agent.calls.map((c) => c.repo), ['acme/app', 'acme/app', 'acme/bakery-site']);
    final there = agent.calls.last;
    expect(there.message, 'do the same here');
    expect(there.carriedFrom, 'acme/app');
    expect(there.carried, contains('User: rename Login to Sign in'));
    expect(there.carried, contains('ARO: Renamed Login to Sign in in 3 files.'));
    expect(find.text('acme/bakery-site'), findsOneWidget, reason: 'the picker at the top shows the opened repository');
    expect(find.textContaining('Opened acme/bakery-site from acme/app'), findsOneWidget);
    expect(find.text('Renamed it here too.'), findsOneWidget);
    if (_shots != null) {
      await t.runAsync(() async {
        final boundary = shot.currentContext!.findRenderObject()! as RenderRepaintBoundary;
        final image = await boundary.toImage(pixelRatio: 2);
        final png = await image.toByteData(format: ui.ImageByteFormat.png);
        File('$_shots/aro-code-open-repo.png').writeAsBytesSync(png!.buffer.asUint8List());
      });
    }
  });

  testWidgets('a name two repositories share: ARO asks which one, then opens it', (t) async {
    final agent = await open(t, choose: true);
    await send(t, 'open bakery-site and do the same here');
    expect(find.text('Which repository?'), findsOneWidget);
    await t.tap(find.byKey(const ValueKey('open-choice-shop-team/bakery-site')));
    for (var i = 0; i < 15; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    expect(agent.calls.last.repo, 'shop-team/bakery-site');
    expect(agent.calls.last.message, 'do the same here');
  });

  test('the carried conversation keeps the newest part', () {
    final items = [
      for (var i = 0; i < 50; i++) AgentTimelineItem(kind: i.isEven ? 'user' : 'text', text: 'message $i ${'x' * 200}', at: DateTime(2026)),
      AgentTimelineItem(kind: 'tool', text: 'read_file', at: DateTime(2026)),
    ];
    final carried = carriedConversation(items, maxChars: 1000);
    expect(carried.length, 1000);
    expect(carried, contains('message 49'));
    expect(carried, isNot(contains('read_file')));
  });
}
