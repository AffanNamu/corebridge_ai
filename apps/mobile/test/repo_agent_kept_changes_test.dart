// The ARO Code screen during a run whose sandbox step keeps its file changes (P2): the events are what the aro-agent
// function sends (recorded from a run whose sandbox step was a live RunPod result, trimmed). Checks the steps, the
// staged-change report, the diff and the finished plan render, with no framework errors (the Plan card once asserted).
import 'dart:async';

import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/agent_client.dart';
import 'package:corebridge_mobile/core/network/connect_client.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/theme_controller.dart';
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

const _plan = {
  'goal': 'Format src/shop/cart.py with black',
  'steps': [
    {'title': 'Run black on cart.py in the sandbox and keep its edit', 'status': 'in_progress'},
    {'title': 'Check the diff', 'status': 'pending'},
  ],
};
const _done = {
  'goal': 'Format src/shop/cart.py with black',
  'steps': [
    {'title': 'Run black on cart.py in the sandbox and keep its edit', 'status': 'done'},
    {'title': 'Check the diff', 'status': 'done'},
  ],
};
const _sandboxOut = 'The command finished with exit code 0 in 1.4s (success).\n--- output ---\nreformatted src/shop/cart.py\n'
    '1 file reformatted.\n\nStaged 1 file(s) changed by the command (+3 −3 lines):\n  src/shop/cart.py (modified, +3 −3)\n'
    '1 other changed file(s) were not named in keep_paths, so they were left out: notes.txt\n'
    'Check them with show_changes before commit_and_push.';
const _diff = '1 staged file(s), +3 −3 lines:\n  src/shop/cart.py (modified, +3 −3, 1 hunk)\n\n'
    '+def total(items, discount=0):';
final _events = <Map<String, dynamic>>[
  {'type': 'experts', 'experts': [{'name': 'python', 'title': 'Python expert'}]},
  {'type': 'tool', 'id': 'c1', 'name': 'set_plan', 'input': 'Format src/shop/cart.py with black'},
  {'type': 'plan', 'plan': _plan},
  {'type': 'tool_result', 'id': 'c1', 'name': 'set_plan', 'ok': true, 'output': 'Plan saved (0/2 steps done).'},
  {'type': 'tool', 'id': 'c2', 'name': 'run_in_sandbox', 'input': 'black src/shop/cart.py (keeping its file changes)', 'detail': 'black src/shop/cart.py'},
  {'type': 'tool_result', 'id': 'c2', 'name': 'run_in_sandbox', 'ok': true, 'summary': 'exit code 0', 'output': _sandboxOut},
  {'type': 'tool', 'id': 'c3', 'name': 'show_changes', 'input': 'all files', 'detail': '{}'},
  {'type': 'tool_result', 'id': 'c3', 'name': 'show_changes', 'ok': true, 'output': _diff},
  {'type': 'tool', 'id': 'c4', 'name': 'set_plan', 'input': 'Format src/shop/cart.py with black'},
  {'type': 'plan', 'plan': _done},
  {'type': 'tool_result', 'id': 'c4', 'name': 'set_plan', 'ok': true, 'output': 'Plan saved (2/2 steps done).'},
  {'type': 'text', 'text': 'I ran black on cart.py in the sandbox and staged its edit.'},
  {'type': 'done', 'status': 'completed'},
];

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

/// Plays back the recorded aro-agent events; holds after the sandbox step starts until [gate] completes.
class _Agent extends AgentClient {
  final List<Map<String, dynamic>> events;
  final Completer<void> gate;
  _Agent(this.events, this.gate) : super('x');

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
    for (final e in events) {
      yield AgentEvent(e['type'] as String, e);
      if (e['type'] == 'tool' && e['name'] == 'run_in_sandbox') await gate.future;
    }
  }
}

