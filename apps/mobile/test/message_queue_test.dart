import 'dart:convert';
// Messages sent while ARO works wait in a numbered list and go one by one when it finishes (docs/MESSAGE_QUEUE.md),
// and the chat shows a button to the right Studio (docs/STUDIO_HINTS.md).
import 'dart:async';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/error/failures.dart';
import 'package:corebridge_mobile/core/network/agent_client.dart';
import 'package:corebridge_mobile/core/network/api_client.dart';
import 'package:corebridge_mobile/core/network/connect_client.dart';
import 'package:corebridge_mobile/core/network/studio_client.dart';
import 'package:corebridge_mobile/core/network/tool_servers_client.dart';
import 'package:corebridge_mobile/core/providers/conversation_provider.dart';
import 'package:corebridge_mobile/core/providers/selected_model_provider.dart';
import 'package:corebridge_mobile/core/providers/studio_prefill_provider.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/theme_controller.dart';
import 'package:corebridge_mobile/core/utils/cancel_token.dart';
import 'package:corebridge_mobile/data/remote/firebase/firebase_service.dart';
import 'package:corebridge_mobile/data/remote/github/github_api.dart';
import 'package:corebridge_mobile/data/repositories_impl/mcp_servers_repository.dart';
import 'package:corebridge_mobile/data/repositories_impl/workspace_session_repository.dart';
import 'package:corebridge_mobile/domain/entities/agent_session.dart';
import 'package:corebridge_mobile/domain/entities/ai_stream_event.dart';
import 'package:corebridge_mobile/domain/entities/aro_connection.dart';
import 'package:corebridge_mobile/domain/entities/chat_attachment.dart';
import 'package:corebridge_mobile/domain/entities/conversation_entity.dart';
import 'package:corebridge_mobile/domain/entities/github_repo.dart';
import 'package:corebridge_mobile/domain/entities/mcp_server.dart';
import 'package:corebridge_mobile/domain/entities/message_entity.dart';
import 'package:corebridge_mobile/domain/entities/user_api_keys.dart';
import 'package:corebridge_mobile/domain/entities/work_step.dart';
import 'package:corebridge_mobile/domain/entities/workspace_session.dart';
import 'package:corebridge_mobile/domain/repositories/agent_session_repository.dart';
import 'package:corebridge_mobile/domain/repositories/conversation_repository.dart';
import 'package:corebridge_mobile/domain/repositories/user_settings_repository.dart';
import 'package:corebridge_mobile/presentation/screens/ask_aro_screen.dart';
import 'package:corebridge_mobile/presentation/screens/chat_screen.dart';
import 'package:corebridge_mobile/presentation/widgets/handover_card.dart';
import 'package:corebridge_mobile/presentation/screens/repo_agent_screen.dart';
import 'package:corebridge_mobile/presentation/screens/workspace_screen.dart';
import 'package:corebridge_mobile/presentation/widgets/studio_card.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:corebridge_mobile/core/network/assets_client.dart';
import 'package:corebridge_mobile/core/network/voice_client.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
// ignore: depend_on_referenced_packages
import 'package:image_picker_platform_interface/image_picker_platform_interface.dart';

mixin _Offline {
  @override
  dynamic noSuchMethod(Invocation i) {
    final name = i.memberName.toString().replaceAll(RegExp(r'^Symbol\("|"\)$'), '');
    if (name.startsWith('watch')) return Stream.value(<Never>[]);
    if (i.isGetter) return null;
    return Completer<Never>().future;
  }
}

class _Auth with _Offline implements FirebaseAuth {}

class _Assets with _Offline implements AssetsClient {}

class _Voice with _Offline implements VoiceClient {}

class _Firebase with _Offline implements FirebaseService {
  @override
  String? get currentUserId => 'u1';
  @override
  FirebaseAuth get auth => _Auth();
}

