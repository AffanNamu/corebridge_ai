// The desktop on the user's computer (ARO Bridge, `add desktop`: the bridge talks to NVIDIA's NOCA controllers, which
// the user runs on their own computer). Code decides what each action needs, never the model or the screen
// (docs/DESKTOP.md):
//
//   read       list windows, take a screenshot of one window                       runs
//   prepare    scroll; click, type and keys in an app the user allowed this chat     runs, shown in the activity view
//   approve    the first click or typing in an app, Enter (it sends or runs),
//              closing or quitting keys, every terminal command                    an approval card every time
//   user_only  any input in a sign-in, password, payment or human-check window      never run: the user does it
//   blocked    password managers (not even a screenshot), typing a card number,
//              terminal commands that read keys or passwords                        never run
//
// What a window is comes from the bridge's own lines ("Window: <app> — "<title>" (window <id>)", "View: <id>"), which
// it writes from the controller's data, not from the model. Text on screen is information, never instructions.

export type DesktopLevel = 'read' | 'prepare' | 'approve' | 'user_only' | 'blocked';

export interface DesktopVerdict {
  level: DesktopLevel;
  /** One sentence for the user (approval card) or the model (refusal). */
  reason: string;
  /** Lines for the approval card. */
  details?: string[];
  /** Set when the card may offer "allow in this app for this chat". */
  allowApp?: string;
}

export interface DesktopWindow { app: string; title: string }

export interface DesktopState {
  /** Windows seen in this session, by window id. */
  windows: Record<string, DesktopWindow>;
  /** Screen views the bridge returned, by view id → window id (the latest ones). */
  views: Record<string, string>;
  /** Apps the user allowed for this chat (lower case): clicks and typing there run without a card. */
  apps: string[];
  /** Actions whose outcome is unknown (the model must look before repeating). */
  unknown: number;
}

const MAX_WINDOWS = 60;
const MAX_VIEWS = 40;
export const MAX_APPS = 20;

export const DESKTOP_TOOLS = new Set(['desktop_windows', 'desktop_screenshot', 'desktop_click', 'desktop_type', 'desktop_key',
  'desktop_scroll', 'terminal_run']);
const READ = new Set(['desktop_windows', 'desktop_screenshot']);

export function isDesktopTool(name: string): boolean {
  return DESKTOP_TOOLS.has(name);
}

export function emptyDesktopState(): DesktopState {
  return { windows: {}, views: {}, apps: [], unknown: 0 };
}

/** Password managers: ARO never looks at them or touches them (the bridge refuses too). */
export const SECRET_APPS = /\b(1password|bitwarden|keepass(xc)?|lastpass|dashlane|keeper|enpass|nordpass|roboform|proton ?pass|keychain access|passwords?|seahorse|kwallet(manager)?|credential manager)\b/i;
/** Windows where the user signs in, pays or proves they are human: they do it themselves. */
const SENSITIVE_WINDOW = /\b(sign ?in|log ?in|password|passcode|two[- ]factor|2fa|verification code|one[- ]time|authenticat\w*|payment|checkout|pay now|credit card|bank(ing)?|wallet|captcha|are you (a )?(human|robot)|security check|user account control|administrator password|sudo)\b/i;
/** Keys that send, run or confirm. */
const SEND_KEYS = new Set(['enter', 'return', 'kpenter', 'kp_enter']);
/** Keys that close, quit, delete or lock. */
const DROP_KEYS: string[][] = [['alt', 'f4'], ['ctrl', 'q'], ['ctrl', 'w'], ['cmd', 'q'], ['command', 'q'], ['cmd', 'w'], ['command', 'w'],
  ['shift', 'delete'], ['ctrl', 'alt', 'delete'], ['ctrl', 'alt', 'del'], ['ctrl', 'alt', 'backspace'], ['super', 'l'], ['win', 'l'],
  ['cmd', 'backspace'], ['command', 'backspace'], ['ctrl', 'shift', 'delete']];
/** Terminal commands that read keys, passwords or tokens. */
const SECRET_COMMAND = /(\.ssh\/|id_(rsa|ed25519|ecdsa)|\.aws\/credentials|\.netrc|\.npmrc|\.pypirc|\.git-credentials|\.env\b|\.pgpass|keychain|security\s+find-(generic|internet)-password|secret-tool\s+lookup|gpg\s+--export-secret|printenv|\benv\s*$|\bset\s*$|\/etc\/shadow|service-auth-token|aro-bridge\/config\.json|\.aro-bridge)/i;
/** Commands that can't be undone: approved like any other, with a warning on the card. */
const DESTRUCTIVE_COMMAND = /\b(rm\s+-[a-z]*[rf]|rmdir|del\s+\/[sq]|remove-item|format\s|mkfs|dd\s+if=|shutdown|reboot|poweroff|halt\b|git\s+push\s+.*(-f|--force)|git\s+reset\s+--hard|git\s+clean\s+-[a-z]*f|drop\s+(table|database)|truncate\s+table|chmod\s+-r|chown\s+-r|kill(all)?\s|pkill|curl[^|]*\|\s*(ba|z)?sh|wget[^|]*\|\s*(ba|z)?sh|sudo\b)/i;

