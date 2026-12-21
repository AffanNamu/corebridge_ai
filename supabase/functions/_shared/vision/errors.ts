// Did a model refuse a request because of its picture? Only then is the picture read by another model instead: a wrong
// key, no credit, a rate limit, a safety refusal or a model that is down keeps its own message (docs/VISION_GATEWAY.md).

import { type Endpoint, ProviderError } from '../llm/types.ts';

const NOT_ABOUT_PICTURES = new Set([401, 402, 403, 408, 429]);
const SAFETY = /safety|content[_ ]?policy|moderation|flagged|violat|not allowed by/i;
const ABOUT_PICTURES = /\bimages?\b|image_url|\bvision\b|multi-?modal|modalit(y|ies)|\bpictures?\b|media[_ ]?type|unknown variant|content.{0,40}(must|should) be (a |of type )?(valid )?string/i;
/** The model never takes pictures (as against: it didn't take this one). */
const NO_VISION = /(not|n't|no).{0,40}support.{0,40}(image|vision|modal)|support.{0,20}image input|unknown variant|text[- ]only|only.{0,20}text|content.{0,40}(must|should) be (a |of type )?(valid )?string|not a (vision|multi-?modal) model/i;

export type PictureProblem = 'no_vision' | 'bad_format';

export function pictureProblem(err: unknown, endpoint?: Pick<Endpoint, 'model'>): PictureProblem | null {
  if (!(err instanceof ProviderError) || err.hostDown || err.status >= 500 || err.status < 400 || NOT_ABOUT_PICTURES.has(err.status)) return null;
  const model = endpoint?.model ?? (err as { endpoint?: Endpoint }).endpoint?.model;
  // A model called "…-vision" is in most messages about it: its name says nothing about the problem.
  const text = model ? err.message.replaceAll(model, '') : err.message;
  if (SAFETY.test(text) || !ABOUT_PICTURES.test(text)) return null;
  return NO_VISION.test(text) ? 'no_vision' : 'bad_format';
}
