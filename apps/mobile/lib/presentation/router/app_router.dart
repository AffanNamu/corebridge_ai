import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/di/providers.dart';
import '../screens/ask_aro_screen.dart';
import '../screens/admin_screen.dart';
import '../screens/api_providers_screen.dart';
import '../screens/artifacts_screen.dart';
import '../screens/auth_screen.dart';
import '../screens/chat_screen.dart';
import '../screens/code_screen.dart';
import '../screens/repo_agent_screen.dart';
import '../widgets/repo_picker.dart';
import '../../domain/entities/agent_session.dart';
import '../../domain/entities/github_repo.dart';
import '../screens/files_screen.dart';
import '../screens/library_screen.dart';
import '../screens/onboarding_screen.dart';
import '../screens/music_studio_screen.dart';
import '../screens/electronics_studio_screen.dart';
import '../screens/research_studio_screen.dart';
import '../screens/three_d_studio_screen.dart';
import '../screens/image_studio_screen.dart';
import '../screens/model3d_viewer_screen.dart';
import '../screens/shorts_screen.dart';
import '../screens/studios_screen.dart';
import '../screens/video_studio_screen.dart';
import '../screens/practice_screen.dart';
import '../screens/vision_screen.dart';
import '../../data/local/local_cache.dart';
import '../screens/history_screen.dart';
import '../screens/knowledge_base_screen.dart';
import '../screens/profile_screen.dart';
import '../screens/memory_screen.dart';
import '../screens/plan_screen.dart';
import '../screens/project_detail_screen.dart';
import '../screens/projects_screen.dart';
import '../../domain/entities/aro_asset.dart';
import '../screens/prompt_library_screen.dart';
import '../screens/aro_github_screen.dart';
import '../screens/background_tasks_screen.dart';
import '../screens/connected_tools_screen.dart';
import '../screens/workspace_screen.dart';
import '../../domain/entities/workspace_session.dart';
import '../screens/settings_screen.dart';
import '../screens/usage_stats_screen.dart';
import '../shell/app_shell.dart';
import '../widgets/account_sheets.dart';

/// Where to send someone: signed out → the welcome screen (first time) or log in;
/// signed in → never back to the welcome or log-in screens.
String? authRedirect({required String location, required bool isLoggedIn, required bool onboardingSeen}) {
  final isPublic = location == '/auth' || location == '/welcome';
  if (!isLoggedIn) {
    if (isPublic) return null;
    return onboardingSeen ? '/auth' : '/welcome';
  }
  if (isPublic) return '/chat';
  return null;
}

