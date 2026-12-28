// Opens every screen of the app on a phone (390×844) in light, in dark and in Nigerian Pidgin with offline fakes, and fails on any crash or
// overflow. With ARO_SHOTS set it also saves a screenshot of each screen and writes tour.txt with what each screen threw.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;

import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/l10n/speech_choice.dart';
import 'package:corebridge_mobile/core/l10n/ui.dart' as own show Text, tr;
import 'package:corebridge_mobile/core/network/account_client.dart';
import 'package:corebridge_mobile/core/network/admin_client.dart';
import 'package:corebridge_mobile/core/network/agent_client.dart';
import 'package:corebridge_mobile/core/network/api_client.dart';
import 'package:corebridge_mobile/core/network/aro_keys_client.dart';
import 'package:corebridge_mobile/core/network/assets_client.dart';
import 'package:corebridge_mobile/core/network/connect_client.dart';
import 'package:corebridge_mobile/core/network/jobs_client.dart';
import 'package:corebridge_mobile/core/network/knowledge_client.dart';
import 'package:corebridge_mobile/core/network/studio_client.dart';
import 'package:corebridge_mobile/core/network/tool_servers_client.dart';
import 'package:corebridge_mobile/core/network/practice_client.dart';
import 'package:corebridge_mobile/core/network/visual_client.dart';
import 'package:corebridge_mobile/core/network/voice_client.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/theme/theme_controller.dart';
import 'package:corebridge_mobile/data/remote/firebase/firebase_service.dart';
import 'package:corebridge_mobile/data/remote/github/github_api.dart';
import 'package:corebridge_mobile/data/repositories_impl/mcp_servers_repository.dart';
import 'package:corebridge_mobile/data/repositories_impl/workspace_session_repository.dart';
import 'package:corebridge_mobile/domain/entities/github_repo.dart';
import 'package:corebridge_mobile/domain/entities/user_api_keys.dart';
import 'package:corebridge_mobile/domain/repositories/agent_session_repository.dart';
import 'package:corebridge_mobile/domain/repositories/artifact_repository.dart';
import 'package:corebridge_mobile/domain/repositories/conversation_repository.dart';
import 'package:corebridge_mobile/domain/repositories/file_repository.dart';
import 'package:corebridge_mobile/domain/repositories/project_repository.dart';
import 'package:corebridge_mobile/domain/repositories/user_settings_repository.dart';
import 'package:corebridge_mobile/presentation/screens/admin_screen.dart';
import 'package:corebridge_mobile/presentation/screens/api_providers_screen.dart';
import 'package:corebridge_mobile/presentation/screens/aro_github_screen.dart';
import 'package:corebridge_mobile/presentation/screens/artifacts_screen.dart';
import 'package:corebridge_mobile/presentation/screens/auth_screen.dart';
import 'package:corebridge_mobile/presentation/screens/background_tasks_screen.dart';
import 'package:corebridge_mobile/presentation/screens/chat_screen.dart';
import 'package:corebridge_mobile/presentation/screens/code_screen.dart';
import 'package:corebridge_mobile/presentation/screens/connected_tools_screen.dart';
import 'package:corebridge_mobile/presentation/screens/files_screen.dart';
import 'package:corebridge_mobile/presentation/screens/history_screen.dart';
import 'package:corebridge_mobile/presentation/screens/image_studio_screen.dart';
import 'package:corebridge_mobile/presentation/screens/knowledge_base_screen.dart';
import 'package:corebridge_mobile/presentation/screens/library_screen.dart';
import 'package:corebridge_mobile/presentation/screens/live_screen.dart';
import 'package:corebridge_mobile/presentation/screens/memory_screen.dart';
import 'package:corebridge_mobile/presentation/screens/music_studio_screen.dart';
import 'package:corebridge_mobile/presentation/screens/onboarding_screen.dart';
import 'package:corebridge_mobile/presentation/screens/plan_screen.dart';
import 'package:corebridge_mobile/presentation/screens/projects_screen.dart';
import 'package:corebridge_mobile/presentation/screens/prompt_library_screen.dart';
import 'package:corebridge_mobile/presentation/screens/repo_agent_screen.dart';
import 'package:corebridge_mobile/presentation/screens/electronics_studio_screen.dart';
import 'package:corebridge_mobile/presentation/screens/research_studio_screen.dart';
import 'package:corebridge_mobile/presentation/screens/settings_screen.dart';
import 'package:corebridge_mobile/presentation/screens/shorts_screen.dart';
import 'package:corebridge_mobile/presentation/screens/studios_screen.dart';
import 'package:corebridge_mobile/presentation/screens/three_d_studio_screen.dart';
import 'package:corebridge_mobile/presentation/screens/usage_stats_screen.dart';
import 'package:corebridge_mobile/presentation/screens/video_studio_screen.dart';
import 'package:corebridge_mobile/presentation/screens/vision_screen.dart';
import 'package:corebridge_mobile/presentation/screens/practice_meeting_screen.dart';
import 'package:corebridge_mobile/presentation/screens/practice_screen.dart';
import 'package:corebridge_mobile/domain/entities/practice.dart';
import 'package:corebridge_mobile/presentation/screens/workspace_screen.dart';
import 'package:corebridge_mobile/presentation/shell/app_shell.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:supabase_flutter/supabase_flutter.dart' show SupabaseClient;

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

