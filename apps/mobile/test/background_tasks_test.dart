import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/data/remote/github/github_api.dart';
import 'package:corebridge_mobile/domain/entities/aro_background_task.dart';
import 'package:corebridge_mobile/domain/entities/github_repo.dart';
import 'package:corebridge_mobile/presentation/screens/background_tasks_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

// Replies exactly as integrations/github-action/lib.js renders them.
const doneReply = '**ARO** · ✅ Done\n\nFixed the cart badge.\n\n**Commits** (on `aro/fix`):\n- [`abc1234`](https://x/c) Fix (1 file)\n\n**Pull request:** #8\n\n<details><summary>What ARO did</summary>\n\n- Reading.\n\n</details>\n\n<sub>ARO AI · reply `@aro …` to follow up</sub>\n<!-- aro-session:11111111-1111-1111-1111-111111111111 -->';
const questionReply = '**ARO** · ❓ ARO has a question\n\nWhich colour should the badge be?\n\n**Which colour?**\n\n1. Blue _(recommended)_\n2. Red — brand colour\n\nReply with `@aro <your answer>` to continue.\n\n<sub>ARO AI · reply `@aro …` to follow up</sub>';

Map<String, dynamic> issue(int n, String title, {String created = '2026-12-01T10:00:00Z', String state = 'open'}) =>
    {'number': n, 'title': title, 'html_url': 'https://github.com/acme/app/issues/$n', 'created_at': created, 'state': state};
Map<String, dynamic> bot(String body, [String at = '2026-12-01T10:05:00Z']) => {'user': {'type': 'Bot'}, 'body': body, 'created_at': at, 'updated_at': at};
Map<String, dynamic> me(String body, String at) => {'user': {'type': 'User'}, 'body': body, 'created_at': at, 'updated_at': at};

class FakeGitHub extends GitHubApi {
  bool hasWorkflow = true;
  final issues = <Map<String, dynamic>>[];
  final comments = <int, List<Map<String, dynamic>>>{};
  final created = <Map<String, String>>[];
  final replies = <String>[];
  final files = <String>[];

  @override
  Future<bool> fileExists(String token, String owner, String repo, String path) async => hasWorkflow;
  @override
  Future<void> createFile(String token, String owner, String repo, String path, String content, String message) async {
    files.add(path);
    hasWorkflow = true;
  }

  @override
  Future<List<Map<String, dynamic>>> listIssues(String token, String owner, String repo, {required String creator, int perPage = 50}) async => List.of(issues);
  @override
  Future<List<Map<String, dynamic>>> issueComments(String token, String owner, String repo, int number) async => comments[number] ?? [];
  @override
  Future<Map<String, dynamic>> createIssue(String token, String owner, String repo, {required String title, required String body}) async {
    created.add({'title': title, 'body': body});
    final n = 100 + created.length;
    issues.insert(0, issue(n, title, created: DateTime.now().toUtc().toIso8601String()));
    return issues.first;
  }

  @override
  Future<void> addComment(String token, String owner, String repo, int number, String body) async => replies.add('#$number $body');
}

