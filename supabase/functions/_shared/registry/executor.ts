// One tool executor (docs/ARO_SKILLS_PLATFORM.md section 3.4). ARO Code and Workspace run every tool call through
// runTool, which:
//   1. looks the tool up in the registry and refuses it if it is switched off or not for this surface;
//   2. runs it (the caller's own code: approvals, schema checks and the ARO Connect firewall stay where they are);
//   3. turns a thrown error into an error result the model can read;
//   4. caps the result's size;
//   5. reports the call to the meter (tool, class, time, size, ok), the hook usage metering builds on.
// Tool names and behaviour are unchanged: a tool that ran before runs the same way now.

import type { ToolCall, ToolResult } from '../llm/tool_chat.ts';
import type { OpClass } from '../connect/classes.ts';
import { manifestForTool } from './index.ts';
import type { SkillEnvironment, SkillSurface } from './manifest.ts';

export interface ToolMeterEvent {
  surface: SkillSurface;
  tool: string;
  permission: OpClass;
  environment: SkillEnvironment;
  ok: boolean;
  ms: number;
  /** Characters returned to the model (after the cap). */
  chars: number;
  /** The result was cut to fit the cap. */
  capped: boolean;
}

export interface ToolRunContext {
  surface: SkillSurface;
  /** Receives one event per call that ran. A failing meter never fails the call. */
  meter?: (event: ToolMeterEvent) => void;
  /** Longest result returned to the model, in characters (default: no cap, as before). */
  maxChars?: number;
  /** The call is to a connected tool (MCP server, API, the user's computer), with the class ARO Connect gave it. */
  connected?: { cls?: OpClass };
  now?: () => number;
}

export const toolRefusal = (call: ToolCall, why: string): ToolResult => ({ id: call.id, name: call.name, content: why, isError: true });

export async function runTool(ctx: ToolRunContext, call: ToolCall, run: () => Promise<ToolResult>): Promise<ToolResult> {
  const entry = manifestForTool(call.name, ctx.connected?.cls, !!ctx.connected);
  if (entry.status === 'off') return toolRefusal(call, `${entry.title} is switched off right now.`);
  if (!entry.surfaces.includes(ctx.surface)) return toolRefusal(call, `${call.name} is not available here.`);
  const now = ctx.now ?? Date.now;
  const started = now();
  let result: ToolResult;
  try {
    result = await run();
  } catch (err) {
    result = toolRefusal(call, err instanceof Error ? err.message : String(err));
  }
  let capped = false;
  if (ctx.maxChars !== undefined && result.content.length > ctx.maxChars) {
    const keep = Math.max(ctx.maxChars - 80, 0);
    result = { ...result, content: `${result.content.slice(0, keep)}\n…(cut: ${result.content.length - keep} more characters not shown)` };
    capped = true;
  }
  try {
    ctx.meter?.({
      surface: ctx.surface, tool: call.name, permission: entry.permission, environment: entry.environment,
      ok: !result.isError, ms: Math.max(now() - started, 0), chars: result.content.length, capped,
    });
  } catch (err) {
    console.warn('tool meter failed', err instanceof Error ? err.message : err);
  }
  return result;
}