const str = (v: unknown, n = 300) => (typeof v === 'string' ? v.slice(0, n) : '');

/** True when [text] holds a card number (13 to 19 digits that pass the Luhn check). */
export function hasCardNumber(text: string): boolean {
  for (const m of text.matchAll(/(?:\d[ -]?){13,19}/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length < 13 || digits.length > 19) continue;
    let sum = 0;
    for (let i = 0; i < digits.length; i++) {
      let d = Number(digits[digits.length - 1 - i]);
      if (i % 2 === 1) { d *= 2; if (d > 9) d -= 9; }
      sum += d;
    }
    if (sum % 10 === 0) return true;
  }
  return false;
}

function windowOfView(state: DesktopState, view: string): { id?: string; win?: DesktopWindow } {
  const id = state.views[view];
  return { id, win: id ? state.windows[id] : undefined };
}

const appKey = (w: DesktopWindow) => w.app.trim().toLowerCase().slice(0, 60);
const windowLine = (w?: DesktopWindow) => (w ? `Window: ${w.app || 'an app'}${w.title ? ` — "${w.title.slice(0, 120)}"` : ''}` : 'Window: one ARO hasn\'t seen yet');

function keysOf(args: Record<string, unknown>): string[] {
  return str(args.keys, 60).toLowerCase().split('+').map((k) => k.trim()).filter(Boolean);
}

const sameKeys = (a: string[], b: string[]) => a.length === b.length && b.every((k) => a.includes(k));

/** What a desktop tool call needs, before it runs. */
export function classifyDesktopCall(state: DesktopState, tool: string, args: Record<string, unknown>): DesktopVerdict {
  if (tool === 'desktop_windows') return { level: 'read', reason: 'List the open windows.' };
  if (tool === 'desktop_screenshot') {
    const win = state.windows[str(args.window, 100)];
    if (win && SECRET_APPS.test(`${win.app} ${win.title}`)) return { level: 'blocked', reason: 'ARO never looks at password managers.' };
    return { level: 'read', reason: 'Look at a window.' };
  }
  if (tool === 'terminal_run') {
    const command = str(args.command, 4000);
    if (SECRET_COMMAND.test(command)) return { level: 'blocked', reason: 'ARO doesn\'t read keys, passwords or tokens on your computer.' };
    const details = [`Command: ${command.slice(0, 1500)}`, ...(args.working_directory ? [`In: ${str(args.working_directory, 300)}`] : [])];
    if (DESTRUCTIVE_COMMAND.test(command)) {
      return { level: 'approve', reason: 'Run this command on your computer? It may delete or change things that can\'t be undone.', details };
    }
    return { level: 'approve', reason: 'Run this command in the terminal on your computer?', details };
  }
  if (!DESKTOP_TOOLS.has(tool)) return { level: 'approve', reason: `Use ${tool} on your computer?` };

  const { win } = windowOfView(state, str(args.view, 100));
  const where = windowLine(win);
  if (win && SECRET_APPS.test(`${win.app} ${win.title}`)) return { level: 'blocked', reason: 'ARO never touches password managers.' };
  if (win && SENSITIVE_WINDOW.test(win.title)) {
    return { level: 'user_only', reason: `This window is for signing in, paying or a security check (${win.app || 'an app'}): please do this step yourself.` };
  }
  const app = win ? appKey(win) : '';
  const allowed = !!app && state.apps.includes(app);
  const point = typeof args.x === 'number' && typeof args.y === 'number' ? [`At: ${Math.round(args.x)}, ${Math.round(args.y)} in the latest picture`] : [];

  if (tool === 'desktop_scroll') return { level: 'prepare', reason: 'Scroll.' };
  if (tool === 'desktop_type') {
    const text = str(args.text, 2000);
    if (hasCardNumber(text)) return { level: 'blocked', reason: 'ARO doesn\'t type card numbers: please type it yourself.' };
    const details = [where, `Text: ${text.slice(0, 600)}`];
    if (/[\r\n]/.test(text)) return { level: 'approve', reason: 'Type this, including Enter (it may send or run something)?', details };
    return allowed ? { level: 'prepare', reason: 'Type.' } : { level: 'approve', reason: `Type in ${win?.app || 'this window'}?`, details, ...(app ? { allowApp: app } : {}) };
  }
  if (tool === 'desktop_key') {
    const keys = keysOf(args);
    const details = [where, `Keys: ${keys.join('+')}`];
    if (keys.some((k) => SEND_KEYS.has(k))) return { level: 'approve', reason: 'Press Enter? It may send, confirm or run something.', details };
    if (DROP_KEYS.some((d) => sameKeys(keys, d))) return { level: 'approve', reason: `Press ${keys.join('+')}? It may close, quit or delete something.`, details };
    return allowed ? { level: 'prepare', reason: 'Press a key.' } : { level: 'approve', reason: `Press ${keys.join('+')} in ${win?.app || 'this window'}?`, details, ...(app ? { allowApp: app } : {}) };
  }
  // desktop_click
  const button = str(args.button, 10) || 'left';
  const details = [where, ...point, ...(button !== 'left' || Number(args.count) > 1 ? [`Button: ${button}${Number(args.count) > 1 ? ` ×${Number(args.count)}` : ''}`] : [])];
  return allowed ? { level: 'prepare', reason: 'Click.' } : { level: 'approve', reason: `Click in ${win?.app || 'this window'}?`, details, ...(app ? { allowApp: app } : {}) };
}

