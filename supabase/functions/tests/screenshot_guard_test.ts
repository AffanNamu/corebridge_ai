// ARO Code and screenshots: "I can't take screenshots" is sent back once with what is true for the repository.

import { assert, assertEquals, assertStringIncludes } from 'jsr:@std/assert@1';
import { handleRequest } from '../aro-agent/handler.ts';
import { projectKind, refusesScreenshots, ScreenshotGuard, screenshotNote, wantsScreenshots } from '../aro-agent/preview.ts';
import { isAroNote } from '../_shared/progress_notes.ts';
import { base, events, fakeRepo, githubFetch, request, scriptedModel, verify } from './agent_harness.ts';
import { testDb } from './pg.ts';

const REFUSAL = "I can't take screenshots or interact with external systems, but I can describe what I've done.";

Deno.test('requests for screenshots and refusals are recognised', () => {
  for (const t of ['take screenshots of what you have done', 'Send me a screenshot of the home screen', 'show me what the app looks like',
    'pictures of the app please']) assert(wantsScreenshots(t), t);
  for (const t of ['fix the login crash', 'the screen goes black after login', 'explain the screenshot code']) assert(!wantsScreenshots(t), t);
  for (const t of [REFUSAL, "Sorry, I'm unable to take a screenshot of the game.", 'I cannot see your app or its screens.', 'I can’t take screenshots.'])
    assert(refusesScreenshots(t), t);
  for (const t of ['Here are the screenshots of the home and settings screens.', 'I took two screenshots; the menu overflows on a phone.'])
    assert(!refusesScreenshots(t), t);
});

Deno.test('the project kind comes from the repository files', () => {
  assertEquals(projectKind(['Assets/Scenes/GameScene.unity', 'ProjectSettings/ProjectVersion.txt', 'Scripts/Core/GameManager.cs']), 'unity');
  assertEquals(projectKind(['pubspec.yaml', 'lib/main.dart']), 'flutter');
  assertEquals(projectKind(['package.json', 'src/app/page.tsx']), 'web');
  assertEquals(projectKind(['site/index.html']), 'web');
  assertEquals(projectKind(['project.godot']), 'godot');
  assertEquals(projectKind(['app/build.gradle', 'app/src/main/AndroidManifest.xml']), 'android');
  assertEquals(projectKind(['App.xcodeproj/project.pbxproj']), 'ios');
  assertEquals(projectKind(['main.py']), 'other');
  // A Flutter app also has Android and iOS folders: Flutter wins.
  assertEquals(projectKind(['pubspec.yaml', 'android/app/build.gradle', 'ios/Runner.xcodeproj/project.pbxproj']), 'flutter');
});

Deno.test('the note says what is true: take them, or why this project cannot be opened', () => {
  const web = screenshotNote('web', true);
  assert(isAroNote(web));
  assertStringIncludes(web, 'Call check_in_browser now');
  const unity = screenshotNote('unity', true);
  assertStringIncludes(unity, 'a Unity game');
  assertStringIncludes(unity, 'Unity editor');
  assertStringIncludes(unity, "Don't claim you scanned files you didn't open");
  assert(!unity.includes('Call check_in_browser now'));
  assertStringIncludes(screenshotNote('flutter', false), "sandbox isn't switched on");
  assertStringIncludes(screenshotNote('unity', false), 'Unity editor'); // the real reason, whether or not the sandbox is on
});

Deno.test('the guard fires once, only for a refusal to a screenshot request, and reads the files only then', async () => {
  let reads = 0;
  const paths = () => { reads++; return Promise.resolve(['pubspec.yaml']); };
  const g = new ScreenshotGuard();
  assertEquals(await g.check('fix the crash', REFUSAL, 0, true, paths), null);
  assertEquals(await g.check('take screenshots', 'Here they are.', 0, true, paths), null);
  assertEquals(await g.check('take screenshots', REFUSAL, 1, true, paths), null); // it called a tool
  assertEquals(reads, 0);
  assertStringIncludes((await g.check('take screenshots', REFUSAL, 0, true, paths))!, 'a Flutter app');
  assertEquals(await g.check('take screenshots', REFUSAL, 0, true, paths), null); // only once per run
  assertEquals(reads, 1);
});

Deno.test('in a run on a Unity repository, the refusal is sent back and the model is told why', async () => {
  const db = await testDb();
  const repo = fakeRepo({ 'ProjectSettings/ProjectVersion.txt': 'm_EditorVersion: 2022.3.0f1\n', 'Assets/Scenes/GameScene.unity': 'x\n', 'Scripts/Core/GameManager.cs': 'class GameManager {}\n' });
  const model = scriptedModel([
    { text: REFUSAL },
    { text: 'This is a Unity game, and my browser check only opens websites and Flutter apps, so I can\'t photograph it.' },
  ]);
  const out = await events(await handleRequest(request({ ...base, message: 'take screenshots of what you have done' }), { verify, db, fetchImpl: githubFetch(repo, model.handler) }));
  assert(out.some((e) => e.type === 'status' && e.text === 'Continuing…'));
  const note = JSON.stringify(model.seen[1].messages.filter((m: any) => m.role === 'user').at(-1).content);
  assertStringIncludes(note, 'a Unity game');
  assertStringIncludes(note, 'Unity editor');
  assertStringIncludes(out.filter((e) => e.type === 'text').at(-1).text, 'Unity game');
  assertEquals(out.at(-1), { type: 'done', status: 'completed' });
});
