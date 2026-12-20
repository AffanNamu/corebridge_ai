// What tool calls use (docs/ARO_SKILLS_PLATFORM.md, stage 4). runTool reports one ToolMeterEvent per call that ran;
// a MeterSink collects them for one request, gives the request a summary, and writes them to aro_resource_events in
// one call at the end. Metering never fails or slows a request: a write that fails is logged and dropped.

import type { Db } from './db.ts';
import type { ToolMeterEvent } from './registry/executor.ts';

export type ResourceKind =
  | 'tool_call' | 'sandbox_seconds' | 'browser_seconds' | 'gpu_seconds' | 'bridge_call' | 'service_call' | 'search_request'
  | 'web_fetch';

export interface ResourceEvent extends ToolMeterEvent {
  kind: ResourceKind;
  quantity: number;
}

/** Most events one request stores (the database takes at most 500 too). */
export const MAX_EVENTS = 500;

const SEARCH_TOOLS = new Set(['web_search']);
const FETCH_TOOLS = new Set(['read_webpage', 'lookup_docs']);

/** The unit a call is counted in: seconds where a machine ran, otherwise one call. */
export function resourceOf(e: ToolMeterEvent): { kind: ResourceKind; quantity: number } {
  const seconds = Math.round(e.ms / 100) / 10;
  if (SEARCH_TOOLS.has(e.tool)) return { kind: 'search_request', quantity: 1 };
  if (FETCH_TOOLS.has(e.tool)) return { kind: 'web_fetch', quantity: 1 };
  switch (e.environment) {
    case 'sandbox': return { kind: 'sandbox_seconds', quantity: seconds };
    case 'browser': return { kind: 'browser_seconds', quantity: seconds };
    case 'gpu': return { kind: 'gpu_seconds', quantity: seconds };
    case 'bridge': return { kind: 'bridge_call', quantity: 1 };
    case 'service': return { kind: 'service_call', quantity: 1 };
    default: return { kind: 'tool_call', quantity: 1 };
  }
}

export interface ResourceSummary {
  calls: number;
  failed: number;
  seconds: number;
  chars: number;
  capped: number;
  byKind: Partial<Record<ResourceKind, number>>;
}

export class MeterSink {
  readonly events: ResourceEvent[] = [];
  dropped = 0;

  /** Pass this as `meter` to runTool, ToolRunner or StudioRun. */
  readonly add = (event: ToolMeterEvent): void => {
    if (this.events.length >= MAX_EVENTS) {
      this.dropped++;
      return;
    }
    this.events.push({ ...event, ...resourceOf(event) });
  };

  summary(): ResourceSummary {
    const byKind: Partial<Record<ResourceKind, number>> = {};
    let ms = 0;
    let chars = 0;
    for (const e of this.events) {
      byKind[e.kind] = Math.round(((byKind[e.kind] ?? 0) + e.quantity) * 10) / 10;
      ms += e.ms;
      chars += e.chars;
    }
    return {
      calls: this.events.length,
      failed: this.events.filter((e) => !e.ok).length,
      seconds: Math.round(ms / 100) / 10,
      chars,
      capped: this.events.filter((e) => e.capped).length,
      byKind,
    };
  }

  /** Writes the collected events and empties the sink. Never throws; returns how many were stored. */
  async flush(db: Db | null | undefined, user: string, traceId: string): Promise<number> {
    if (!db || !this.events.length) return 0;
    const batch = this.events.splice(0, this.events.length).map((e) => ({
      surface: e.surface, tool: e.tool, kind: e.kind, quantity: e.quantity, permission: e.permission,
      ok: e.ok, ms: Math.max(0, Math.round(e.ms)), chars: e.chars, capped: e.capped,
    }));
    try {
      return Number(await db.rpc('aro_resource_events_add', { p_user: user, p_trace: traceId, p_events: batch })) || 0;
    } catch (err) {
      console.error('metering: write failed', err instanceof Error ? err.message : err);
      return 0;
    }
  }
}
