// Which listed models cost nothing, for every provider a user can connect with one key.
//
// Each provider marks a free model its own way (checked against their live /models lists, 2026-12-21):
//   OpenRouter, Felo: the id ends in ":free" (OpenRouter also prices it {prompt: "0", completion: "0"});
//   Vercel AI Gateway: pricing {input: "0", output: "0"} (some ids also end in "-free");
//   Requesty: input_price 0 and output_price 0;
//   Novita: input_token_price_per_m 0 and output_token_price_per_m 0;
//   DeepInfra: metadata.pricing {input_tokens: 0, output_tokens: 0};
//   Hugging Face: every provider row has is_free true.
// A model counts as free only when the listing says so; a missing price is not a zero price.

/** True when the id itself says the model is free (":free" or "-free" at the end). */
export function isFreeModelId(id: string): boolean {
  return /(:|-)free$/i.test(id);
}

const zero = (v: unknown) => v !== undefined && v !== null && v !== '' && Number(v) === 0;

/** True when a provider's model listing shows the model at no cost. */
export function isFreeListing(m: unknown): boolean {
  const r = m as any;
  if (typeof r?.id === 'string' && isFreeModelId(r.id)) return true;
  const p = r?.pricing;
  if (p && typeof p === 'object' && !Array.isArray(p)) {
    // OpenRouter.
    if ('prompt' in p || 'completion' in p) {
      if (typeof p.prompt === 'object') return false; // Novita's nested form is checked below.
      return zero(p.prompt) && zero(p.completion) && (p.request === undefined || zero(p.request));
    }
    // Vercel AI Gateway.
    if ('input' in p || 'output' in p) return zero(p.input) && zero(p.output);
  }
  // Requesty.
  if ('input_price' in (r ?? {}) || 'output_price' in (r ?? {})) return zero(r.input_price) && zero(r.output_price);
  // Novita.
  if ('input_token_price_per_m' in (r ?? {})) return zero(r.input_token_price_per_m) && zero(r.output_token_price_per_m);
  // DeepInfra.
  const dp = r?.metadata?.pricing;
  if (dp && typeof dp === 'object' && ('input_tokens' in dp || 'output_tokens' in dp)) return zero(dp.input_tokens) && zero(dp.output_tokens);
  // Hugging Face: free only when every host that serves it is free.
  if (Array.isArray(r?.providers) && r.providers.length) return r.providers.every((h: any) => h?.is_free === true);
  return false;
}
