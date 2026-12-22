// The user's pictures become a reading for a design (docs/ELECTRONICS_AND_CHIPS.md): ARO Vision looks (any model, see
// docs/VISION_GATEWAY.md), a model sorts the report, and picture.ts lets through only what the report holds.

import type { JobContext } from '../../aro-jobs/engines.ts';
import { canTryNext } from '../aro.ts';
import type { Endpoint } from '../llm/types.ts';
import { ProviderError } from '../llm/types.ts';
import type { PictureAnalysis } from '../vision/analysis.ts';
import { reportText } from '../vision/analysis.ts';
import type { Picture, VisionGateway } from '../vision/gateway.ts';
import type { DesignKind } from './ask.ts';
import { checkReading, pictureQuestion, READING_SYSTEM, READING_TOOL, type Seen } from './picture.ts';

export interface PictureReading {
  /** Null: the picture has nothing to do with electronics. */
  seen: Seen | null;
  design: DesignKind | null;
  brief: string;
  /** What the picture shows, in a sentence or two. */
  summary: string;
}

const TOKENS = 5_000;

export async function readForDesign(p: {
  gateway: VisionGateway;
  /** Who sorts the report, best first. Asked for only after the pictures were read. */
  endpoints: () => Promise<Endpoint[]>;
  pictures: Picture[];
  /** What the user wrote or said about them. */
  words: string;
  onStatus?: (text: string) => void;
  onUsage?: JobContext['onUsage'];
  fetchImpl?: typeof fetch;
  /** Time left for everything, in ms. */
  budgetMs?: number;
}): Promise<PictureReading> {
  const end = Date.now() + (p.budgetMs ?? 130_000);
  const started = Date.now();
  let reading;
  try {
    reading = await p.gateway.read(p.pictures, pictureQuestion(p.words));
  } finally {
    await p.gateway.record({ route: reading ? 'read' : 'failed', capability: await p.gateway.sight(), pictures: p.pictures.length, reading: reading ?? undefined, ms: Date.now() - started });
  }
  const reports = reading.reports.filter((r): r is PictureAnalysis => !!r);
  const summary = reports.map((r) => r.summary.split('\n')[0]).join(' ').slice(0, 500);
  p.onStatus?.('Sorting the parts and connections…');
  const { ask } = await import('../../aro-jobs/office_engine.ts');
  const user = `${p.words.trim() ? `The user says:\n${p.words.trim().slice(0, 4_000)}\n\n` : ''}${reports.map((r, i) => `Report on picture ${i + 1} of ${reports.length}:\n${reportText(r, 12_000)}`).join('\n\n')}`;
  let why = '';
  for (const e of await p.endpoints()) {
    if (end - Date.now() < 15_000) break;
    try {
      const got = await ask({ endpoints: [e], fetchImpl: p.fetchImpl, timeLeft: () => end - Date.now(), onUsage: p.onUsage } as unknown as JobContext, READING_SYSTEM, user, READING_TOOL, TOKENS);
      if (got.args) {
        const { seen, design, brief } = checkReading(got.args, reports, p.words);
        const nothing = !design && !seen.parts.length && !seen.links.length;
        return { seen: nothing || got.args.design === 'none' ? null : seen, design, brief, summary };
      }
      why = got.why;
    } catch (err) {
      if (!canTryNext(err)) throw err;
      why = err instanceof Error ? err.message : '';
    }
  }
  console.warn('electronics: a picture was read but not sorted:', why.slice(0, 300));
  throw new ProviderError('ARO saw the picture but could not list its parts just now. Try again in a moment.', 502, true);
}
