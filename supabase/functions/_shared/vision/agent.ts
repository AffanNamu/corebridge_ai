// Pictures attached to a message in ARO Code and Workspace (docs/VISION_GATEWAY.md). The model gets them if it sees; if
// not, ARO Vision's report goes into the message as text, where it stays for the rest of the session.

import type { AgentMessage, UserImage } from '../llm/tool_chat.ts';
import { type Endpoint, ProviderError } from '../llm/types.ts';
import { NATIVE_RULE, REPORT_RULE } from './analysis.ts';
import type { VisionCapability } from './capability.ts';
import { type GatewayDeps, type Picture, type Reading, readingText, VisionGateway } from './gateway.ts';

const MAX_USER_IMAGES = 4;
const MAX_USER_IMAGE_CHARS = 4_000_000;
const USER_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
/** The words for a message that is only pictures. */
export const PICTURES_ONLY = 'Look at the attached picture and tell me what you see.';

/** The pictures in a request (`images: [{ mimeType, data }]`, base64), or why they are refused. */
export function parseUserImages(raw: unknown): UserImage[] | string {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return 'images must be a list';
  if (raw.length > MAX_USER_IMAGES) return `Attach at most ${MAX_USER_IMAGES} pictures to one message.`;
  const out: UserImage[] = [];
  for (const item of raw) {
    const mimeType = typeof item?.mimeType === 'string' ? item.mimeType.toLowerCase() : '';
    const data = typeof item?.data === 'string' ? item.data.replace(/^data:[^;]+;base64,/, '') : '';
    if (!USER_IMAGE_TYPES.has(mimeType)) return 'Pictures must be PNG, JPEG, WebP or GIF.';
    if (!data || !/^[A-Za-z0-9+/=\s]+$/.test(data)) return 'A picture could not be read.';
    if (data.length > MAX_USER_IMAGE_CHARS) return 'A picture is too large (about 3 MB at most).';
    out.push({ mimeType, data });
  }
  return out;
}

export class AgentPictures {
  private readonly gateway: VisionGateway;
  private capability?: VisionCapability;
  private question = '';
  /** The message as sent with the pictures, until the model has answered it. */
  private sent?: string;

  constructor(
    private readonly pictures: Picture[],
    private readonly endpoint: Endpoint,
    private readonly deps: GatewayDeps,
    /** A line in the chat about what happened ("ARO Vision looked at the picture: …"). */
    private readonly say: (text: string) => void,
  ) {
    this.gateway = new VisionGateway(endpoint, deps);
  }

  /** What to put in the transcript for this message: the pictures, or the report on them. */
  async forMessage(text: string, question = text): Promise<{ text: string; images?: UserImage[] }> {
    this.question = question;
    const started = this.now();
    const plan = await this.gateway.plan(this.pictures);
    this.capability = plan.capability;
    if (plan.route === 'unavailable') {
      await this.gateway.record({ route: 'unavailable', capability: plan.capability, pictures: this.pictures.length, ms: this.now() - started });
      throw new ProviderError(plan.message, 400, false);
    }
    if (plan.route === 'read') {
      try {
        return { text: await this.read(text) };
      } catch (err) {
        // Nobody could read it, and ARO doesn't know this model: it may see pictures after all.
        if (plan.capability.state !== 'unknown') throw err;
      }
    }
    this.endpoint.sees = true;
    this.sent = `${text}\n\n(${NATIVE_RULE})`;
    await this.gateway.record({ route: 'native', capability: plan.capability, pictures: this.pictures.length, ms: this.now() - started });
    return { text: this.sent, images: this.pictures.map((p) => ({ mimeType: p.info.type, data: p.data })) };
  }

  /** The model refused the pictures: their report takes their place in the transcript. True = ask the model again. */
  async refused(err: unknown, transcript: AgentMessage[]): Promise<boolean> {
    const at = transcript.findLastIndex((m) => m.role === 'user' && m.text === this.sent && (m.images?.length ?? 0) > 0);
    if (at < 0 || !this.gateway.refused(err)) return false;
    const plan = await this.gateway.plan(this.pictures);
    this.capability = plan.capability;
    if (plan.route === 'unavailable') throw new ProviderError(plan.message, 400, false);
    transcript[at] = { role: 'user', text: await this.read((transcript[at] as { text: string }).text.replace(`\n\n(${NATIVE_RULE})`, '')) };
    this.sent = undefined;
    return true;
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  private async read(text: string): Promise<string> {
    const started = this.now();
    let reading: Reading;
    try {
      reading = await this.gateway.read(this.pictures, this.question);
    } catch (err) {
      await this.gateway.record({ route: 'failed', capability: this.capability!, pictures: this.pictures.length, ms: this.now() - started });
      throw new ProviderError(
        `The picture couldn't be read just now, so nothing was started. Try again in a moment. (${err instanceof Error ? err.message.slice(0, 300) : 'no reason given'})`,
        err instanceof ProviderError ? err.status : 502, false,
      );
    }
    this.endpoint.sees = false;
    this.say(`${reading.by} looked at ${reading.read === 1 ? 'the picture' : `${reading.read} pictures`}.`);
    await this.gateway.record({ route: 'read', capability: this.capability!, pictures: this.pictures.length, reading, ms: this.now() - started });
    return `${text}\n\n(${REPORT_RULE})\n\n${readingText(reading)}`;
  }
}
