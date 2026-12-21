// A long job goes on by itself (docs/BIG_JOBS.md): when the server ends a round with `auto: true`, the app starts the
// next one with the saved state; tasks done at the same time each keep one row; Stop also ends it between rounds.
import 'dart:async';

import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/agent_client.dart';
import 'package:corebridge_mobile/core/network/connect_client.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/theme_controller.dart';
import 'package:corebridge_mobile/core/utils/agent_story.dart';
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
import 'package:corebridge_mobile/presentation/widgets/live_work.dart';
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

/// Plays one list of events per call and remembers how each call was made. Waits on [gate] at a `hold` event.
class _Agent extends AgentClient {
  final List<List<Map<String, dynamic>>> rounds;
  final Completer<void> gate;
  final calls = <({String? message, bool continueRun, Map<String, dynamic>? state})>[];
  _Agent(this.rounds, this.gate) : super('x');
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
    final events = rounds[calls.length];
    calls.add((message: message, continueRun: continueRun, state: state));
    for (final e in events) {
      if (e['type'] == 'hold') {
        await gate.future;
      } else {
        yield AgentEvent(e['type'] as String, e);
      }
    }
  }
}

const _repo = GitHubRepo(provider: 'github', host: 'github.com', owner: 'acme', name: 'app', defaultBranch: 'main', isPrivate: true, canPush: true);

Future<void> _open(WidgetTester t, _Agent agent, {Key? shot}) async {
  t.view.devicePixelRatio = 2;
  t.view.physicalSize = const Size(780, 1688);
  addTearDown(t.view.reset);
  await t.pumpWidget(ProviderScope(overrides: [
    firebaseServiceProvider.overrideWithValue(_Firebase()), userSettingsRepositoryProvider.overrideWithValue(_Settings()),
    connectClientProvider.overrideWithValue(_Connect()), gitHubApiProvider.overrideWithValue(_GitHub()),
    mcpServersRepositoryProvider.overrideWithValue(_Mcp()), agentSessionRepositoryProvider.overrideWithValue(_Sessions()),
    agentClientProvider.overrideWithValue(agent),
  ], child: RepaintBoundary(key: shot, child: MaterialApp(debugShowCheckedModeBanner: false, theme: AppTheme.light(), builder: (c, child) => AroThemeScope(child: child!), home: const RepoAgentScreen(repo: _repo)))));
  await t.pump(const Duration(milliseconds: 300));
  await t.enterText(find.byType(TextField).first, 'Write the whole app, do not stop');
  await t.pump();
  await t.tap(find.byTooltip('Send'));
  for (var i = 0; i < 12; i++) {
    await t.pump(const Duration(milliseconds: 100));
  }
}

const _task1 = {'type': 'task', 'id': 'p-1', 'title': 'Home and product screens'};
const _task2 = {'type': 'task', 'id': 'p-2', 'title': 'Cart and checkout screens'};
const _round1 = <Map<String, dynamic>>[
  {'type': 'text', 'text': 'I read the website. I am writing the screens now, two parts at the same time.'},
  {'type': 'tool', 'id': 'a', 'name': 'read_file', 'input': 'app/page.tsx'},
  {'type': 'tool_result', 'id': 'a', 'name': 'read_file', 'ok': true, 'output': 'ok'},
  {'type': 'tool', 'id': 'b', 'name': 'read_file', 'input': 'app/cart/page.tsx'},
  {'type': 'tool_result', 'id': 'b', 'name': 'read_file', 'ok': true, 'output': 'ok'},
  {..._task1, 'state': 'running', 'text': 'Reading app/page.tsx'},
  {..._task2, 'state': 'running', 'text': 'Reading app/cart/page.tsx'},
  {..._task1, 'state': 'done', 'text': 'Wrote 3 files.', 'ms': 42000},
  {'type': 'state', 'state': {'autoRounds': 1}},
  {'type': 'done', 'status': 'paused', 'reason': 'steps', 'auto': true},
];
const _round2 = <Map<String, dynamic>>[
  {..._task2, 'state': 'done', 'text': 'Wrote 2 files.', 'ms': 61000},
  {'type': 'status', 'text': 'Writing lib/main.dart'},
  {'type': 'hold'},
  {'type': 'text', 'text': 'The app is written.'},
  {'type': 'state', 'state': {'autoRounds': 0}},
  {'type': 'done', 'status': 'completed'},
];

AgentTimelineItem _tool(String name, String input, {bool ok = true}) => AgentTimelineItem(kind: 'tool', text: input, detail: name, ok: ok, at: DateTime(2027));

void main() {
  testWidgets('the next round starts by itself with the saved state, and each task keeps one row', (t) async {
    final gate = Completer<void>();
    final agent = _Agent(const [_round1, _round2], gate);
    await _open(t, agent);
    expect(agent.calls.length, 2);
    expect(agent.calls[1].continueRun, isTrue);
    expect(agent.calls[1].message, isNull);
    expect(agent.calls[1].state, {'autoRounds': 1});
    expect(find.byType(ParallelTaskRow), findsNWidgets(2));
    expect(find.text('Cart and checkout screens'), findsOneWidget);
    expect(find.textContaining('Read 2 files'), findsOneWidget);
    expect(find.byType(LiveWorkLine), findsOneWidget);
    expect(find.textContaining('Writing lib/main.dart', findRichText: true), findsOneWidget);
    gate.complete();
    for (var i = 0; i < 12; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    expect(agent.calls.length, 2, reason: 'a finished job does not go on');
    expect(find.byType(LiveWorkLine), findsNothing);
    expect(t.takeException(), isNull);
  });

  testWidgets('without `auto` the round ends and waits for the user', (t) async {
    final agent = _Agent([
      [..._round1.take(_round1.length - 1), {'type': 'done', 'status': 'paused', 'reason': 'loop', 'auto': false}],
    ], Completer<void>());
    await _open(t, agent);
    expect(agent.calls.length, 1);
    expect(find.byType(LiveWorkLine), findsNothing);
  });

  testWidgets('Stop during a round keeps the next one from starting', (t) async {
    final gate = Completer<void>();
    final agent = _Agent([
      [..._round1.take(8), {'type': 'hold'}, ..._round1.skip(8)],
      _round2,
    ], gate);
    await _open(t, agent);
    await t.tap(find.byTooltip('Stop'));
    gate.complete();
    for (var i = 0; i < 12; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    expect(agent.calls.length, 1);
  });

  test('a group of steps in words', () {
    expect(stepsSummary([_tool('read_file', 'a.dart'), _tool('read_file', 'a.dart:1-40'), _tool('read_file', 'b.dart'), _tool('edit_file', 'a.dart'), _tool('run_in_sandbox', 'ls')]),
        'Read 2 files, edited 1 file, ran 1 command');
    expect(stepsSummary([_tool('grep', 'x'), _tool('commit_and_push', 'Add x')]), 'Searched the code, committed');
    expect(stepsSummary([_tool('commit_and_push', 'Add x', ok: false), _tool('read_file', 'a')]), 'Read 1 file');
  });

  test('a long thought says so, and time reads short', () {
    expect(liveText('Thinking…', const Duration(seconds: 3)), 'Thinking…');
    expect(liveText('Thinking about the next step: the cart', const Duration(seconds: 20)), 'Still thinking: the cart');
    expect(liveText('Thinking…', const Duration(seconds: 60)), 'This one needs a longer thought…');
    expect(liveText('Reading a.dart', const Duration(seconds: 60)), 'Reading a.dart');
    expect(workedTime(const Duration(seconds: 200)), '3m 20s');
  });
}