class _Settings with _Offline implements UserSettingsRepository {
  @override
  Future<UserApiKeys> getApiKeys(String uid) async => const UserApiKeys();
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

class _Sessions with _Offline implements AgentSessionRepository {
  @override
  Future<AgentSession> save(AgentSession session) async => session.copyWith(id: 's1');
}

class _Workspaces with _Offline implements WorkspaceSessionRepository {
  @override
  Future<WorkspaceSession> save(WorkspaceSession s) async => s.copyWith(id: 'w1');
}

class _Router with _Offline implements AiRouterClient {
  @override
  Future<void> warm() async {}
}

/// What each call was sent, and a gate per call: the run ends when the test opens it.
class _Script {
  final List<List<Map<String, dynamic>>> rounds;
  final calls = <String?>[];
  final gates = <Completer<void>>[];
  _Script(this.rounds);

  Stream<AgentEvent> play(String? message) async* {
    final events = rounds[calls.length];
    calls.add(message);
    final gate = Completer<void>();
    gates.add(gate);
    yield const AgentEvent('status', {'type': 'status', 'text': 'Writing lib/cart.dart'});
    await gate.future;
    for (final e in events) {
      yield AgentEvent(e['type'] as String, e);
    }
  }
}

class _Agent extends AgentClient {
  final _Script s;
  _Agent(this.s) : super('x');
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
  }) =>
      s.play(message);
}

class _Studio extends StudioClient {
  final _Script s;
  final pictures = <int>[];
  _Studio(this.s) : super('x');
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
  }) {
    pictures.add(images.length);
    return s.play(message);
  }
}

class _Conversations with _Offline implements ConversationRepository {
  final Map<String, dynamic>? studio;
  final asked = <String>[];
  final places = <String?>[];
  final gates = <Completer<void>>[];
  var _n = 0;
  _Conversations({this.studio});
  @override
  Future<Result<ConversationEntity>> createConversation({required String ownerId, String? projectId, required String title}) async =>
      Result.success(ConversationEntity(id: 'c1', ownerId: ownerId, title: title, createdAt: DateTime(2027), updatedAt: DateTime(2027)));
  @override
  Future<Result<MessageEntity>> appendMessage({
    required String conversationId,
    required MessageRole role,
    required String content,
    String? thinking,
    String? provider,
    String? model,
    String? servedBy,
    List<WorkStep> steps = const [],
  }) async =>
      Result.success(MessageEntity(id: 'm${_n++}', conversationId: conversationId, role: role, content: content, createdAt: DateTime(2027)));
  @override
  Stream<AiStreamEvent> streamAssistantReply({
    required String conversationId,
    required String provider,
    required String model,
    required List<Map<String, dynamic>> history,
    required String userMessage,
    required List<ChatAttachment> attachments,
    required String apiKey,
    bool thinkingEnabled = false,
    bool webSearch = false,
    String? mode,
    bool knowledgeOnly = false,
    bool verify = false,
    bool orchestrate = true,
    Map<String, dynamic>? discussion,
    String? place,
    CancelToken? cancelToken,
  }) async* {
    asked.add(userMessage);
    places.add(place);
    final gate = Completer<void>();
    gates.add(gate);
    yield AiStreamEvent(type: AiStreamEventType.meta, servedBy: 'aro', model: 'auto', studio: studio);
    yield AiStreamEvent(type: AiStreamEventType.content, text: 'Answer ${asked.length}.');
    await gate.future;
  }
}

/// The phone's photo library: one small picture.
class _Photos extends ImagePickerPlatform {
  static final _png = base64Decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==');
  @override
  Future<XFile?> getImageFromSource({required ImageSource source, ImagePickerOptions options = const ImagePickerOptions()}) async =>
      XFile.fromData(_png, mimeType: 'image/png', name: 'chair.png');
}

const _repo = GitHubRepo(provider: 'github', host: 'github.com', owner: 'acme', name: 'app', defaultBranch: 'main', isPrivate: true, canPush: true);
final _shots = Platform.environment['ARO_SHOTS'];
final _shotKey = GlobalKey();

