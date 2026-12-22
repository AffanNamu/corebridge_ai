// Workspace session state (ARO Code "Create with tools"). Like the coding agent, the app keeps it (Firestore
// agentSessions, kind "workspace") and sends it back with each request; the server also saves checkpoints.

import type { AgentMessage, ToolCall, ToolResult } from '../_shared/llm/tool_chat.ts';
import type { CloudBuild } from './cloud_blender.ts';
import { parseFormats } from '../_shared/model_files.ts';
import { animationSettings } from '../_shared/animation.ts';
import { type BrowserState, parseBrowserState } from '../_shared/browser/policy.ts';
import { type DesktopState, parseDesktopState } from '../_shared/desktop/policy.ts';

export interface WorkspaceState {
  version: 1;
  kind: 'workspace';
  sessionId: string;
  title: string;
  transcript: AgentMessage[];
  /** Tool servers the user allowed for the rest of this session ("Allow for this session"). */
  trusted: string[];
  checkpoint: number;
  /** Rounds that followed each other without a word from the user (aro-agent/big_jobs.ts). */
  autoRounds?: number;
  /** The user's last message was in Adlam: ARO's Fulfulde is sent in that script (_shared/adlam.ts). */
  adlam?: boolean;
  /** Set while a tool that changes something waits for the user's approval. */
  run?: PendingTools;
  /** Cloud Blender builds still running (collected with cloud_blender_result). */
  cloudBuilds?: CloudBuild[];
  /** The browser on the user's computer: allowed sites, the current page, forms sent (_shared/browser/policy.ts). */
  browser?: BrowserState;
  /** The desktop on the user's computer: windows and views seen, apps allowed for this chat (_shared/desktop/policy.ts). */
  desktop?: DesktopState;
}

export interface PendingTools {
  phase: 'awaiting_confirmation';
  /** The calls of the model's last turn that haven't run; the first one waits for approval. */
  calls: ToolCall[];
  /** Results of that turn's calls that already ran. */
  done: ToolResult[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const MAX_TRUSTED = 10;

export function createWorkspace(firstMessage: string): WorkspaceState {
  const title = firstMessage.replace(/\s+/g, ' ').trim().slice(0, 80) || 'Workspace';
  return { version: 1, kind: 'workspace', sessionId: crypto.randomUUID(), title, transcript: [], trusted: [], checkpoint: 0 };
}

function parseCalls(raw: unknown): ToolCall[] | null {
  if (!Array.isArray(raw) || !raw.length || raw.length > 20) return null;
  const out: ToolCall[] = [];
  for (const c of raw) {
    if (typeof c?.id !== 'string' || typeof c?.name !== 'string' || !c.args || typeof c.args !== 'object') return null;
    out.push({ id: c.id.slice(0, 200), name: c.name.slice(0, 64), args: c.args });
  }
  return out;
}

export function parseWorkspace(raw: unknown): WorkspaceState | string {
  const s = raw as WorkspaceState;
  if (!s || typeof s !== 'object' || s.version !== 1 || s.kind !== 'workspace') return 'Invalid workspace state';
  if (!Array.isArray(s.transcript)) return 'Invalid workspace state';
  let run: PendingTools | undefined;
  if (s.run) {
    const calls = parseCalls(s.run.calls);
    if (s.run.phase !== 'awaiting_confirmation' || !calls || !Array.isArray(s.run.done)) return 'Invalid workspace state';
    run = { phase: 'awaiting_confirmation', calls, done: s.run.done };
  }
  return {
    version: 1,
    kind: 'workspace',
    sessionId: typeof s.sessionId === 'string' && UUID.test(s.sessionId) ? s.sessionId : crypto.randomUUID(),
    title: typeof s.title === 'string' ? s.title.slice(0, 80) : 'Workspace',
    transcript: s.transcript,
    trusted: Array.isArray(s.trusted) ? s.trusted.filter((t) => typeof t === 'string').map((t) => t.slice(0, 60)).slice(0, MAX_TRUSTED) : [],
    checkpoint: Number.isInteger(s.checkpoint) && s.checkpoint >= 0 ? s.checkpoint : 0,
    ...(Number.isInteger(s.autoRounds) && (s.autoRounds as number) > 0 ? { autoRounds: s.autoRounds } : {}),
    ...(run ? { run } : {}),
    ...(parseBrowserState(s.browser) ? { browser: parseBrowserState(s.browser) } : {}),
    ...(parseDesktopState(s.desktop) ? { desktop: parseDesktopState(s.desktop) } : {}),
    cloudBuilds: Array.isArray(s.cloudBuilds)
      ? s.cloudBuilds.filter((b) => typeof b?.jobId === 'string' && /^blender-[0-9a-f-]{36}$/.test(String(b?.id)) && typeof b?.title === 'string')
        .slice(-10).map((b) => {
          const formats = parseFormats(b.formats);
          return {
            jobId: b.jobId.slice(0, 100), id: b.id, title: b.title.slice(0, 120), ...(formats.length ? { formats } : {}),
            ...(b.animation && typeof b.animation === 'object' ? { animation: animationSettings(b.animation) } : {}),
          };
        })
      : [],
  };
}
