import 'package:cloud_firestore/cloud_firestore.dart';
import 'package:firebase_auth/firebase_auth.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:supabase_flutter/supabase_flutter.dart' hide User;
import '../../data/remote/cloudinary/cloudinary_service.dart';
import '../../data/remote/firebase/firebase_service.dart';
import '../../data/remote/github/github_api.dart';
import '../../data/repositories_impl/agent_session_repository_impl.dart';
import '../../domain/repositories/agent_session_repository.dart';
import '../../data/remote/supabase/supabase_service.dart';
import '../../data/repositories_impl/artifact_repository_impl.dart';
import '../../data/repositories_impl/asset_mirroring.dart';
import '../../data/repositories_impl/conversation_repository_impl.dart';
import '../../data/repositories_impl/file_repository_impl.dart';
import '../../data/repositories_impl/project_repository_impl.dart';
import '../../data/repositories_impl/user_settings_repository_impl.dart';
import '../../domain/repositories/artifact_repository.dart';
import '../../domain/repositories/conversation_repository.dart';
import '../../domain/repositories/file_repository.dart';
import '../../domain/repositories/project_repository.dart';
import '../../domain/repositories/user_settings_repository.dart';
import '../../domain/usecases/create_artifact_usecase.dart';
import '../../domain/usecases/send_message_usecase.dart';
import '../network/connect_client.dart';
import '../network/tool_servers_client.dart';
import '../network/admin_client.dart';
import '../network/agent_client.dart';
import '../network/assets_client.dart';
import '../network/aro_keys_client.dart';
import '../../data/repositories_impl/mcp_servers_repository.dart';
import '../network/account_client.dart';
import '../network/studio_client.dart';
import '../../data/repositories_impl/workspace_session_repository.dart';
import '../network/jobs_client.dart';
import '../network/practice_client.dart';
import '../network/visual_client.dart';
import '../network/voice_client.dart';
import '../network/knowledge_client.dart';
import '../network/api_client.dart';

final firebaseAuthProvider = Provider<FirebaseAuth>((ref) => FirebaseAuth.instance);
final firestoreProvider = Provider<FirebaseFirestore>((ref) => FirebaseFirestore.instance);
final supabaseClientProvider = Provider<SupabaseClient>((ref) => Supabase.instance.client);
final supabaseFunctionsUrlProvider = Provider<String>((ref) {
  const url = String.fromEnvironment('SUPABASE_FUNCTIONS_URL');
  return url;
});
final firebaseServiceProvider = Provider<FirebaseService>((ref) {
  return FirebaseService(
    auth: ref.watch(firebaseAuthProvider),
    firestore: ref.watch(firestoreProvider),
  );
});
final supabaseServiceProvider = Provider<SupabaseService>((ref) {
  return SupabaseService(ref.watch(supabaseClientProvider));
});
final cloudinaryServiceProvider = Provider<CloudinaryService>((ref) {
  const cloudName = String.fromEnvironment('CLOUDINARY_CLOUD_NAME', defaultValue: '');
  return const CloudinaryService(cloudName);
});
final authStateProvider = StreamProvider<User?>((ref) {
  return ref.watch(firebaseServiceProvider).authStateChanges;
});
final projectRepositoryProvider = Provider<ProjectRepository>((ref) {
  return ProjectRepositoryImpl(ref.watch(firestoreProvider));
});

/// Standalone AiRouterClient, separate from ConversationRepositoryImpl's
/// internal instance. Needed so screens like ApiProvidersScreen can call
/// listModels() (auto-detecting which models a key can access) without
/// going through the conversation/chat repository at all.
final aiRouterClientProvider = Provider<AiRouterClient>((ref) {
  return AiRouterClient(ref.watch(supabaseFunctionsUrlProvider));
});

final conversationRepositoryProvider = Provider<ConversationRepository>((ref) {
  return ConversationRepositoryImpl(
    ref.watch(firestoreProvider),
    ref.watch(supabaseFunctionsUrlProvider),
  );
});
final mcpServersRepositoryProvider = Provider<McpServersStore>((ref) => McpServersRepository(ref.watch(firestoreProvider)));