/// Answers any call offline: watch* streams give an empty list, list*/load*/get*s give an empty list, anything else
/// never finishes (the screen keeps its loading state, as on a slow network).
mixin _Offline {
  @override
  dynamic noSuchMethod(Invocation i) {
    final name = i.memberName.toString().replaceAll(RegExp(r'^Symbol\("|"\)$'), '');
    if (name.startsWith('watch')) return Stream.value(<Never>[]);
    if (name.startsWith('list') || name.startsWith('load') || (name.startsWith('get') && name.endsWith('s'))) return Future.value(<Never>[]);
    if (i.isGetter) return null;
    return Completer<Never>().future;
  }
}

class _Auth with _Offline implements FirebaseAuth {}

class _Firebase with _Offline implements FirebaseService {
  @override
  String? get currentUserId => 'u1';
  @override
  FirebaseAuth get auth => _Auth();
}

class _Fs with _Offline implements FirebaseFirestore {}
class _Supa with _Offline implements SupabaseClient {}
class _Router with _Offline implements AiRouterClient {}
class _Keys with _Offline implements AroKeysClient {}
class _Account with _Offline implements AccountClient {}
class _Studio with _Offline implements StudioClient {}
class _Jobs with _Offline implements JobsClient {}
class _Voice with _Offline implements VoiceClient {}
class _Assets with _Offline implements AssetsClient {}
class _Visual with _Offline implements VisualClient {}
class _Practice with _Offline implements PracticeClient {}
class _Connect with _Offline implements ConnectClient {}
class _Tools with _Offline implements ToolServersClient {}
class _GitHub with _Offline implements GitHubApi {}
class _Knowledge with _Offline implements KnowledgeClient {}
class _Agent with _Offline implements AgentClient {}
class _Admin with _Offline implements AdminClient {}
class _Workspaces with _Offline implements WorkspaceSessionRepository {}
class _Mcp with _Offline implements McpServersStore {}
class _Conversations with _Offline implements ConversationRepository {}
class _Artifacts with _Offline implements ArtifactRepository {}
class _Files with _Offline implements FileRepository {}
class _Projects with _Offline implements ProjectRepository {}
class _Sessions with _Offline implements AgentSessionRepository {}
class _Settings with _Offline implements UserSettingsRepository {
  @override
  Future<UserApiKeys> getApiKeys(String uid) => Completer<UserApiKeys>().future;
}

class _Speech extends StateNotifier<SpeechChoice> with _Offline implements SpeechChoiceController {
  _Speech(super.state);
}