final routerProvider = Provider<GoRouter>((ref) {
  final authState = ref.watch(authStateProvider);

  return GoRouter(
    initialLocation: '/chat',
    redirect: (context, state) => authRedirect(
      location: state.matchedLocation,
      isLoggedIn: authState.value != null,
      onboardingSeen: LocalCache.onboardingSeen,
    ),
    routes: [
      GoRoute(path: '/welcome', builder: (context, state) => const OnboardingScreen()),
      GoRoute(
        path: '/auth',
        builder: (context, state) => AuthScreen(startWithSignUp: state.uri.queryParameters['mode'] == 'signup'),
      ),
      ShellRoute(
        builder: (context, state, child) => TermsGate(child: AppShell(child: child)),
        routes: [
          // The old home screen became the chat home; keep old links working.
          GoRoute(path: '/home', redirect: (context, state) => '/chat'),
          GoRoute(path: '/chat', builder: (context, state) => const ChatScreen()),
          GoRoute(path: '/ask', builder: (context, state) => AskAroScreen(place: state.uri.queryParameters['from'] ?? '')),
          GoRoute(path: '/code', builder: (context, state) => const CodeScreen()),
          GoRoute(path: '/code/connect', builder: (context, state) => const GitHubConnectScreen()),
          // Background tasks for the repo passed as `extra` (from ARO Code); the repo list otherwise.
          GoRoute(
            path: '/code/background',
            builder: (context, state) => state.extra is GitHubRepo ? BackgroundTasksScreen(repo: state.extra as GitHubRepo) : const CodeScreen(),
          ),
          // Pushed from CodeScreen with the chosen repo as `extra`; falls back
          // to the repo list if opened without one (e.g. after a restart).
          GoRoute(
            path: '/code/repo',
            builder: (context, state) {
              final repo = state.extra;
              if (repo is AgentSession) return RepoAgentScreen.forSession(repo);
              if (repo is NewProjectRepo) return RepoAgentScreen(repo: repo.repo, newProject: true);
              if (repo is OpenRepoRequest) return RepoAgentScreen(repo: repo.repo, opening: repo, newProject: repo.isNew);
              return repo is GitHubRepo ? RepoAgentScreen(repo: repo) : const CodeScreen();
            },
          ),
          // ARO Code without GitHub: create with connected tools (Blender on the user's computer, MCP servers).
          GoRoute(path: '/code/workspace', builder: (context, state) => const WorkspaceHomeScreen()),
          GoRoute(
            path: '/code/workspace/session',
            builder: (context, state) {
              final extra = state.extra;
              if (extra is WorkspaceSession) return WorkspaceScreen(session: extra);
              return WorkspaceScreen(starter: extra is String ? extra : null);
            },
          ),
          GoRoute(path: '/studios', builder: (context, state) => const StudiosScreen()),
          GoRoute(
            path: '/studios/:id',
            builder: (context, state) => StudioDetailScreen(studioId: state.pathParameters['id'] ?? ''),
          ),
          GoRoute(path: '/library', builder: (context, state) => const LibraryScreen()),
          GoRoute(
            path: '/video-studio',
            builder: (context, state) {
              final extra = state.extra;
              return VideoStudioScreen(lyricsTitle: extra is Map ? extra['lyricsTitle'] as String? : null);
            },
          ),
          GoRoute(
            path: '/video-studio/shorts',
            builder: (context, state) => ShortsScreen(videoId: state.uri.queryParameters['video']),
          ),
          GoRoute(path: '/music-studio', builder: (context, state) => const MusicStudioScreen()),
          GoRoute(path: '/electronics-studio', builder: (context, state) => const ElectronicsStudioScreen()),
          GoRoute(path: '/research-studio', builder: (context, state) => const ResearchStudioScreen()),
          GoRoute(path: '/3d-studio', builder: (context, state) => const ThreeDStudioScreen()),
          GoRoute(path: '/practice', builder: (context, state) => const PracticeScreen()),
          GoRoute(
            path: '/vision',
            builder: (context, state) => VisionScreen(
              projectId: state.uri.queryParameters['id'],
              start: VisionStart.values.asNameMap()[state.uri.queryParameters['start']] ?? VisionStart.none,
            ),
          ),
          GoRoute(path: '/image-studio', builder: (context, state) => const ImageStudioScreen()),
          GoRoute(
            path: '/model-viewer',
            builder: (context, state) => state.extra is AroAsset ? Model3dViewerScreen(asset: state.extra as AroAsset) : const LibraryScreen(),
          ),
          GoRoute(path: '/projects', builder: (context, state) => const ProjectsScreen()),
          GoRoute(
            path: '/projects/:id',
            builder: (context, state) => ProjectDetailScreen(
              projectId: state.pathParameters['id'] ?? '',
              initial: state.extra is AroProject ? state.extra as AroProject : null,
            ),
          ),
          GoRoute(path: '/artifacts', builder: (context, state) => const ArtifactsScreen()),
          GoRoute(path: '/files', builder: (context, state) => const FilesScreen()),
          GoRoute(path: '/knowledge-base', builder: (context, state) => const KnowledgeBaseScreen()),
          GoRoute(path: '/prompt-library', builder: (context, state) => const PromptLibraryScreen()),
          GoRoute(path: '/history', builder: (context, state) => const HistoryScreen()),
          // These three are pushed on top of the shell (see AppShell's
          // push: true items), so GoRouter gives them a real back-stack
          // entry — the system back button pops them correctly.
          GoRoute(path: '/settings', builder: (context, state) => const SettingsScreen()),
          GoRoute(path: '/aro-github', builder: (context, state) => const AroGitHubScreen()),
          GoRoute(path: '/connected-tools', builder: (context, state) => const ConnectedToolsScreen()),
          GoRoute(path: '/memory', builder: (context, state) => const MemoryScreen()),
          GoRoute(path: '/profile', builder: (context, state) => const ProfileScreen()),
          GoRoute(
            path: '/api-providers',
            builder: (context, state) => ApiProvidersScreen(
              pickModelFor: state.uri.queryParameters['pick'],
              freeOnly: state.uri.queryParameters['free'] == '1',
            ),
          ),
          GoRoute(path: '/usage-stats', builder: (context, state) => const UsageStatsScreen()),
          GoRoute(path: '/plan', builder: (context, state) => const PlanScreen()),
          // Server-side checks (ADMIN_UIDS) protect every admin action.
          GoRoute(path: '/admin', builder: (context, state) => const AdminScreen()),
        ],
      ),
    ],
  );
});
