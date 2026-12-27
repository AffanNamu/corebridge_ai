// Real code execution for the coding agent: commands run in an isolated
// RunPod Serverless CPU worker (infra/sandbox/handler.py) — one job per
// container, an unprivileged user, no credentials, a time limit, and the
// worker restarted after every job.
//
// Config: SANDBOX_URL (e.g. https://api.runpod.ai/v2/<endpoint-id>) and
// SANDBOX_API_KEY (falls back to ARO_MODEL_API_KEY, the RunPod key ARO uses).
// Without SANDBOX_URL the agent's sandbox tools are not offered.

import type { InstallRecord, ProvisionEntry } from './tooling/catalog.ts';
import type { Tape } from './video/tape.ts';

export interface SandboxInput {
  mode: 'repo' | 'python' | 'browser' | 'video' | 'blender' | 'join_video' | 'speech' | 'detect_voice' | 'showcase' | 'inspect' | 'clips_scan' | 'clips_cut';
  repo_url?: string;
  files?: Record<string, string | null>;
  command?: string;
  code?: string;
  toolchains?: ('node' | 'go' | 'flutter')[];
  /** Modes repo, python, browser and inspect: catalogue versions (_shared/tooling) the sandbox downloads from the
   *  vendor, checks against their SHA-256, verifies and puts first on PATH before the command runs. */
  provision?: ProvisionEntry[];
  /** Modes repo and browser: scripts false turns off npm/yarn/pnpm/bun install scripts for this job (installs only; npm
   *  test and npm run still run) and makes pip prefer wheels (docs/ARO_ENVIRONMENTS.md 2.5). Absent: as before. */
  package_policy?: { scripts: boolean };
  timeout_seconds: number;
  /** Mode repo: return the text files the command created, changed or deleted (true: any; a list: only these paths,
   *  folders or globs) as `kept`, so they can be staged. */
  keep_changes?: boolean | string[];
  /** Browser checks: build with `setup`, serve with `serve` (listening on `port`) or from `static_dir`, open `paths`. */
  setup?: string;
  serve?: string;
  static_dir?: string;
  port?: number;
  paths?: string[];
  /** Taps, typing and screenshots on a phone-size screen after opening the first page. */
  steps?: Record<string, unknown>[];
  /** Serve index.html for unknown paths (single-page apps; Flutter web builds always). */
  spa?: boolean;
  /** Videos (ARO Video 1.0): the HyperFrames composition, and one-time signed upload links for the MP4 and its poster. */
  html?: string;
  upload_url?: string;
  poster_upload_url?: string;
  /** Cloud Blender: one-time upload link for the 2x2 sheet (front, right, back, left). */
  views_upload_url?: string;
  /** Blender: extra formats (fbx, obj, stl) and a one-time upload link for each. */
  formats?: string[];
  format_upload_urls?: Record<string, string>;
  /** Blender: convert this GLB (a signed download link) instead of running a script. */
  source_url?: string;
  /** Blender animation (ARO Animation): a preview sheet (`preview`, uploaded to poster_upload_url) or frames start..end
   *  rendered with EEVEE and encoded to an MP4 segment (upload_url). */
  animation?: {
    frames: number; fps: 24 | 25 | 30; width: number; height: number; samples: number;
    preview?: boolean; start?: number; end?: number;
    /** A render chunk of a scene with physics: the preview's baked scene (signed download link), so no chunk
     *  simulates again and every chunk shows the same motion. */
    sim_url?: string;
  };
  /** Blender animation preview: one-time upload link for the baked scene (.blend) when the scene has physics. */
  sim_upload_url?: string;
  /** join_video: MP4 segments (signed download links, in order) joined without re-encoding, then compressed. */
  segment_urls?: string[];
  /** join_video: tunes the compression for the look (cartoon: flat colour and outlines; realistic: film). */
  style?: 'realistic' | 'cartoon' | 'sunset' | 'day' | 'night' | 'studio';
  /** video / join_video: the finished video as it comes back from an old video tape (_shared/video/tape.ts). */
  tape?: Tape;
  quality?: 'draft' | 'standard' | 'high';
  fps?: 24 | 25 | 30 | 60;
  /** video / join_video (ARO Voice): spoken over the video, fitted to its length, watermarked. */
  voiceover?: { text: string; voice: string; speed?: number };
  /** join_video: a song laid under the video (from music_start seconds, or its most energetic part when "auto"). */
  music_url?: string;
  music_start?: number | 'auto';
  /** showcase (ARO showcase films): the GLB (signed link) or one of ARO's own vehicles (`library`), the film's settings,
   *  frames frame_start..frame_end (a chunk), `probe` to only find the wheels, and links for the rigged GLB and poster. */
  glb_url?: string;
  library?: string;
  probe?: boolean;
  rig_upload_url?: string;
  frame_start?: number;
  frame_end?: number;
  chunked?: boolean;
  motion?: 'auto' | 'drive' | 'turntable';
  camera?: 'track' | 'side' | 'chase' | 'cuts';
  /** showcase: an open road or a downtown avenue of towers; seconds a shot lasts with camera "cuts". */
  scene?: 'road' | 'city';
  shot_seconds?: number;
  width?: number;
  height?: number;
  seconds?: number;
  motion_blur?: number;
  paint?: string;
  speed_mps?: number;
  title?: string;
  subtitle?: string;
  ai_generated?: boolean;
  /** speech (ARO Voice): the words, a Kokoro voice id and the pace (0.7..1.3); the .m4a goes to upload_url. */
  text?: string;
  voice?: string;
  speed?: number;
  /** ARO Clips: scan the window start..start+seconds of the video at source_url, or cut start..end into a vertical
   *  short using the scans' shot changes (`cuts`), faces and words (all with times from the start of the source). */
  start?: number;
  end?: number;
  language?: string;
  cuts?: number[];
  faces?: ClipFaces;
  words?: ClipWord[];
  captions?: boolean;
  poster_at?: number;
}