void main() {
  const repo = GitHubRepo(provider: 'github', host: 'github.com', owner: 'acme', name: 'app', defaultBranch: 'main', isPrivate: true, canPush: true);

  for (final mode in [ThemeMode.dark, ThemeMode.light]) {
    testWidgets('sandbox changes kept by a run show as steps, output and diff (${mode.name})', (t) async {
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = const Size(390, 844);
      addTearDown(t.view.reset);
      addTearDown(() => AppColors.use(AroPalette.dark));
      final gate = Completer<void>();
      await t.pumpWidget(ProviderScope(
        overrides: [
          firebaseServiceProvider.overrideWithValue(_Firebase()),
          userSettingsRepositoryProvider.overrideWithValue(_Settings()),
          connectClientProvider.overrideWithValue(_Connect()),
          gitHubApiProvider.overrideWithValue(_GitHub()),
          mcpServersRepositoryProvider.overrideWithValue(_Mcp()),
          agentSessionRepositoryProvider.overrideWithValue(_Sessions()),
          agentClientProvider.overrideWithValue(_Agent(_events, gate)),
        ],
        child: MaterialApp(
          theme: AppTheme.light(),
          darkTheme: AppTheme.dark(),
          themeMode: mode,
          builder: (context, child) => AroThemeScope(child: child!),
          home: const RepoAgentScreen(repo: repo),
        ),
      ));
      await t.pump(const Duration(milliseconds: 300));

      await t.enterText(find.byType(TextField).first, 'Format src/shop/cart.py with black');
      await t.pump();
      await t.tap(find.byTooltip('Send'));
      for (var i = 0; i < 10; i++) {
        await t.pump(const Duration(milliseconds: 100));
      }
      // While the sandbox step runs: the plan card, the step in progress and the Stop button.
      expect(find.text('Plan · 0/2 done'), findsOneWidget);
      expect(find.textContaining('keeping its file changes', findRichText: true), findsWidgets);
      expect(find.byTooltip('Stop'), findsOneWidget);

      gate.complete();
      for (var i = 0; i < 20; i++) {
        await t.pump(const Duration(milliseconds: 100));
      }
      expect(find.text('Plan · 2/2 done'), findsOneWidget);
      expect(find.textContaining('Ran 1 command, updated the plan'), findsOneWidget);
      expect(find.byTooltip('Send'), findsOneWidget);

      // Open the steps, then the sandbox step: its output says what was staged and what was left out.
      await t.tap(find.textContaining('Ran 1 command, updated the plan'));
      await t.pump(const Duration(milliseconds: 400));
      await t.tap(find.textContaining('keeping its file changes', findRichText: true).last);
      await t.pumpAndSettle();
      expect(find.textContaining('Staged 1 file(s) changed by the command'), findsOneWidget);
      expect(find.textContaining('left out: notes.txt'), findsOneWidget);
      await t.tap(find.byIcon(Icons.close_rounded).last);
      await t.pumpAndSettle();

      await t.tap(find.textContaining('all files', findRichText: true).last);
      await t.pumpAndSettle();
      expect(find.textContaining('+def total(items, discount=0):'), findsOneWidget);
      await t.tap(find.byIcon(Icons.close_rounded).last);
      await t.pumpAndSettle();
    });
  }

  testWidgets('packages that cannot be installed are not shown as failed tests', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(390, 844);
    addTearDown(t.view.reset);
    addTearDown(() => AppColors.use(AroPalette.dark));
    const crash = 'Internal Error: ENOENT: no such file or directory';
    await t.pumpWidget(ProviderScope(
      overrides: [
        firebaseServiceProvider.overrideWithValue(_Firebase()),
        userSettingsRepositoryProvider.overrideWithValue(_Settings()),
        connectClientProvider.overrideWithValue(_Connect()),
        gitHubApiProvider.overrideWithValue(_GitHub()),
        mcpServersRepositoryProvider.overrideWithValue(_Mcp()),
        agentSessionRepositoryProvider.overrideWithValue(_Sessions()),
        agentClientProvider.overrideWithValue(_Agent(const [
          {'type': 'verify', 'ok': null, 'setup': true, 'label': 'pnpm test', 'summary': crash},
          {'type': 'verify', 'ok': false, 'setup': true, 'label': 'yarn test', 'summary': crash},
          {'type': 'verify', 'ok': false, 'label': 'npm test', 'summary': '1 failing'},
          {'type': 'done', 'status': 'completed'},
        ], Completer<void>()..complete())),
      ],
      child: MaterialApp(theme: AppTheme.light(), builder: (context, child) => AroThemeScope(child: child!), home: const RepoAgentScreen(repo: repo)),
    ));
    await t.pump(const Duration(milliseconds: 300));
    await t.enterText(find.byType(TextField).first, 'push it to github');
    await t.pump();
    await t.tap(find.byTooltip('Send'));
    for (var i = 0; i < 20; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    expect(find.text('Tests did not run (pnpm test): installing packages failed'), findsOneWidget);
    expect(find.text('Tests did not run (yarn test): installing packages failed — commit held back'), findsOneWidget);
    expect(find.text('Tests failed (npm test) — commit held back'), findsOneWidget);
  });
}
