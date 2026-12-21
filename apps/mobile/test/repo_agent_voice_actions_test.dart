// Code Studio in the app: the mic in the input bar, the sent message on screen before the connection check returns,
// and copy / read aloud / 👍 / 👎 under ARO's answer (the rating is saved with the session). With ARO_SHOTS set, it also
// saves screenshots in the dark and light themes (real Roboto and Material icons from the Flutter SDK).
import 'dart:async';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/agent_client.dart';
import 'package:corebridge_mobile/core/network/api_client.dart';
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
import 'package:corebridge_mobile/presentation/widgets/voice_input_button.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

final _shots = Platform.environment['ARO_SHOTS'];

Future<void> _font(String family, List<String> files) async {
  var d = File(Platform.resolvedExecutable).parent;
  while (!File('${d.path}/bin/cache/artifacts/material_fonts/Roboto-Regular.ttf').existsSync() && d.parent.path != d.path) {
    d = d.parent;
  }
  final loader = FontLoader(family);
  for (final f in files) {
    final bytes = File(f.startsWith('/') ? f : '${d.path}/bin/cache/artifacts/material_fonts/$f').readAsBytesSync();
    loader.addFont(Future.value(ByteData.view(bytes.buffer)));
  }
  await loader.load();
}

class _Router extends AiRouterClient {
  int warms = 0;
  _Router() : super('');
  @override
  void warm() => warms++;
}

const _events = <Map<String, dynamic>>[
  {'type': 'tool', 'id': 'c1', 'name': 'grep', 'input': 'login', 'detail': 'login'},
  {'type': 'tool_result', 'id': 'c1', 'name': 'grep', 'ok': true, 'output': 'lib/auth/login.dart:42'},
  {'type': 'text', 'text': 'I took "report" to mean the **repo**. The login crash comes from `lib/auth/login.dart:42`: the token is read before sign-in finishes. I fixed it and pushed to `aro/fix-login`.'},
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

/// The connection check waits for [slow], so the test can see the message on screen before it finishes.
class _Connect extends ConnectClient {
  final Completer<void> slow;
  _Connect(this.slow) : super('');
  @override
  Future<AroConnection?> forRepo(String uid, UserSettingsRepository settings, GitHubRepo repo) async {
    await slow.future;
    return _conn;
  }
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
  final saved = <AgentSession>[];
  @override
  Future<AgentSession> save(AgentSession session) async {
    final s = session.copyWith(id: 's1');
    saved.add(s);
    return s;
  }
  @override
  dynamic noSuchMethod(Invocation i) => throw UnimplementedError('${i.memberName}');
}

/// Plays back aro-agent events.
class _Agent extends AgentClient {
  final List<Map<String, dynamic>> events;
  _Agent(this.events) : super('x');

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
      await Future<void>.delayed(const Duration(milliseconds: 50));
    }
  }
}

void main() {
  const repo = GitHubRepo(provider: 'github', host: 'github.com', owner: 'acme', name: 'app', defaultBranch: 'main', isPrivate: true, canPush: true);

  setUpAll(() async {
    if (_shots == null) return;
    const roboto = ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf'];
    await _font('Inter', roboto);
    await _font('Roboto', roboto);
    await _font('FlutterTest', roboto);
    await _font('MaterialIcons', ['MaterialIcons-Regular.otf']);
    const mono = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf'; // code text, where the machine has it
    if (File(mono).existsSync()) await _font('monospace', [mono]);
    Directory(_shots!).createSync(recursive: true);
  });

  for (final mode in [ThemeMode.dark, ThemeMode.light]) {
    testWidgets('Code Studio: mic, message shown at once, copy and like on the answer (${mode.name})', (t) async {
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = const Size(390, 844);
      addTearDown(t.view.reset);
      addTearDown(() => AppColors.use(AroPalette.dark));
      final slow = Completer<void>();
      final sessions = _Sessions();
      final router = _Router();
      final key = GlobalKey();
      await t.pumpWidget(ProviderScope(
        overrides: [
          firebaseServiceProvider.overrideWithValue(_Firebase()),
          userSettingsRepositoryProvider.overrideWithValue(_Settings()),
          connectClientProvider.overrideWithValue(_Connect(slow)),
          gitHubApiProvider.overrideWithValue(_GitHub()),
          mcpServersRepositoryProvider.overrideWithValue(_Mcp()),
          agentSessionRepositoryProvider.overrideWithValue(sessions),
          agentClientProvider.overrideWithValue(_Agent(_events)),
          aiRouterClientProvider.overrideWithValue(router),
          voiceEnabledProvider.overrideWith((ref) async => true),
        ],
        child: RepaintBoundary(
          key: key,
          child: MaterialApp(
            debugShowCheckedModeBanner: false,
            theme: AppTheme.light(),
            darkTheme: AppTheme.dark(),
            themeMode: mode,
            builder: (context, child) => AroThemeScope(child: child!),
            home: const RepoAgentScreen(repo: repo),
          ),
        ),
      ));
      await t.pump(const Duration(milliseconds: 300));

      Future<void> shot(String name) async {
        if (_shots == null) return;
        await t.runAsync(() async {
          final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
          final image = await boundary.toImage(pixelRatio: 2);
          final png = await image.toByteData(format: ui.ImageByteFormat.png);
          File('$_shots/code-studio-$name-${mode.name}.png').writeAsBytesSync(png!.buffer.asUint8List());
        });
      }

      // Opening Code Studio wakes ARO's model; the mic sits in the input bar.
      expect(router.warms, 1);
      expect(find.byType(VoiceInputButton), findsOneWidget);
      expect(find.byTooltip('Speak your message'), findsOneWidget);

      const typed = 'fix the login crash in the report';
      await t.enterText(find.byType(TextField).first, typed);
      await t.pump();
      expect(router.warms, 2, reason: 'typing the first letter wakes the model again (the client throttles repeats)');
      await shot('1-typing');

      await t.tap(find.byTooltip('Send'));
      await t.pump(const Duration(milliseconds: 50));
      // The connection check has not answered yet, and the message is already on screen.
      expect(slow.isCompleted, isFalse);
      expect(find.text(typed), findsOneWidget);
      expect(find.textContaining('Starting…', findRichText: true), findsOneWidget);
      await shot('2-sent');

      slow.complete();
      for (var i = 0; i < 20; i++) {
        await t.pump(const Duration(milliseconds: 100));
      }
      expect(find.textContaining('The login crash comes from', findRichText: true), findsOneWidget);
      expect(find.byTooltip('Copy'), findsOneWidget);
      expect(find.byTooltip('Good answer'), findsOneWidget);
      expect(find.byTooltip('Bad answer'), findsOneWidget);

      await t.tap(find.byTooltip('Good answer'));
      for (var i = 0; i < 5; i++) {
        await t.pump(const Duration(milliseconds: 100));
      }
      expect(find.byIcon(Icons.thumb_up_alt_rounded), findsOneWidget);
      final rated = sessions.saved.last.timeline.where((i) => i.kind == 'text').single;
      expect(rated.rating, 1);
      await shot('3-answer-liked');

      // Tapping it again clears the rating.
      await t.pump(const Duration(seconds: 2));
      await t.tap(find.byTooltip('Good answer'));
      await t.pump(const Duration(milliseconds: 100));
      expect(sessions.saved.last.timeline.where((i) => i.kind == 'text').single.rating, isNull);
      await t.pump(const Duration(seconds: 2));
    });
  }
}