Future<ProviderContainer> _open(WidgetTester t, Widget screen, List<Override> overrides) async {
  t.view.devicePixelRatio = 2;
  t.view.physicalSize = const Size(780, 1688);
  addTearDown(t.view.reset);
  final router = GoRouter(initialLocation: '/', routes: [
    GoRoute(path: '/', builder: (_, __) => screen),
    GoRoute(path: '/music-studio', builder: (_, __) => const Scaffold(body: Text('music studio'))),
    GoRoute(path: '/chat', builder: (_, __) => const Scaffold(body: Text('the chat'))),
    GoRoute(path: '/ask', builder: (_, s) => AskAroScreen(place: s.uri.queryParameters['from']!)),
  ]);
  final container = ProviderContainer(overrides: [
    firebaseServiceProvider.overrideWithValue(_Firebase()),
    userSettingsRepositoryProvider.overrideWithValue(_Settings()),
    connectClientProvider.overrideWithValue(_Connect()),
    gitHubApiProvider.overrideWithValue(_GitHub()),
    mcpServersRepositoryProvider.overrideWithValue(_Mcp()),
    toolServersClientProvider.overrideWithValue(ToolServersClient(ConnectClient(''))),
    agentSessionRepositoryProvider.overrideWithValue(_Sessions()),
    workspaceSessionRepositoryProvider.overrideWithValue(_Workspaces()),
    aiRouterClientProvider.overrideWithValue(_Router()),
    assetsClientProvider.overrideWithValue(_Assets()),
    voiceClientProvider.overrideWithValue(_Voice()),
    voiceEnabledProvider.overrideWith((ref) async => false),
    ...overrides,
  ]);
  addTearDown(container.dispose);
  await t.pumpWidget(UncontrolledProviderScope(
    container: container,
    child: RepaintBoundary(
      key: _shotKey,
      child: MaterialApp.router(
          debugShowCheckedModeBanner: false, theme: AppTheme.light(), builder: (c, child) => AroThemeScope(child: child!), routerConfig: router),
    ),
  ));
  await _settle(t);
  return container;
}

Future<void> _settle(WidgetTester t) async {
  for (var i = 0; i < 12; i++) {
    await t.pump(const Duration(milliseconds: 100));
  }
}

Future<void> _type(WidgetTester t, String text) async {
  await t.enterText(find.byType(TextField).last, text);
  await t.pump();
  final busy = find.byTooltip('Send when ARO finishes');
  await t.tap(busy.evaluate().isNotEmpty ? busy : find.byTooltip('Send'));
  await _settle(t);
}

Future<void> _shot(WidgetTester t, String name) async {
  if (_shots == null) return;
  await t.runAsync(() async {
    final image = await (_shotKey.currentContext!.findRenderObject()! as RenderRepaintBoundary).toImage(pixelRatio: 2);
    final bytes = await image.toByteData(format: ui.ImageByteFormat.png);
    File('$_shots/$name.png').writeAsBytesSync(bytes!.buffer.asUint8List());
  });
}

const _finished = <Map<String, dynamic>>[
  {'type': 'text', 'text': 'Done.'},
  {'type': 'state', 'state': {'x': 1}},
  {'type': 'done', 'status': 'completed'},
];