final _overrides = [
  firebaseServiceProvider.overrideWithValue(_Firebase()),
  firestoreProvider.overrideWithValue(_Fs()),
  supabaseClientProvider.overrideWithValue(_Supa()),
  aiRouterClientProvider.overrideWithValue(_Router()),
  aroKeysClientProvider.overrideWithValue(_Keys()),
  accountClientProvider.overrideWithValue(_Account()),
  studioClientProvider.overrideWithValue(_Studio()),
  jobsClientProvider.overrideWithValue(_Jobs()),
  voiceClientProvider.overrideWithValue(_Voice()),
  voiceEnabledProvider.overrideWith((ref) async => false),
  assetsClientProvider.overrideWithValue(_Assets()),
  visualClientProvider.overrideWithValue(_Visual()),
  practiceClientProvider.overrideWithValue(_Practice()),
  connectClientProvider.overrideWithValue(_Connect()),
  toolServersClientProvider.overrideWithValue(_Tools()),
  gitHubApiProvider.overrideWithValue(_GitHub()),
  knowledgeClientProvider.overrideWithValue(_Knowledge()),
  agentClientProvider.overrideWithValue(_Agent()),
  adminClientProvider.overrideWithValue(_Admin()),
  workspaceSessionRepositoryProvider.overrideWithValue(_Workspaces()),
  mcpServersRepositoryProvider.overrideWithValue(_Mcp()),
  conversationRepositoryProvider.overrideWithValue(_Conversations()),
  artifactRepositoryProvider.overrideWithValue(_Artifacts()),
  fileRepositoryProvider.overrideWithValue(_Files()),
  projectRepositoryProvider.overrideWithValue(_Projects()),
  agentSessionRepositoryProvider.overrideWithValue(_Sessions()),
  userSettingsRepositoryProvider.overrideWithValue(_Settings()),
];

const _repo = GitHubRepo(owner: 'acme', name: 'shop-app', defaultBranch: 'main', isPrivate: false, canPush: true);

PracticeSession _practice(String name) => PracticeSession.fromMap(jsonDecode(File('test/fixtures/practice_$name.json').readAsStringSync()) as Map<String, dynamic>);

final _screens = <String, Widget Function()>{
  'welcome': () => const OnboardingScreen(),
  'auth': () => const AuthScreen(),
  'chat': () => const ChatScreen(),
  'code': () => const CodeScreen(),
  'code-connect': () => const GitHubConnectScreen(),
  'code-repo': () => const RepoAgentScreen(repo: _repo),
  'code-background': () => const BackgroundTasksScreen(repo: _repo),
  'code-workspace': () => const WorkspaceHomeScreen(),
  'code-workspace-session': () => const WorkspaceScreen(),
  'studios': () => const StudiosScreen(),
  'library': () => const LibraryScreen(),
  'video-studio': () => const VideoStudioScreen(),
  'shorts': () => const ShortsScreen(),
  'music-studio': () => const MusicStudioScreen(),
  'research-studio': () => const ResearchStudioScreen(),
  'electronics-studio': () => const ElectronicsStudioScreen(),
  '3d-studio': () => const ThreeDStudioScreen(),
  'image-studio': () => const ImageStudioScreen(),
  'vision': () => const VisionScreen(),
  'vision-new': () => const VisualWorkspaceScreen(),
  'live': () => const LiveScreen(),
  'practice': () => const PracticeScreen(),
  'practice-meeting': () => PracticeMeetingScreen(session: _practice('session')),
  'practice-feedback': () => PracticeSessionScreen(session: _practice('feedback')),
  'projects': () => const ProjectsScreen(),
  'artifacts': () => const ArtifactsScreen(),
  'files': () => const FilesScreen(),
  'knowledge-base': () => const KnowledgeBaseScreen(),
  'prompt-library': () => const PromptLibraryScreen(),
  'history': () => const HistoryScreen(),
  'settings': () => const SettingsScreen(),
  'aro-github': () => const AroGitHubScreen(),
  'connected-tools': () => const ConnectedToolsScreen(),
  'memory': () => const MemoryScreen(),
  'api-providers': () => const ApiProvidersScreen(),
  'usage-stats': () => const UsageStatsScreen(),
  'plan': () => const PlanScreen(),
  'admin': () => const AdminScreen(),
};

final _only = Platform.environment['ARO_TOUR_ONLY'];

/// Screens opened from the menu: on a phone each needs its own menu button (there is nothing to go back to).
const _menuDestinations = {
  'chat', 'code', 'studios', 'library', 'video-studio', 'music-studio', 'research-studio', 'electronics-studio', '3d-studio', 'image-studio', 'vision', 'practice',
  'projects', 'artifacts', 'files', 'knowledge-base', 'prompt-library', 'history', 'aro-github', 'connected-tools',
};