void main() {
  test('parses ARO replies: done with a pull request, and a question with options', () {
    final done = AroBackgroundTask.parseReply(doneReply);
    expect(done.state, BackgroundTaskState.done);
    expect(done.summary, 'Fixed the cart badge.');
    expect(done.pullRequest, 8);
    final q = AroBackgroundTask.parseReply(questionReply);
    expect(q.state, BackgroundTaskState.question);
    expect(q.question, 'Which colour?');
    expect(q.options, ['Blue', 'Red']);
    expect(q.summary, 'Which colour should the badge be?');
    expect(AroBackgroundTask.parseReply('**ARO** · 🛠️ Working on it…\n\n_Reading auth.ts._').state, BackgroundTaskState.working);
    expect(AroBackgroundTask.parseReply('**ARO** · 🛠️ Working on it…\n\n_Reading auth.ts._').summary, 'Reading auth.ts.');
  });

  test('task state from the issue and its comments', () {
    final now = DateTime.parse('2026-12-01T10:03:00Z');
    expect(AroBackgroundTask.fromIssue(issue(1, 'Not ours'), const []), isNull);
    expect(AroBackgroundTask.fromIssue(issue(1, '[ARO] Fix it'), const [], now: now)!.state, BackgroundTaskState.queued);
    expect(AroBackgroundTask.fromIssue(issue(1, '[ARO] Fix it'), const [], now: now.add(const Duration(minutes: 10)))!.state, BackgroundTaskState.stalled);
    final done = AroBackgroundTask.fromIssue(issue(1, '[ARO] Fix it'), [bot(doneReply)])!;
    expect((done.title, done.state, done.pullRequest), ('Fix it', BackgroundTaskState.done, 8));
    // The user answered after ARO's question: queued again.
    final answered = AroBackgroundTask.fromIssue(issue(2, '[ARO] Badge'), [bot(questionReply), me('@aro Red', '2026-12-01T10:06:00Z')])!;
    expect(answered.state, BackgroundTaskState.queued);
    final issueText = AroBackgroundTask.issueFor('Add dark mode\nto settings');
    expect(issueText.title, '[ARO] Add dark mode');
    expect(issueText.body, startsWith('@aro Add dark mode\nto settings'));
  });

  testWidgets('background tasks: start one, see states, answer a question', (tester) async {
    tester.view.physicalSize = const Size(900, 2400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final gh = FakeGitHub();
    gh.issues.addAll([issue(1, '[ARO] Fix the cart badge'), issue(2, '[ARO] Pick a badge colour'), issue(3, 'Unrelated issue')]);
    gh.comments[1] = [bot(doneReply)];
    gh.comments[2] = [bot(questionReply)];
    const repo = GitHubRepo(owner: 'acme', name: 'app', defaultBranch: 'main', isPrivate: true, canPush: true);
    await tester.pumpWidget(ProviderScope(
      overrides: [gitHubApiProvider.overrideWithValue(gh)],
      child: MaterialApp(theme: AppTheme.dark(), home: const BackgroundTasksScreen(repo: repo, token: 'ghp_x', login: 'dev')),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Fix the cart badge'), findsOneWidget);
    expect(find.text('Unrelated issue'), findsNothing);
    expect(find.text('Done'), findsOneWidget);
    expect(find.text('Pull request #8'), findsOneWidget);
    expect(find.text('Needs your answer'), findsOneWidget);
    expect(find.text('0 of 5 running'), findsOneWidget);

    await tester.tap(find.widgetWithText(ActionChip, 'Red'));
    await tester.pumpAndSettle();
    expect(gh.replies, ['#2 @aro Red']);

    await tester.enterText(find.byType(TextField).first, 'Add a dark mode toggle');
    await tester.tap(find.text('Run in background'));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(gh.created.single['title'], '[ARO] Add a dark mode toggle');
    expect(gh.created.single['body'], startsWith('@aro Add a dark mode toggle'));
    expect(find.text('Waiting for GitHub'), findsOneWidget);
    expect(find.text('1 of 5 running'), findsOneWidget);
    await tester.pumpWidget(const SizedBox()); // stop the 20-second refresh timer
  });

  testWidgets('without the workflow: offers to add it', (tester) async {
    final gh = FakeGitHub()..hasWorkflow = false;
    const repo = GitHubRepo(owner: 'acme', name: 'app', defaultBranch: 'main', isPrivate: true, canPush: true);
    await tester.pumpWidget(ProviderScope(
      overrides: [gitHubApiProvider.overrideWithValue(gh)],
      child: MaterialApp(theme: AppTheme.dark(), home: const BackgroundTasksScreen(repo: repo, token: 'ghp_x', login: 'dev')),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Run in background'), findsNothing);
    await tester.tap(find.text('Add the workflow for me'));
    await tester.pumpAndSettle();
    expect(gh.files, ['.github/workflows/aro.yml']);
    expect(find.text('Run in background'), findsOneWidget);
  });
}