/** A word heard in the video: text, start and end in seconds, and Whisper's confidence (0..1). */
export type ClipWord = [string, number, number, number?];
/** Faces seen at a moment (seconds): up to 3, biggest first, each [centre x, centre y, width, score] as parts of the frame. */
export type ClipFaces = [number, [number, number, number, number][]][];

/** clips_scan: what one window of the video holds. */
export interface ClipScan {
  start: number;
  end: number;
  language: string | null;
  language_probability: number | null;
  words: ClipWord[];
  segments: [number, number, string][];
  cuts: number[];
  faces: ClipFaces;
  /** Loudness of each second of the window (dBFS). */
  loudness: number[];
  source: { seconds: number; width: number; height: number; fps: number; audio: boolean };
}

/** ARO Voice's watermark check: the detector's confidence (0..1) and how many of the 16 bits read back as ARO's. */
export interface WatermarkCheck {
  score: number;
  bits_matched?: number;
  aro: boolean;
  seconds: number;
}

/** What was spoken (speech, and a voice-over on a video). `error` instead when a voice-over could not be added. */
export interface SpeechFacts {
  voice?: string;
  seconds?: number;
  speed?: number;
  sentences?: number;
  /** Sentences left out because the speech was longer than the video, even read faster. */
  dropped_sentences?: number;
  cut?: boolean;
  synth_seconds?: number;
  watermarked?: boolean;
  error?: string;
}

/** Every finished video (modes video and join_video) is compressed before upload: re-encoded with x264 (slow preset)
 *  and kept only if it is smaller AND looks the same as the original (SSIM >= 0.985); otherwise the original stays. */
export interface VideoCompression {
  original_bytes: number;
  bytes: number;
  compressed: boolean;
  crf?: number;
  ssim?: number;
  /** Why the original was kept: not enough time left, the encoder failed, or it is an old tape (grain is encoded once). */
  skipped?: 'time' | 'encoder' | 'tape';
  /** The SSIM of a smaller encode that did not look close enough (a better one was tried next). */
  ssim_rejected?: number;
}