void main() {
  final report = <String>[];
  setUpAll(() async {
    if (_shots == null) return;
    const roboto = ['Roboto-Regular.ttf', 'Roboto-Medium.ttf', 'Roboto-Bold.ttf'];
    await _font('Inter', roboto);
    await _font('Roboto', roboto);
    await _font('FlutterTest', roboto);
    await _font('MaterialIcons', ['MaterialIcons-Regular.otf']);
    const mono = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf';
    if (File(mono).existsSync()) await _font('monospace', [mono]);
    Directory(_shots!).createSync(recursive: true);
  });
  tearDownAll(() {
    if (_shots != null) File('$_shots/tour.txt').writeAsStringSync(report.join('\n'));
  });

  for (final entry in _screens.entries) {
    if (_only != null && !_only!.split(',').contains(entry.key)) continue;
    for (final (mode, look) in const [(ThemeMode.light, 'light'), (ThemeMode.dark, 'dark'), (ThemeMode.dark, 'pidgin')]) {
      testWidgets('tour: ${entry.key} ($look)', (t) async {
        SpeechChoice.current = SpeechChoice(app: look == 'pidgin' ? 'pcm' : 'en');
        addTearDown(() => SpeechChoice.current = const SpeechChoice());
        t.view.devicePixelRatio = 1;
        t.view.physicalSize = const Size(390, 844);
        addTearDown(t.view.reset);
        addTearDown(() => AppColors.use(AroPalette.dark));
        final errors = <String>[];
        final old = FlutterError.onError;
        FlutterError.onError = (d) {
          final text = d.exceptionAsString();
          if (text.contains("'Future<Never>' is not a subtype") || text.contains("'Null' is not a subtype")) return; // the fakes, not the app
          errors.add(text.split('\n').take(3).join(' | '));
          if (Platform.environment['ARO_TOUR_VERBOSE'] != null) debugPrint(d.toString());
        };
        addTearDown(() => FlutterError.onError = old);
        final key = GlobalKey();
        await t.pumpWidget(ProviderScope(
          overrides: [..._overrides, speechChoiceProvider.overrideWith((_) => _Speech(SpeechChoice.current))],
          child: RepaintBoundary(
            key: key,
            child: MaterialApp(
              debugShowCheckedModeBanner: false,
              theme: AppTheme.light(),
              darkTheme: AppTheme.dark(),
              themeMode: mode,
              builder: (context, child) => AroThemeScope(child: child!),
              // The main places carry the bar, as in the app.
              home: AppShell.tabs.any((t) => t.path == '/${entry.key}')
                  ? Scaffold(body: entry.value(), bottomNavigationBar: AroNavBar(location: '/${entry.key}', onGo: (_) {}))
                  : entry.value(),
            ),
          ),
        ));
        for (var i = 0; i < 5; i++) {
          await t.pump(const Duration(milliseconds: 200));
        }
        if (_menuDestinations.contains(entry.key) && find.byTooltip(own.tr('Menu')).evaluate().isEmpty) errors.add('no menu button on a phone');
        final thrown = t.takeException();
        if (thrown != null) errors.add('$thrown'.split('\n').first);
        if (_shots != null) {
          await t.runAsync(() async {
            for (final e in find.byType(Image).evaluate().toList()) {
              if ((e.widget as Image).image case final AssetImage asset) await precacheImage(asset, e);
            }
          });
          await t.pump();
          await t.runAsync(() async {
            final boundary = key.currentContext!.findRenderObject()! as RenderRepaintBoundary;
            final image = await boundary.toImage(pixelRatio: 1.5);
            final png = await image.toByteData(format: ui.ImageByteFormat.png);
            File('$_shots/${entry.key}-$look.png').writeAsBytesSync(png!.buffer.asUint8List());
          });
        }
        if (look == 'pidgin') {
          final english = {
            for (final e in find.byType(own.Text).evaluate())
              if ((e.widget as own.Text).data case final String d when own.tr(d) == d && RegExp('[a-z]{2,} [a-z]{2,} [a-z]{2,}').hasMatch(d)) d,
          };
          if (english.isNotEmpty) report.add('${entry.key} still English: ${english.join(' | ')}');
        }
        report.add('${entry.key} ($look): ${errors.isEmpty ? 'OK' : errors.toSet().join(' || ')}');
        await t.pumpWidget(const SizedBox());
        await t.pump(const Duration(seconds: 1));
        FlutterError.onError = old;
        expect(errors, isEmpty, reason: '${entry.key} ($look)');
      });
    }
  }
}
