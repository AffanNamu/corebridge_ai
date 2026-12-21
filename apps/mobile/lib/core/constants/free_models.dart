import 'ai_providers.dart';

/// Models a provider lists at no cost. Some mark it in the id (OpenRouter and Felo: ":free"; some Vercel models:
/// "-free"); others only by a zero price, so the server names them (ai-router listModels `free`) and they are kept here.
final Set<String> freeModelIds = <String>{};

final _freeSuffix = RegExp(r'(:|-)free$', caseSensitive: false);

bool isFreeModel(String id) => _freeSuffix.hasMatch(id) || freeModelIds.contains(id);

/// The provider a "no credit" or "isn't answering" message is about ("... in Settings, AI Providers, Felo API, or ..."
/// or "... AI Providers, OpenRouter."); OpenRouter when the message doesn't say.
String providerInNoCreditMessage(String message) {
  final name = RegExp(r'AI Providers, (.+?)(?:, or |\.$)').firstMatch(message.trim())?.group(1);
  for (final p in AiProviders.hub) {
    if (p.name == name) return p.id;
  }
  return 'openrouter';
}

/// The model a server message is about: it starts with the model id in quotes ("\"x/y:free\" isn't answering ...").
String? modelInMessage(String message) => RegExp(r'^"([^"]+)"').firstMatch(message.trim())?.group(1);
