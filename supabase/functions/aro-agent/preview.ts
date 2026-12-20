// Screenshots in ARO Code. check_in_browser photographs websites and Flutter apps; it can't run a Unity game, a native
// Android or iOS app, or a desktop program. When the user asks for screenshots and the model answers "I can't take
// screenshots" (small models do this instead of calling the tool), the run is sent back once with what is true for
// this repository: take them with check_in_browser, or say exactly why this kind of project can't be opened.

import { FOLLOW_THROUGH_PREFIX } from '../_shared/progress_notes.ts';

export type ProjectKind = 'web' | 'flutter' | 'unity' | 'godot' | 'unreal' | 'android' | 'ios' | 'other';

/** The user is asking to see the app: screenshots, pictures of the screens, what it looks like. */
export function wantsScreenshots(text: string): boolean {
  return /\b(take|send|show|give|share|capture|grab|get|make|attach|post|provide|need|want)\b[^.?!\n]{0,40}\bscreen ?(shots?|caps?|grabs?)\b/i.test(text) ||
    /\bscreen ?(shots?|caps?)\s+(of|from)\b|\bsnap ?shots? of\b|\b(photo|picture|image)s? of (the|my|your|each|every|all) (app|site|website|page|screen|game|ui)/i.test(text) ||
    /\bshow me (what|how) (it|the app|the site|the website|the page|the game|the ui|this) looks\b/i.test(text);
}

/** The reply says screenshots (or looking at the app) are impossible. */
export function refusesScreenshots(text: string): boolean {
  return /\b(can(?:no|['’])t|cannot|unable to|not able to|don['’]t have (the )?(ability|access))\b[^.!?\n]{0,80}\b(screen ?shots?|screen ?caps?|take (a |any )?(photos?|pictures?|images?)|see (the|your) (app|screen|ui|game))/i.test(text) ||
    /\b(can(?:no|['’])t|cannot)\b[^.!?\n]{0,40}\binteract with external systems\b/i.test(text);
}

/** What kind of project the repository holds, from its file paths. */
export function projectKind(paths: string[]): ProjectKind {
  const has = (re: RegExp) => paths.some((p) => re.test(p));
  if (has(/(^|\/)ProjectSettings\/ProjectVersion\.txt$/) || has(/\.unity$/)) return 'unity';
  if (has(/(^|\/)project\.godot$/)) return 'godot';
  if (has(/\.uproject$/)) return 'unreal';
  if (has(/(^|\/)pubspec\.yaml$/)) return 'flutter';
  if (has(/(^|\/)package\.json$/) || has(/(^|\/)index\.html?$/)) return 'web';
  if (has(/(^|\/)AndroidManifest\.xml$/) || has(/(^|\/)build\.gradle(\.kts)?$/)) return 'android';
  if (has(/\.xcodeproj\//) || has(/(^|\/)Package\.swift$/)) return 'ios';
  return 'other';
}

const KIND_NAMES: Record<ProjectKind, string> = {
  web: 'a website', flutter: 'a Flutter app', unity: 'a Unity game', godot: 'a Godot game', unreal: 'an Unreal Engine game',
  android: 'a native Android app', ios: 'an iOS (Xcode) app', other: 'not a website or a Flutter app',
};

/** The note that sends the run back, for this repository. */
export function screenshotNote(kind: ProjectKind, sandbox: boolean): string {
  const head = `${FOLLOW_THROUGH_PREFIX} the user asked for screenshots and your reply said you can't take them.]`;
  if (!sandbox && (kind === 'web' || kind === 'flutter')) {
    return `${head} ARO's sandbox isn't switched on for this account, so check_in_browser isn't available in this run. Tell the user ` +
      'that plainly, in one sentence; don\'t say you can\'t take screenshots in general. Then answer the rest of their request.';
  }
  if (kind === 'web' || kind === 'flutter') {
    return `${head} You can: this repository is ${KIND_NAMES[kind]}. Call check_in_browser now, with steps that open each ` +
      'screen the user asked about and take a screenshot of it (e.g. [{"screenshot":"home"},{"tap":"Settings"},{"screenshot":"settings"}]). ' +
      'The screenshots are shown to the user. Then describe what they show and fix any PROBLEM it reports.';
  }
  const unity = kind === 'unity'
    ? 'Unity scenes need the Unity editor to build and run, and the sandbox doesn\'t have it. '
    : kind === 'android' || kind === 'ios'
      ? 'Native mobile apps need an emulator or a device, and the sandbox has neither. '
      : '';
  return `${head} This repository is ${KIND_NAMES[kind]}, and check_in_browser only opens websites and Flutter apps (built for ` +
    `the web), so it can't photograph this project. ${unity}Tell the user exactly that, in one or two sentences, instead of saying ` +
    'you can\'t take screenshots at all. Don\'t claim you scanned files you didn\'t open. Then offer what you can do: describe the ' +
    'screens and their parts from the code and scene files you read, and look at screenshots the user attaches (that needs a ' +
    'model that can see pictures).';
}

/** Sends the run back once when the model refuses screenshots the user asked for. */
export class ScreenshotGuard {
  private used = false;

  /** Call once per model reply. paths() is only read when the guard fires. */
  async check(request: string, text: string, toolCalls: number, sandbox: boolean, paths: () => Promise<string[]>): Promise<string | null> {
    if (this.used || toolCalls > 0 || !wantsScreenshots(request) || !refusesScreenshots(text)) return null;
    this.used = true;
    let kind: ProjectKind = 'other';
    try {
      kind = projectKind(await paths());
    } catch {
      // Without the file list, say what the tool covers and let the model check the repository.
    }
    return screenshotNote(kind, sandbox);
  }
}
