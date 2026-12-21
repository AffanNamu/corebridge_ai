import 'ai_providers.dart';

/// Models a provider lists at no cost. Some mark it in the id (OpenRouter and Felo: ":free"; some Vercel models:
/// "-free"); others only by a zero price, so the server names them (ai-router listModels `free`) and they are kept here.
final Set<String> freeModelIds = <String>{};

final _freeSuffix = RegExp(r'(:|-)free$', caseSensitive: false);

bool isFreeModel(String id) => _freeSuffix.hasMatch(id) || freeModelIds.contains(id);

/// The provider a "no credit" message is about ("... in Settings, AI Providers, Felo API, or ..."); OpenRouter when
/// the message doesn't say.
String providerInNoCreditMessage(String message) {
  final name = RegExp(r'AI Providers, (.+?), or ').firstMatch(message)?.group(1);
  for (final p in AiProviders.hub) {
    if (p.name == name) return p.id;
  }
  return 'openrouter';
}