/** ARO Sound: what was mixed under a video (music bed, effects, the voice), at what loudness. */
export interface SoundFacts {
  seconds?: number;
  music?: string;
  effects?: number;
  voice?: boolean;
  ducking_db?: number;
  lufs?: number;
  true_peak?: number;
  /** ARO's voice watermark, checked in the final mix. */
  watermark?: { aro: boolean; score: number };
  error?: string;
}

/** The frame check before a video render: problems found, fixes made, what is left; scenes that looked empty after. */
export interface FrameCheck {
  scenes?: number;
  captions?: number;
  found?: number;
  fixes?: number;
  passes?: number;
  left?: { beat: number; kind: 'outside' | 'overlap' | 'caption' | 'blank' }[];
  blank?: number[];
  error?: string;
}

export interface KeptChanges {
  changes: Record<string, string | null>;
  skipped: { path: string; reason: string }[];
  /** Changed files the keep list didn't name (up to 50), and how many there were. */
  outside: string[];
  outside_count: number;
  note?: string;
}

/** Mode inspect: what the sandbox machine is and which tool versions it has. */
export interface SandboxEnvironment {
  os: string;
  kernel?: string;
  arch: string;
  cpus: number;
  memory_mb: number;
  disk_free_mb: number;
  gpu: string | null;
  /** Tool name → the first line of its version output. */
  tools: Record<string, string>;
  missing: string[];
  browser?: boolean;
  place: 'sandbox';
}

export interface SandboxResult {
  exit_code: number;
  timed_out: boolean;
  output: string;
  duration_ms: number;
  setup?: string;
  /** Every tool the job installed or found (provision, and the built-in toolchains): source, checksum, check. */
  installs?: InstallRecord[];
  /** Mode inspect. */
  environment?: SandboxEnvironment;
  /** keep_changes: the files the command changed (null = deleted), what was left out and why. */
  kept?: KeptChanges;
  /** Browser checks: page screenshots (JPEG, base64); stored by aro-agent, never shown to the model. */
  screenshots?: { path: string; view: string; jpeg: string }[];
  /** Videos: what was rendered and uploaded. */
  video?: {
    seconds: number; width: number; height: number; bytes: number; fps: number; poster: boolean; fonts?: string[];
    compression?: VideoCompression; voiceover?: SpeechFacts;
    music?: { start?: number; seconds?: number; error?: string };
    sound?: SoundFacts; captions?: { lines: number }; frames?: FrameCheck;
    /** The old-tape look that was given, or why it was not. An older sandbox says nothing. */
    tape?: { look?: string; frames?: number; seconds?: number; error?: string };
  };
  /** speech: the audio made (always watermarked; the check ran on the finished file). */
  speech?: SpeechFacts & { bytes: number; watermark: WatermarkCheck };
  /** detect_voice: whether ARO's watermark is in the file. */
  watermark?: WatermarkCheck;
  /** Blender animation: a preview's facts, or the frames a segment holds (`first`..`last`). */
  animation?: {
    frames: number; fps: number; width: number; height: number; moving?: boolean; camera?: boolean; preview?: boolean; objects?: number;
    preview_frames?: number[]; first?: number; last?: number; bytes?: number; seconds_per_frame?: number; version?: string;
    /** Physics: whether the scene simulates, how long the bake took, and whether the baked scene was stored for the
     *  chunks (sim_file) or each chunk had to simulate again (sim_from_preview false). */
    physics?: boolean; simulation_seconds?: number; sim_file?: boolean; sim_bytes?: number; sim_from_preview?: boolean;
  };
  /** showcase: the wheels found (the rig), what was assumed, and the frames this chunk holds ([first, end)). */
  showcase?: {
    rigged: boolean; motion: 'drive' | 'turntable'; wheels: { name: string; axle: string; side: string; steering: boolean; radius: number; width: number }[];
    assumptions: string[]; notes: string[]; not_wheels?: { piece: string; reason: string }[]; size_m?: number[]; credit?: string;
    poster: boolean; rig: boolean; frames?: number | [number, number]; total_frames?: number; bytes?: number;
    video?: { seconds: number; width: number; height: number }; seconds_taken: number;
  };
  /** clips_scan: the window's words, shots, faces and loudness. */
  scan?: ClipScan;
  /** clips_cut: the short made and uploaded. */
  clip?: {
    seconds: number; width: number; height: number; bytes: number; poster: boolean; captions: boolean; caption_lines: number;
    shots: { from: number; to: number; mode: 'crop' | 'fit'; x: number }[];
    sound: { lufs?: number; true_peak?: number; silent?: boolean; error?: string } | null;
  };
  /** Cloud Blender: what was built and uploaded (GLB, and a PNG preview when `poster`). */
  blender?: {
    objects: number; vertices: number; faces: number; size_m?: number[]; bytes: number; poster: boolean; views?: boolean; version: string;
    /** Bytes of each extra format delivered (fbx, obj, stl). */
    files?: Record<string, number>;
  };
}