final aroKeysClientProvider = Provider<AroKeysClient>((ref) {
  return AroKeysClient(ref.watch(supabaseFunctionsUrlProvider));
});

final accountClientProvider = Provider<AccountClient>((ref) {
  return AccountClient(ref.watch(supabaseFunctionsUrlProvider));
});

/// ARO Bridge (connect your computer) and Workspace mode (aro-studio).
final studioClientProvider = Provider<StudioClient>((ref) => StudioClient(ref.watch(supabaseFunctionsUrlProvider)));

final workspaceSessionRepositoryProvider = Provider<WorkspaceSessionRepository>((ref) => WorkspaceSessionRepository(ref.watch(firestoreProvider)));

final jobsClientProvider = Provider<JobsClient>((ref) {
  return JobsClient(ref.watch(supabaseFunctionsUrlProvider));
});

/// ARO Voice: read aloud (aro-voice). [voiceEnabledProvider] is false when the feature is off or unreachable.
final voiceClientProvider = Provider<VoiceClient>((ref) => VoiceClient(ref.watch(supabaseFunctionsUrlProvider)));
final voiceEnabledProvider = FutureProvider<bool>((ref) async {
  try {
    return await ref.watch(voiceClientProvider).enabled();
  } catch (_) {
    return false;
  }
});
/// ARO Vision: visual projects that remember photos, readings and steps (aro-visual).
final visualClientProvider = Provider<VisualClient>((ref) => VisualClient(ref.watch(supabaseFunctionsUrlProvider)));

/// Live Practice: rehearsing a real conversation by voice (aro-practice).
final practiceClientProvider = Provider<PracticeClient>((ref) => PracticeClient(ref.watch(supabaseFunctionsUrlProvider)));
final assetsClientProvider = Provider<AssetsClient>((ref) {
  return AssetsClient(ref.watch(supabaseFunctionsUrlProvider));
});
// Artifacts and uploads are also listed in the Library (Phase 2, step 2.4).
final artifactRepositoryProvider = Provider<ArtifactRepository>((ref) {
  return MirroringArtifactRepository(ArtifactRepositoryImpl(ref.watch(firestoreProvider)), ref.watch(assetsClientProvider));
});
final fileRepositoryProvider = Provider<FileRepository>((ref) {
  return MirroringFileRepository(
    FileRepositoryImpl(ref.watch(firestoreProvider), ref.watch(supabaseServiceProvider)),
    ref.watch(assetsClientProvider),
  );
});
final userSettingsRepositoryProvider = Provider<UserSettingsRepository>((ref) {
  return UserSettingsRepositoryImpl(ref.watch(firestoreProvider));
});
final sendMessageUseCaseProvider = Provider<SendMessageUseCase>((ref) {
  return SendMessageUseCase(
    ref.watch(conversationRepositoryProvider),
    ref.watch(userSettingsRepositoryProvider),
  );
});
final createArtifactUseCaseProvider = Provider<CreateArtifactUseCase>((ref) {
  return CreateArtifactUseCase(ref.watch(artifactRepositoryProvider));
});

/// The user's connected accounts (GitHub now; other code hosts and deploy platforms later), kept on ARO's server.
final connectClientProvider = Provider<ConnectClient>((ref) => ConnectClient(ref.watch(supabaseFunctionsUrlProvider)));
/// The user's tool servers (MCP), kept on ARO's server with their keys.
final toolServersClientProvider = Provider<ToolServersClient>((ref) => ToolServersClient(ref.watch(connectClientProvider)));
final gitHubApiProvider = Provider<GitHubApi>((ref) => GitHubApi(ref.watch(connectClientProvider)));
final knowledgeClientProvider = Provider<KnowledgeClient>((ref) {
  return KnowledgeClient(ref.watch(supabaseFunctionsUrlProvider));
});
final agentClientProvider = Provider<AgentClient>((ref) {
  return AgentClient(ref.watch(supabaseFunctionsUrlProvider));
});
final agentSessionRepositoryProvider = Provider<AgentSessionRepository>((ref) {
  return AgentSessionRepositoryImpl(ref.watch(firestoreProvider));
});
final adminClientProvider = Provider<AdminClient>((ref) {
  return AdminClient(ref.watch(supabaseFunctionsUrlProvider));
});