void main() {
  setUpAll(() async {
    if (_shots == null) return;
    var d = File(Platform.resolvedExecutable).parent;
    while (!File('${d.path}/bin/cache/artifacts/material_fonts/Roboto-Regular.ttf').existsSync() && d.parent.path != d.path) {
      d = d.parent;
    }
    Future<void> font(String family, List<String> files) async {
      final loader = FontLoader(family);
      for (final f in files) {
        loader.addFont(Future.value(ByteData.view(File('${d.path}/bin/cache/artifacts/material_fonts/$f').readAsBytesSync().buffer)));
      }
      await loader.load();
    }

    const roboto = ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf'];
    await font('Roboto', roboto);
    await font('Inter', roboto);
    await font('MaterialIcons', ['MaterialIcons-Regular.otf']);
  });

  testWidgets('ARO Code: messages wait in order and go one by one when the work is finished', (t) async {
    final s = _Script([_finished, _finished, _finished, _finished]);
    await _open(t, const RepoAgentScreen(repo: _repo), [agentClientProvider.overrideWithValue(_Agent(s))]);
    await _type(t, 'Build the cart');
    await _type(t, 'Also check the login screen and fix it');
    await _type(t, 'Then change the colour of the button');
    await _type(t, 'And write the README');
    expect(s.calls, ['Build the cart'], reason: 'nothing interrupts the work');
    expect(find.text('Waiting · 3'), findsOneWidget);
    for (final n in ['1', '2', '3']) {
      expect(find.descendant(of: find.byKey(const ValueKey('message-queue')), matching: find.text(n)), findsOneWidget);
    }
    await _shot(t, 'queue_code');
    await t.tap(find.byTooltip('Remove message 2'));
    await _settle(t);
    expect(find.text('Waiting · 2'), findsOneWidget);
    s.gates[0].complete();
    await _settle(t);
    expect(s.calls.last, 'Also check the login screen and fix it');
    expect(find.text('Waiting · 1'), findsOneWidget);
    s.gates[1].complete();
    await _settle(t);
    expect(s.calls, ['Build the cart', 'Also check the login screen and fix it', 'And write the README']);
    expect(find.byKey(const ValueKey('message-queue')), findsNothing);
    s.gates[2].complete();
    await _settle(t);
    expect(s.calls.length, 3);
    expect(t.takeException(), isNull);
  });

  testWidgets('ARO Code: a long job finishes all its rounds before the next message', (t) async {
    final s = _Script([
      const [
        {'type': 'state', 'state': {'x': 1}},
        {'type': 'done', 'status': 'paused', 'auto': true},
      ],
      _finished,
      _finished,
    ]);
    await _open(t, const RepoAgentScreen(repo: _repo), [agentClientProvider.overrideWithValue(_Agent(s))]);
    await _type(t, 'Build the whole app');
    await _type(t, 'Then add tests');
    s.gates[0].complete();
    await _settle(t);
    expect(s.calls, ['Build the whole app', null]);
    s.gates[1].complete();
    await _settle(t);
    expect(s.calls, ['Build the whole app', null, 'Then add tests']);
    s.gates[2].complete();
    await _settle(t);
  });

  testWidgets('ARO Code: a waiting message never cancels an approval', (t) async {
    final s = _Script([
      const [
        {'type': 'confirm', 'id': 'k', 'summary': 'Push to main', 'details': <String>[]},
        {'type': 'state', 'state': {'x': 1}},
        {'type': 'done', 'status': 'awaiting_confirmation'},
      ],
      _finished,
    ]);
    await _open(t, const RepoAgentScreen(repo: _repo), [agentClientProvider.overrideWithValue(_Agent(s))]);
    await _type(t, 'Push it');
    await _type(t, 'Then tell me what changed');
    s.gates[0].complete();
    await _settle(t);
    expect(s.calls, ['Push it']);
    expect(find.text('Waiting · 1'), findsOneWidget);
    await t.tap(find.byKey(const ValueKey('queue-send-next')));
    await _settle(t);
    expect(s.calls.last, 'Then tell me what changed');
    s.gates[1].complete();
    await _settle(t);
  });

  testWidgets('ARO Code: after Stop the messages keep waiting', (t) async {
    final s = _Script([_finished, _finished]);
    await _open(t, const RepoAgentScreen(repo: _repo), [agentClientProvider.overrideWithValue(_Agent(s))]);
    await _type(t, 'Build the cart');
    await _type(t, 'Then the login');
    await t.tap(find.byTooltip('Stop'));
    s.gates[0].complete();
    await _settle(t);
    expect(s.calls.length, 1);
    expect(find.byKey(const ValueKey('queue-send-next')), findsOneWidget);
  });

  testWidgets('Workspace: a picture goes with its message, also after waiting', (t) async {
    ImagePickerPlatform.instance = _Photos();
    final studio = _Studio(_Script([_finished, _finished, _finished]));
    await _open(t, const WorkspaceScreen(), [studioClientProvider.overrideWithValue(studio)]);
    Future<void> attach() async {
      await t.tap(find.byKey(const ValueKey('workspace-attach')));
      await _settle(t);
      await t.tap(find.text('Photo Library'));
      await t.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 100)));
      await _settle(t);
      expect(find.byTooltip('Remove picture'), findsOneWidget);
    }

    await attach();
    await _type(t, 'Build this chair');
    expect(find.text('1 picture'), findsOneWidget);
    expect(find.byTooltip('Remove picture'), findsNothing, reason: 'the box is empty again');
    await attach();
    await _shot(t, 'workspace_picture');
    await _type(t, 'And this table');
    await _type(t, 'Then a lamp');
    studio.s.gates[0].complete();
    await _settle(t);
    studio.s.gates[1].complete();
    await _settle(t);
    expect(studio.s.calls, ['Build this chair', 'And this table', 'Then a lamp']);
    expect(studio.pictures, [1, 1, 0]);
  });

  testWidgets('Workspace: messages wait, also while an approval is open', (t) async {
    final s = _Script([
      const [
        {'type': 'state', 'state': {'x': 1}},
        {'type': 'confirm', 'id': 'k', 'server': 'Blender', 'tool': 'render', 'details': <String>[]},
        {'type': 'done', 'status': 'awaiting_confirmation'},
      ],
      _finished,
      _finished,
      _finished,
    ]);
    await _open(t, const WorkspaceScreen(), [studioClientProvider.overrideWithValue(_Studio(s))]);
    await _type(t, 'Render the chair');
    await _type(t, 'Then a table');
    s.gates[0].complete();
    await _settle(t);
    await _type(t, 'And a lamp');
    expect(s.calls, ['Render the chair']);
    expect(find.text('Waiting · 2'), findsOneWidget);
    await t.tap(find.byKey(const ValueKey('confirm-once')));
    await _settle(t);
    s.gates[1].complete();
    await _settle(t);
    expect(s.calls, ['Render the chair', null, 'Then a table']);
    // What the user is typing now stays in the box when a waiting message goes.
    await t.enterText(find.byType(TextField).last, 'half a sentence');
    s.gates[2].complete();
    await _settle(t);
    expect(s.calls.last, 'And a lamp');
    expect(find.text('half a sentence'), findsOneWidget);
    s.gates[3].complete();
    await _settle(t);
    expect(t.takeException(), isNull);
  });

  testWidgets('Chat: messages wait while ARO answers', (t) async {
    final c = _Conversations();
    await _open(t, const ChatScreen(), [conversationRepositoryProvider.overrideWithValue(c)]);
    await _type(t, 'First');
    await _type(t, 'Second');
    await _type(t, 'Third');
    expect(c.asked, ['First']);
    expect(find.text('Waiting · 2'), findsOneWidget);
    await _shot(t, 'queue_chat');
    c.gates[0].complete();
    await _settle(t);
    expect(c.asked, ['First', 'Second']);
    c.gates[1].complete();
    await _settle(t);
    expect(c.asked, ['First', 'Second', 'Third']);
    c.gates[2].complete();
    await _settle(t);
    expect(find.byKey(const ValueKey('message-queue')), findsNothing);
    expect(t.takeException(), isNull);
  });

  testWidgets('Chat: the button to the right Studio carries the request, and stays away once closed', (t) async {
    final c = _Conversations(studio: {'studio': 'music', 'label': 'Write it in Music Studio', 'want': 'make', 'task': 'Write a song about rain'});
    final container = await _open(t, const ChatScreen(), [conversationRepositoryProvider.overrideWithValue(c)]);
    await _type(t, 'Write a song about rain');
    expect(find.byKey(const ValueKey('studio-card')), findsNothing, reason: 'only under a finished answer');
    c.gates[0].complete();
    await _settle(t);
    expect(find.text('Write it in Music Studio'), findsOneWidget);
    await t.tap(find.byKey(const ValueKey('studio-open')));
    await _settle(t);
    expect(find.text('music studio'), findsOneWidget);
    expect(container.read(studioPrefillProvider), 'Write a song about rain');
    t.state<NavigatorState>(find.byType(Navigator).last).pop();
    await _settle(t);
    await t.tap(find.byKey(const ValueKey('studio-dismiss')));
    await _settle(t);
    await _type(t, 'Another verse');
    c.gates[1].complete();
    await _settle(t);
    expect(find.byKey(const ValueKey('studio-card')), findsNothing);
  });

  testWidgets('Chat: building an app offers ARO Code', (t) async {
    final c = _Conversations(studio: {'studio': 'code', 'label': 'Build it in ARO Code', 'want': 'make', 'task': 'I want to build a delivery app'});
    await _open(t, const ChatScreen(), [conversationRepositoryProvider.overrideWithValue(c)]);
    await _type(t, 'I want to build a delivery app for my town');
    c.gates[0].complete();
    await _settle(t);
    expect(find.text('Build it in ARO Code'), findsOneWidget);
    await _shot(t, 'studio_code');
  });

  testWidgets('Ask ARO: a new chat over the Studio that knows where it was opened, and the page and the old chat come back', (t) async {
    final c = _Conversations();
    final container = await _open(
        t,
        Scaffold(appBar: AppBar(actions: const [AskAroButton(place: 'electronics')]), body: const TextField(key: ValueKey('work'))),
        [conversationRepositoryProvider.overrideWithValue(c)]);
    container.read(activeConversationIdProvider.notifier).state = 'old-chat';
    await t.enterText(find.byKey(const ValueKey('work')), 'A 5 V supply');
    await t.tap(find.byKey(const ValueKey('ask-aro')));
    await _settle(t);
    expect(find.text('Ask anything'), findsOneWidget);
    await _shot(t, 'ask_aro');
    await _type(t, 'What can I cook with yam and eggs?');
    expect(c.places, ['electronics']);
    c.gates[0].complete();
    await _settle(t);
    t.state<NavigatorState>(find.byType(Navigator).last).pop();
    await _settle(t);
    expect(find.text('A 5 V supply'), findsOneWidget);
    expect(container.read(activeConversationIdProvider), 'old-chat');
    expect(t.takeException(), isNull);
  });

  testWidgets('A hand-over shows the whole request, starts nothing, and one tap takes it there', (t) async {
    final at = DateTime(2026, 12, 28);
    expect(handoverItem({'studio': 'bank', 'label': 'x', 'task': 'y'}, at), isNull);
    expect(handoverItem({'studio': 'chat', 'label': 'x', 'task': ' '}, at), isNull);
    final container = await _open(
        t,
        Scaffold(
            body: Column(children: [
          HandoverCard(item: handoverItem({'studio': 'chat', 'label': 'Make it in the chat', 'task': 'Make a 20 second video for Zuma Eats'}, at)!),
          HandoverCard(item: handoverItem({'studio': 'music', 'label': 'Open Music Studio', 'task': 'Write a jingle for Zuma Eats'}, at)!),
        ])),
        const []);
    expect(find.text('Make a 20 second video for Zuma Eats'), findsOneWidget);
    expect(container.read(draftMessageProvider), '');
    await _shot(t, 'handover');
    await t.tap(find.text('Open Music Studio'));
    await _settle(t);
    expect(find.text('music studio'), findsOneWidget);
    expect(container.read(studioPrefillProvider), 'Write a jingle for Zuma Eats');
    t.state<NavigatorState>(find.byType(Navigator).last).pop();
    await _settle(t);
    await t.tap(find.text('Make it in the chat'));
    await _settle(t);
    expect(find.text('the chat'), findsOneWidget);
    expect(container.read(draftMessageProvider), 'Make a 20 second video for Zuma Eats');
  });

  test('a Studio this app does not know shows no button', () {
    expect(StudioHint.fromMap({'studio': 'cooking', 'label': 'x'}), isNull);
    expect(StudioHint.fromMap({'studio': 'voice', 'label': 'x'}), isNull, reason: 'not built yet');
    expect(StudioHint.fromMap(null), isNull);
    expect(StudioHint.fromMap({'studio': 'code', 'label': 'Open ARO Code'})!.task, '');
  });
}
