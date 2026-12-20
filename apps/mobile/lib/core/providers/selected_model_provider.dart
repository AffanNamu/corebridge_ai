import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../constants/ai_providers.dart';

class AiModelOption {
  final String provider;
  final String label;
  final bool supportsThinking;
  final bool supportsVision;

  /// For provider 'aro': which ARO capability ('auto' lets the server's router
  /// pick one). Null for the bring-your-own-key providers.
  /// ARO is one model family by ARO Group (current generation: ARO 1.5);
  /// Code, Research and Translate are capabilities of ARO 1.5, not separate models.
  final String? aroModel;

  const AiModelOption({
    required this.provider,
    required this.label,
    this.supportsThinking = false,
    this.supportsVision = false,
    this.aroModel,
  });

  bool get isAro => provider == 'aro';
}

final availableModels = <AiModelOption>[
  // ARO, developed by ARO Group. "ARO 1.5 (Auto)" is first, so new users get
  // the central router: it picks the right ARO 1.5 capability for each request.
  const AiModelOption(provider: 'aro', label: 'ARO 1.5 (Auto)', aroModel: 'auto', supportsThinking: true, supportsVision: true),
  const AiModelOption(provider: 'aro', label: 'ARO 1.5', aroModel: 'aro-1.5', supportsThinking: true),
  const AiModelOption(provider: 'aro', label: 'ARO 1.5 · Code', aroModel: 'aro-code', supportsThinking: true),
  const AiModelOption(provider: 'aro', label: 'ARO 1.5 · Research', aroModel: 'aro-research', supportsThinking: true),
  const AiModelOption(provider: 'aro', label: 'ARO 1.5 · Translate', aroModel: 'aro-translate'),
  // Planned capability, not part of any released ARO generation yet; the server says so if picked.
  const AiModelOption(provider: 'aro', label: 'Vision (coming soon)', aroModel: 'aro-vision', supportsVision: true),
  const AiModelOption(provider: 'claude', label: 'Claude', supportsThinking: true, supportsVision: true),
  const AiModelOption(provider: 'openai', label: 'ChatGPT', supportsThinking: false, supportsVision: true),
  const AiModelOption(provider: 'gemini', label: 'Gemini', supportsThinking: true, supportsVision: true),
  const AiModelOption(provider: 'qwen', label: 'Qwen', supportsThinking: true, supportsVision: true),
  // OpenRouter, Amazon Bedrock and the other many-model providers: shown once the user connects a key
  // (connectedProvidersProvider), so the picker stays short.
  for (final p in AiProviders.hub) AiModelOption(provider: p.id, label: p.name, supportsVision: true),
];

/// The bring-your-own-key providers the user has a key for (set by Chat and the AI Providers screen).
final connectedProvidersProvider = StateProvider<Set<String>>((ref) => const {});

/// The picker's options: ARO, the four original providers, and the many-model providers that are connected.
List<AiModelOption> pickerModels(Set<String> connected, AiModelOption selected) => availableModels
    .where((m) => !AiProviders.isHub(m.provider) || connected.contains(m.provider) || m == selected)
    .toList();

final selectedModelProvider = StateProvider<AiModelOption>((ref) => availableModels.first);

final thinkingModeEnabledProvider = StateProvider<bool>((ref) => false);

/// "Web": answer from a live web search instead of training data only.
/// Off still lets the server search when the message asks for it ("search online…").
final webSearchEnabledProvider = StateProvider<bool>((ref) => false);

/// Chat mode, one tap in the composer: null (normal), 'brainstorm', 'teach' or 'short' (ai-router body.mode).
final chatModeProvider = StateProvider<String?>((ref) => null);

/// The chat modes shown in the composer: id → (label, icon name, what it does).
const chatModes = <String, (String, String)>{
  'brainstorm': ('Brainstorm', 'Many varied ideas, then the strongest ones'),
  'teach': ('Teach me', 'Step by step, with an example and a quick check'),
  'short': ('Short answers', 'Straight to the point, a few lines'),
};

/// "Only my documents": answer only from the Knowledge Base, never guess.
final knowledgeOnlyProvider = StateProvider<bool>((ref) => false);

/// "Verify": fact-check each answer's key claims against sources (ARO Verified).
final verifyAnswersProvider = StateProvider<bool>((ref) => false);

final draftMessageProvider = StateProvider<String>((ref) => '');

/// Guards against re-applying the user's saved default provider every
/// time ChatScreen is opened in the same app session — set once, true
/// after the first apply attempt (whether or not a default existed).
/// Without this, switching providers mid-session and then navigating
/// away and back to Chat would silently snap back to the saved default,
/// which would be confusing rather than helpful.
final defaultProviderAppliedProvider = StateProvider<bool>((ref) => false);
