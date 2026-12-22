/// Providers that serve many models with one key, all on the OpenAI API. The server's list is
/// supabase/functions/_shared/llm/catalog.ts (aro-keys `provider_catalog`); this copy is what the app shows offline.
///
/// Built to each provider's published API and checked against fakes; not yet run with a real key of each.
class HubProvider {
  final String id;
  final String name;
  final String blurb;
  final String keysUrl;

  /// 'many' (one key, many makers' models), 'fast' (very fast open models) or 'maker' (one maker's own models).
  final String group;

  /// Amazon Bedrock: a key belongs to an AWS region.
  final bool needsRegion;

  const HubProvider(this.id, this.name, this.blurb, this.keysUrl, this.group, {this.needsRegion = false});
}

class AiProviders {
  AiProviders._();

  static const hub = <HubProvider>[
    HubProvider('openrouter', 'OpenRouter', 'One key for hundreds of models: Claude, GPT, Gemini, Grok, DeepSeek, Qwen, Llama and more.',
        'https://openrouter.ai/keys', 'many'),
    HubProvider('felo', 'Felo API', 'One key for 100+ chat models (Claude, GPT, Gemini, DeepSeek, GLM and open models), billed per call.',
        'https://openapi.felo.ai/console/api-keys', 'many'),
    HubProvider('relace', 'Relace', 'Low-priced open models with a very long memory: DeepSeek, GLM and Kimi. Prompts are not kept.',
        'https://app.relace.ai', 'many'),
    HubProvider('bedrock', 'Amazon Bedrock', 'An Amazon Bedrock API key and its AWS region.',
        'https://console.aws.amazon.com/bedrock/home#/api-keys', 'many', needsRegion: true),
    HubProvider('requesty', 'Requesty', 'A model router: one key for many providers.',
        'https://app.requesty.ai', 'many'),
    HubProvider('vercel', 'Vercel AI Gateway', 'One AI Gateway key for models from many providers.',
        'https://vercel.com/d?to=%2F%5Bteam%5D%2F%7E%2Fai%2Fapi-keys', 'many'),
    HubProvider('huggingface', 'Hugging Face', 'Open models from many hosts with one Hugging Face token.', 'https://huggingface.co/settings/tokens', 'many'),
    HubProvider('together', 'Together AI', 'Open models: Llama, DeepSeek, Qwen, Kimi, GLM and more.', 'https://api.together.ai/settings/api-keys', 'many'),
    HubProvider('fireworks', 'Fireworks AI', 'Fast open models.', 'https://fireworks.ai/account/api-keys', 'many'),
    HubProvider('deepinfra', 'DeepInfra', 'Open models: Llama, DeepSeek, Qwen, Kimi, GLM, Gemma and more.',
        'https://deepinfra.com/dash/keys', 'many'),
    HubProvider('novita', 'Novita AI', 'Open models at low prices.',
        'https://novita.ai/settings/key-management', 'many'),
    HubProvider('nebius', 'Nebius Token Factory', 'Open models hosted in Europe and the US.',
        'https://tokenfactory.nebius.com', 'many'),
    HubProvider('hyperbolic', 'Hyperbolic', 'Open models on GPUs priced by the token.',
        'https://app.hyperbolic.ai/settings', 'many'),
    HubProvider('groq', 'Groq', 'Very fast answers from open models.', 'https://console.groq.com/keys', 'fast'),
    HubProvider('cerebras', 'Cerebras', 'Very fast answers from open models.', 'https://cloud.cerebras.ai', 'fast'),
    HubProvider('deepseek', 'DeepSeek', "DeepSeek's own models.", 'https://platform.deepseek.com/api_keys', 'maker'),
    HubProvider('mistral', 'Mistral AI', "Mistral's own models.", 'https://console.mistral.ai/api-keys', 'maker'),
    HubProvider('xai', 'xAI (Grok)', "xAI's Grok models.", 'https://console.x.ai', 'maker'),
    HubProvider('moonshot', 'Moonshot AI (Kimi)', "Moonshot's Kimi models.", 'https://platform.moonshot.ai/console/api-keys', 'maker'),
    HubProvider('zai', 'Z.ai (GLM)', "Z.ai's GLM models.",
        'https://z.ai/manage-apikey/apikey-list', 'maker'),
  ];

  /// Regions offered for Amazon Bedrock (any AWS region works).
  static const bedrockRegions = <String>[
    'us-east-1', 'us-east-2', 'us-west-2', 'eu-central-1', 'eu-west-1', 'eu-west-2', 'eu-north-1',
    'ap-south-1', 'ap-northeast-1', 'ap-southeast-1', 'ap-southeast-2', 'sa-east-1',
  ];

  static bool isHub(String provider) => hub.any((p) => p.id == provider);

  static HubProvider? hubById(String provider) {
    for (final p in hub) {
      if (p.id == provider) return p;
    }
    return null;
  }

  /// A model to start with before one is detected for the key ('' when the provider has no safe default).
  static String defaultModel(String provider) {
    switch (provider) {
      case 'openrouter':
        return 'openrouter/auto';
      case 'bedrock':
        return 'openai.gpt-oss-120b';
      default:
        return '';
    }
  }
}