export type SandboxOutcome =
  | { state: 'done'; result: SandboxResult; jobId: string }
  /** Still going: `queued` while it waits for a worker; `stage` is what the worker reported last (e.g. "rendering"). */
  | { state: 'running'; jobId: string; queued?: boolean; stage?: string };

export interface SandboxDeps {
  env: (name: string) => string | undefined;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export class SandboxError extends Error {}

const TERMINAL_FAIL = new Set(['FAILED', 'CANCELLED', 'TIMED_OUT']);
const JOB_ID = /^[A-Za-z0-9-]{8,80}$/;

/** Code execution is available: the serverless sandbox, the persistent workspace, or both. */
export function sandboxConfigured(env: (name: string) => string | undefined): boolean {
  return !!env('SANDBOX_URL')?.trim() || workspaceConfigured(env);
}

/**
 * Persistent workspace (phase C, infra/workspace/server.py): one always-on
 * machine that keeps each session's checkout, so commands start instantly and
 * installs survive. WORKSPACE_URL + WORKSPACE_TOKEN (a Supabase secret).
 */
export function workspaceConfigured(env: (name: string) => string | undefined): boolean {
  return !!env('WORKSPACE_URL')?.trim() && !!env('WORKSPACE_TOKEN')?.trim();
}

export interface WorkspaceRun {
  session: string;
  repo_url: string;
  ref_key: string;
  files: Record<string, string | null>;
  command: string;
  toolchains: ('node' | 'go')[];
  timeout_seconds: number;
}

/** Runs one command in the session's persistent checkout (synchronous, bounded by waitMs). */
export async function runWorkspace(input: WorkspaceRun, deps: SandboxDeps, waitMs: number): Promise<SandboxOutcome> {
  const base = deps.env('WORKSPACE_URL')!.trim().replace(/\/+$/, '');
  const timeout = Math.max(10, Math.min(input.timeout_seconds, Math.floor(waitMs / 1000) - 5, 300));
  let res: Response;
  try {
    res = await (deps.fetchImpl ?? fetch)(`${base}/run`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${deps.env('WORKSPACE_TOKEN')!.trim()}` },
      body: JSON.stringify({ ...input, timeout_seconds: timeout }),
      signal: AbortSignal.timeout((timeout + 60) * 1000),
    });
  } catch (err) {
    throw new SandboxError(`The workspace didn't answer: ${err instanceof Error ? err.message : err}`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new SandboxError(`The workspace refused the command (${res.status}): ${String(data.error ?? '').slice(0, 300)}`);
  return { state: 'done', jobId: 'workspace', result: data as SandboxResult };
}

/**
 * The machine with the circuit board tools (infra/board/image, docs/BOARDS.md): another endpoint with the same handler, so it is
 * the sandbox with another address. Without BOARD_SANDBOX_URL there are no boards.
 */
export function boardsFrom(env: (name: string) => string | undefined, fetchImpl?: typeof fetch): SandboxDeps | undefined {
  const url = env('BOARD_SANDBOX_URL')?.trim();
  if (!url) return undefined;
  return { env: (n) => (n === 'SANDBOX_URL' ? url : n === 'SANDBOX_API_KEY' ? env('BOARD_SANDBOX_API_KEY') ?? env(n) : n.startsWith('WORKSPACE_') ? undefined : env(n)), fetchImpl };
}

function config(deps: SandboxDeps) {
  const base = deps.env('SANDBOX_URL')?.trim().replace(/\/+$/, '');
  if (!base) throw new SandboxError('Code execution is not set up on this server.');
  const key = deps.env('SANDBOX_API_KEY')?.trim() || deps.env('ARO_MODEL_API_KEY')?.trim() || '';
  return { base, headers: { 'content-type': 'application/json', Authorization: `Bearer ${key}` } };
}

export function isJobId(id: unknown): id is string {
  return typeof id === 'string' && JOB_ID.test(id);
}

async function poll(jobId: string, deps: SandboxDeps, waitMs: number): Promise<SandboxOutcome> {
  const { base, headers } = config(deps);
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  const until = now() + Math.max(0, waitMs);
  for (;;) {
    const res = await (deps.fetchImpl ?? fetch)(`${base}/status/${jobId}`, { headers, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new SandboxError(`The sandbox didn't answer (${res.status}).`);
    const data = await res.json();
    if (data.status === 'COMPLETED') {
      const out = data.output ?? {};
      if (out.error) throw new SandboxError(String(out.error).slice(0, 500));
      return { state: 'done', jobId, result: out as SandboxResult };
    }
    if (TERMINAL_FAIL.has(data.status)) {
      throw new SandboxError(`The sandbox job ${String(data.status).toLowerCase().replace('_', ' ')}${data.error ? `: ${String(data.error).slice(0, 300)}` : ''}.`);
    }
    if (now() >= until) {
      const stage = typeof data.output?.stage === 'string' ? data.output.stage.slice(0, 40) : undefined;
      return { state: 'running', jobId, queued: data.status === 'IN_QUEUE', ...(stage ? { stage } : {}) };
    }
    await sleep(Math.min(2_000, Math.max(250, until - now())));
  }
}

/** Submits a job and waits up to `waitMs` for it (then returns its id so it can be collected later). */
export async function runSandbox(input: SandboxInput, deps: SandboxDeps, waitMs: number): Promise<SandboxOutcome> {
  const { base, headers } = config(deps);
  const res = await (deps.fetchImpl ?? fetch)(`${base}/run`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ input, policy: { executionTimeout: (input.timeout_seconds + 240) * 1000, ttl: 3_600_000 } }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new SandboxError(`The sandbox couldn't start the job (${res.status}).`);
  const { id } = await res.json();
  if (!isJobId(id)) throw new SandboxError('The sandbox returned no job id.');
  return await poll(id, deps, waitMs);
}

export async function sandboxResult(jobId: string, deps: SandboxDeps, waitMs: number): Promise<SandboxOutcome> {
  return await poll(jobId, deps, waitMs);
}

export function formatResult(result: SandboxResult, what: string): string {
  const secs = (result.duration_ms / 1000).toFixed(1);
  const head = result.timed_out
    ? `${what} timed out after ${secs}s and was stopped.`
    : `${what} finished with exit code ${result.exit_code} in ${secs}s${result.exit_code === 0 ? ' (success)' : ' (failed)'}.`;
  const failed = (result.installs ?? []).filter((i) => i.status === 'failed');
  const notInstalled = failed.length
    ? `\nNot installed: ${failed.map((i) => `${i.id} ${i.version} (${i.error ?? 'failed'})`).join('; ')}.`
    : '';
  return `${head}${result.setup ? ` Installed: ${result.setup}.` : ''}${notInstalled}\n--- output ---\n${result.output || '(no output)'}`;
}

/** Which toolchains a shell command needs beyond the image's Python, git and C compiler. */
export function toolchainsFor(command: string): ('node' | 'go')[] {
  const out: ('node' | 'go')[] = [];
  if (/\b(npm|npx|node|yarn|pnpm|corepack|tsc|jest|vitest|eslint)\b/.test(command)) out.push('node');
  if (/(^|[\s;&|(])go\s+(test|build|run|vet|mod)\b/.test(command)) out.push('go');
  return out;
}
