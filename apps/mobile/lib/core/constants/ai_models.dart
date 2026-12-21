  /// Central place for default AI model strings — used ONLY as a fallback
/// when a user hasn't connected a key yet (so the picker has something
/// to show) or when auto-detection fails outright. Once a key is
/// connected, ai-router's listModels action detects a real working
/// model for that specific key, and UserApiKeys.modelFor() prefers that
/// over anything here.
///
/// Last verified: July 29, 2026 — re-check provider docs periodically,
/// since these strings change every few weeks in this market.
import 'ai_providers.dart';

class AiModels {
  AiModels._();

  /// ARO AI's own model. Served by the ARO model server through ai-router,
  /// so users never need a key for it.
  static const String aroDefault = 'aro-1.5';
  static const String aroDisplayName = 'ARO 1.5';

  static const String claudeDefault = 'claude-sonnet-5';
  static const String claudeFast = 'claude-haiku-4-5-20251001';
  static const String claudeMax = 'claude-opus-4-8';

  static const String openAiDefault = 'gpt-5.6-sol';
  static const String openAiBalanced = 'gpt-5.6-terra';
  static const String openAiFast = 'gpt-5.6-luna';

  static const String geminiDefault = 'gemini-3.1-pro-preview';
  static const String geminiFast = 'gemini-3.6-flash';

  static const String qwenDefault = 'qwen3.7-max';
  static const String qwenFast = 'qwen-plus';

  /// Maps a provider key to its recommended default model.
  static String defaultFor(String provider) {
    switch (provider) {
      case 'aro':
        return aroDefault;
      case 'claude':
        return claudeDefault;
      case 'openai':
        return openAiDefault;
      case 'gemini':
        return geminiDefault;
      case 'qwen':
        return qwenDefault;
      default:
        // OpenRouter, Amazon Bedrock and the other many-model providers: the model detected for the key wins.
        return AiProviders.defaultModel(provider);
    }
  }
}