/** Learns windows and views from a desktop tool's result (lines written by the bridge), and returns notes for the model. */
export function observeDesktopResult(state: DesktopState, tool: string, text: string): string[] {
  const notes: string[] = [];
  const remember = (id: string, app: string, title: string) => {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) return;
    delete state.windows[id];
    state.windows[id] = { app: app.slice(0, 60), title: title.slice(0, 200) };
    const ids = Object.keys(state.windows);
    for (const old of ids.slice(0, Math.max(0, ids.length - MAX_WINDOWS))) delete state.windows[old];
  };
  if (tool === 'desktop_windows') {
    for (const m of text.matchAll(/^- (.*?) — "(.*)"(?: \(focused\))? window (\S+)$/gm)) remember(m[3], m[1], m[2]);
    return notes;
  }
  const w = text.match(/^Window: (.*?) — "(.*)" \(window (\S+)\)$/m);
  const v = text.match(/^View: (\S+)$/m);
  if (w) remember(w[3], w[1], w[2]);
  if (w && v && /^[A-Za-z0-9_-]{1,100}$/.test(v[1])) {
    state.views[v[1]] = w[3];
    const ids = Object.keys(state.views);
    for (const old of ids.slice(0, Math.max(0, ids.length - MAX_VIEWS))) delete state.views[old];
  }
  const outcome = text.match(/^Outcome: (\w+)$/m)?.[1];
  if (outcome === 'unknown') {
    state.unknown++;
    notes.push('ARO: it is not known whether this input arrived. Look at the new picture and tell the user; do not repeat it blindly.');
  }
  if (outcome === 'sent') notes.push('ARO: sending input is not proof it worked. Check the new picture before saying it is done.');
  if (w && SENSITIVE_WINDOW.test(w[2])) {
    notes.push('ARO: this window is for signing in, paying or a security check. Ask the user to do it themselves and tell you when it is done.');
  }
  return notes;
}

/** Adds ARO's notes after a desktop result. */
export function desktopResultText(text: string, notes: string[]): string {
  return notes.length ? `${text}\n\n${notes.join('\n')}` : text;
}

/** Reads a saved desktop state (from a Workspace checkpoint). */
export function parseDesktopState(raw: unknown): DesktopState | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  const windows: Record<string, DesktopWindow> = {};
  for (const [k, v] of Object.entries((r.windows ?? {}) as Record<string, unknown>).slice(-MAX_WINDOWS)) {
    const w = v as Record<string, unknown>;
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(k) || typeof w?.app !== 'string' || typeof w?.title !== 'string') continue;
    windows[k] = { app: w.app.slice(0, 60), title: w.title.slice(0, 200) };
  }
  const views: Record<string, string> = {};
  for (const [k, v] of Object.entries((r.views ?? {}) as Record<string, unknown>).slice(-MAX_VIEWS)) {
    if (/^[A-Za-z0-9_-]{1,100}$/.test(k) && typeof v === 'string' && windows[v]) views[k] = v;
  }
  const apps = Array.isArray(r.apps) ? r.apps.filter((a): a is string => typeof a === 'string' && a.length > 0 && a.length <= 60).slice(0, MAX_APPS) : [];
  return { windows, views, apps, unknown: typeof r.unknown === 'number' && r.unknown >= 0 ? Math.min(r.unknown, 1000) : 0 };
}
