import 'dart:io';

import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/jobs_client.dart';
import 'package:corebridge_mobile/domain/entities/aro_job.dart';
import 'package:corebridge_mobile/presentation/widgets/server_build_card.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/data/remote/github/github_api.dart';
import 'package:corebridge_mobile/domain/entities/aro_background_task.dart';
import 'package:corebridge_mobile/domain/entities/github_repo.dart';
import 'package:corebridge_mobile/presentation/screens/background_tasks_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

// Replies exactly as integrations/github-action/lib.js renders them.
const doneReply =
    '**ARO** · ✅ Done\n\nFixed the cart badge.\n\n**Commits** (on `aro/fix`):\n- [`abc1234`](https://x/c) Fix (1 file)\n\n**Pull request:** #8\n\n<details><summary>What ARO did</summary>\n\n- Reading.\n\n</details>\n\n<sub>ARO AI · reply `@aro …` to follow up</sub>\n<!-- aro-session:11111111-1111-1111-1111-111111111111 -->';
const questionReply =
    '**ARO** · ❓ ARO has a question\n\nWhich colour should the badge be?\n\n**Which colour?**\n\n1. Blue _(recommended)_\n2. Red — brand colour\n\nReply with `@aro <your answer>` to continue.\n\n<sub>ARO AI · reply `@aro …` to follow up</sub>';

Map<String, dynamic> issue(int n, String title, {String created = '2026-12-01T10:00:00Z', String state = 'open'}) =>
    {'number': n, 'title': title, 'html_url': 'https://github.com/acme/app/issues/$n', 'created_at': created, 'state': state};
Map<String, dynamic> bot(String body, [String at = '2026-12-01T10:05:00Z']) => {
      'user': {'type': 'Bot'},
      'body': body,
      'created_at': at,
      'updated_at': at
    };
Map<String, dynamic> me(String body, String at) => {
      'user': {'type': 'User'},
      'body': body,
      'created_at': at,
      'updated_at': at
    };

class FakeGitHub extends GitHubApi {
  bool hasWorkflow = true;
  final issues = <Map<String, dynamic>>[];
  final comments = <int, List<Map<String, dynamic>>>{};
  final created = <Map<String, String>>[];
  final replies = <String>[];
  final files = <String>[];

  @override
  Future<bool> fileExists(String connection, String owner, String repo, String path) async => hasWorkflow;
  @override
  Future<void> createFile(String connection, String owner, String repo, String path, String content, String message) async {
    files.add(path);
    hasWorkflow = true;
  }

  @override
  Future<List<Map<String, dynamic>>> listIssues(String connection, String owner, String repo, {required String creator, int perPage = 50}) async =>
      List.of(issues);
  @override
  Future<List<Map<String, dynamic>>> issueComments(String connection, String owner, String repo, int number) async => comments[number] ?? [];
  @override
  Future<Map<String, dynamic>> createIssue(String connection, String owner, String repo, {required String title, required String body}) async {
    created.add({'title': title, 'body': body});
    final n = 100 + created.length;
    issues.insert(0, issue(n, title, created: DateTime.now().toUtc().toIso8601String()));
    return issues.first;
  }

  @override
  Future<void> addComment(String connection, String owner, String repo, int number, String body) async => replies.add('#$number $body');
}

/// The aro-jobs function, in memory: background builds (code.project).
class FakeJobs extends JobsClient {
  FakeJobs() : super('http://fake');
  final jobs = <Map<String, dynamic>>[];
  final submitted = <Map<String, dynamic>>[];
  final replies = <String>[];
  final requestIds = <String?>[];
  final budgets = <double?>[];
  final bases = <String?>[];
  final notes = <String>[];
  final activity = <String, List<Map<String, dynamic>>>{};

  /// The next submit is lost on the way back (the server may have started it).
  bool failNext = false;

  @override
  Future<List<AroJob>> listJobs({String? conversationId, bool activeOnly = false, int limit = 50, String? engine}) async =>
      jobs.where((j) => engine == null || j['engine'] == engine).map(AroJob.fromMap).toList();

  @override
  Future<AroPlan> submitBuild({
    required String owner,
    required String name,
    required String message,
    required String connectionId,
    bool newProject = false,
    String? baseBranch,
    String? requestId,
    double? budgetUsd,
  }) async {
    budgets.add(budgetUsd);
    bases.add(baseBranch);
    requestIds.add(requestId);
    if (failNext) {
      failNext = false;
      throw const HttpException('Connection closed');
    }
    submitted.add({'repo': '$owner/$name', 'message': message, 'connection': connectionId, 'new_project': newProject});
    final job = {'id': 'j${jobs.length + 1}', 'engine': 'code.project', 'title': '$owner/$name · $message', 'state': 'queued', 'stage': 'Queued'};
    jobs.insert(0, job);
    return AroPlan.fromMap({
      'id': 'p1',
      'title': 'Build',
      'state': 'approved',
      'jobs': [job]
    });
  }

  @override
  Future<void> noteJob(String id, String text) async => notes.add('$id $text');
  @override
  Future<void> pauseJob(String id) async => notes.add('$id (pause)');
  @override
  Future<void> acceptJob(String id) async => jobs.firstWhere((j) => j['id'] == id)['plain'] = 'done';

  @override
  Future<List<Map<String, dynamic>>> audit({String? jobId, int limit = 100}) async => activity[jobId] ?? const [];

  @override
  Future<AroJob> replyJob(String id, Map<String, dynamic> reply) async {
    replies.add('$id ${reply.entries.map((e) => '${e.key}=${e.value}').join(',')}');
    final job = jobs.firstWhere((j) => j['id'] == id)..['state'] = 'queued';
    return AroJob.fromMap(job);
  }
}

Map<String, dynamic> buildJob(String id, String state, Map<String, dynamic> output, {String? error}) => {
      'id': id,
      'engine': 'code.project',
      'title': 'acme/app · Build a shop',
      'state': state,
      'stage': 'Step 2 of 3: Product page',
      'progress': 0.4,
      'output': output,
      if (error != null) 'error_message': error,
      'created_at': '2026-12-01T10:00:00Z',
    };

const plan = {
  'goal': 'A small shop',
  'steps': [
    {'title': 'Write README.md and PLAN.md', 'status': 'done'},
    {'title': 'Product page', 'status': 'in_progress'},
    {'title': 'Checkout', 'status': 'pending'},
  ],
};

/// Lets taps, futures and sheets finish while a spinner keeps animating (pumpAndSettle would wait forever).
Future<void> settle(WidgetTester tester) async {
  for (var i = 0; i < 10; i++) {
    await tester.pump(const Duration(milliseconds: 100));
  }
}

void main() {
  test('a background build reads its live output', () {
    final b = ServerBuild.fromJob(AroJob.fromMap(buildJob('j1', 'waiting_for_user_approval', {
      'repo': 'acme/app',
      'plan': plan,
      'commits': [
        {'sha': 'abcdef1234', 'url': 'https://github.com/acme/app/commit/abcdef1', 'message': 'Add README and plan\n\nDetails'},
      ],
      'waiting': {
        'kind': 'question',
        'id': 'q1',
        'text': 'Which payment provider?',
        'options': [
          {'label': 'Stripe'},
          {'label': 'Paystack'}
        ],
        'recommended': 0
      },
    })));
    expect(b.isWaiting, isTrue);
    expect(b.label, 'Needs you');
    expect(b.stepsDone, 1);
    expect(b.commits.single.message, 'Add README and plan');
    expect(b.waiting!.options, ['Stripe', 'Paystack']);
    // A failed build says so, and nothing is waiting.
    final failed =
        ServerBuild.fromJob(AroJob.fromMap(buildJob('j2', 'failed', {'repo': 'acme/app'}, error: 'The GitHub key for this build is gone.')));
    expect((failed.label, failed.isWaiting, failed.canCancel), ('Not finished', false, false));
  });

  testWidgets("background builds on ARO's servers: start one, answer, approve", (tester) async {
    tester.view.physicalSize = const Size(900, 2600);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final jobs = FakeJobs();
    jobs.jobs.addAll([
      buildJob('j1', 'waiting_for_user_approval', {
        'repo': 'acme/app',
        'plan': plan,
        'waiting': {
          'kind': 'question',
          'id': 'q1',
          'text': 'Which payment provider?',
          'options': [
            {'label': 'Stripe'},
            {'label': 'Paystack'}
          ],
          'recommended': 0
        },
      }),
      buildJob('j2', 'waiting_for_user_approval', {
        'repo': 'acme/app',
        'waiting': {
          'kind': 'confirm',
          'id': 'c1',
          'text': 'Delete the old checkout folder',
          'details': ['checkout/old.js']
        },
      }),
      buildJob('j3', 'completed', {
        'repo': 'acme/app',
        'plan': plan,
        'report': '# Build report: acme/app\n\n**Status: finished.**',
        'summary': 'Built the shop.',
        'usage': {'calls': 12, 'input_tokens': 40000, 'output_tokens': 3000, 'cost_usd': 0.0421},
      }),
      buildJob('j4', 'running', {'repo': 'other/repo'}),
    ]);
    const repo = GitHubRepo(owner: 'acme', name: 'app', defaultBranch: 'main', isPrivate: true, canPush: true);
    await tester.pumpWidget(ProviderScope(
      overrides: [gitHubApiProvider.overrideWithValue(FakeGitHub()), jobsClientProvider.overrideWithValue(jobs)],
      child: MaterialApp(theme: AppTheme.dark(), home: const BackgroundTasksScreen(repo: repo, connectionId: 'conn-1', login: 'dev')),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Which payment provider?'), findsOneWidget);
    expect(find.text('Stripe (recommended)'), findsOneWidget);
    expect(find.text('Needs you'), findsNWidgets(2));
    expect(find.text('Done'), findsOneWidget);
    expect(find.text('Plan: 1 of 3 steps done'), findsNWidgets(2));
    expect(find.byKey(const ValueKey('build-j4')), findsNothing, reason: 'another repository is not shown');

    await tester.tap(find.text('Paystack'));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('build-approve')));
    await settle(tester);
    expect(jobs.replies, ['j1 choice=Paystack', 'j2 approve=true']);

    expect(find.text(r'Model use: 12 calls · 43k tokens · about $0.04'), findsOneWidget);
    jobs.activity['j3'] = [
      {'at': '2026-12-01T10:09:00Z', 'actor': 'aro', 'action': 'build.finished', 'target': 'acme/app'},
      {
        'at': '2026-12-01T10:08:00Z',
        'actor': 'aro',
        'action': 'github.blocked',
        'detail': {'why': 'a background build never force-pushes'}
      },
      {'at': '2026-12-01T10:01:00Z', 'actor': 'system', 'action': 'secret.stored', 'target': 'GitHub token'},
    ];
    await tester.tap(find.descendant(of: find.byKey(const ValueKey('build-j3')), matching: find.byKey(const ValueKey('build-activity'))));
    await settle(tester);
    expect(find.text('The build finished'), findsOneWidget);
    expect(find.text('ARO was stopped from doing this on GitHub: a background build never force-pushes'), findsOneWidget);
    expect(find.text('Your GitHub key was stored, encrypted for this build only'), findsOneWidget);
    await tester.tapAt(const Offset(10, 10));
    await settle(tester);

    await tester.tap(find.byKey(const ValueKey('build-report')));
    await settle(tester);
    expect(find.textContaining('Build report: acme/app'), findsOneWidget);
    await tester.tapAt(const Offset(10, 10));
    await settle(tester);

    // While a build works here, a new idea joins it, word for word, instead of starting a second one.
    expect(find.text('Add to the running build'), findsOneWidget);
    await tester.enterText(find.byKey(const ValueKey('build-task')), 'Make am green');
    await tester.tap(find.byKey(const ValueKey('build-start')));
    await settle(tester);
    expect(jobs.notes, ['j1 Make am green']);
    expect(jobs.submitted, isEmpty);

    for (final j in jobs.jobs.where((j) => j['id'] == 'j1' || j['id'] == 'j2')) {
      j['state'] = 'completed';
    }
    await tester.pump(const Duration(seconds: 10));
    await settle(tester);
    await tester.enterText(find.byKey(const ValueKey('build-task')), 'Add a wishlist');
    // The first try is lost on the way back; the retry carries the same request id, so the server starts one build.
    jobs.failNext = true;
    await tester.tap(find.byKey(const ValueKey('build-start')));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('build-start')));
    await settle(tester);
    expect(jobs.requestIds.length, 2);
    expect(jobs.requestIds[0], isNotNull);
    expect(jobs.requestIds[1], jobs.requestIds[0]);
    expect(jobs.submitted.single, {'repo': 'acme/app', 'message': 'Add a wishlist', 'connection': 'conn-1', 'new_project': false});
    expect(find.text('Add a wishlist'), findsOneWidget, reason: 'the new build is listed');
    expect(jobs.budgets.last, 1.0, reason: 'it asks at one dollar unless the user picks another limit');
    expect(find.text('Waiting its turn'), findsOneWidget);
    await tester.pumpWidget(const SizedBox()); // stop the 10-second refresh timer
  });

  testWidgets('a build shows pictures of the real product, takes words and a pause while it works, and waits for a last look', (tester) async {
    tester.view.physicalSize = const Size(420, 2400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final jobs = FakeJobs();
    jobs.jobs.add(buildJob('j1', 'running', {
      'repo': 'acme/app',
      'branch': 'aro/shop',
      'plan': plan,
      'pictures': [
        {'path': '/', 'view': 'desktop', 'url': 'https://x/1.jpg', 'commit': 'abcdef1234'},
        {'path': '/', 'view': 'phone', 'url': 'https://x/2.jpg'},
        {'path': '/bad', 'view': 'phone', 'url': 'javascript:alert(1)'},
      ],
      'notes': [
        {'text': 'Make am green', 'round': 1}
      ],
      'budget_usd': 1,
      'near_limit': true,
      'usage': {'calls': 12, 'input_tokens': 40000, 'output_tokens': 3000, 'cost_usd': 0.85},
      'brief': {
        'goal': 'Build a shop',
        'owns': "acme/app, on ARO's own branch only",
        'limits': ['Nothing goes into the main branch until you merge it.'],
        'done': ['Changed pages come with pictures of the real product.'],
      },
    })
      ..['plain'] = 'working');
    const repo = GitHubRepo(owner: 'acme', name: 'app', defaultBranch: 'main', isPrivate: true, canPush: true);
    await tester.pumpWidget(ProviderScope(
      overrides: [gitHubApiProvider.overrideWithValue(FakeGitHub()), jobsClientProvider.overrideWithValue(jobs)],
      child: MaterialApp(theme: AppTheme.dark(), home: const BackgroundTasksScreen(repo: repo, connectionId: 'conn-1', login: 'dev')),
    ));
    await settle(tester);
    expect(find.text('Working'), findsOneWidget);
    expect(find.text('Pictures of the real product, not drawings'), findsOneWidget);
    expect(find.text('Desktop · / · abcdef1'), findsOneWidget);
    expect(find.textContaining('/bad'), findsNothing, reason: 'only https pictures');
    expect(find.text('Make am green'), findsOneWidget);
    expect(find.textContaining(r'asks you at $1.00'), findsOneWidget);
    await tester.enterText(find.byKey(const ValueKey('build-note')), 'And a bigger logo');
    await tester.tap(find.byKey(const ValueKey('build-note-send')));
    await settle(tester);
    await tester.tap(find.byKey(const ValueKey('build-pause')));
    await settle(tester);
    expect(jobs.notes, ['j1 And a bigger logo', 'j1 (pause)']);
    await tester.tap(find.byKey(const ValueKey('build-brief')));
    await settle(tester);
    expect(find.text('Nothing goes into the main branch until you merge it.'), findsOneWidget);
    await tester.tapAt(const Offset(10, 10));
    await settle(tester);

    // Paused, by the build itself: one button to go on.
    final job = jobs.jobs.single;
    job['state'] = 'waiting_for_user_approval';
    job['plain'] = 'paused';
    (job['output'] as Map<String, dynamic>)['waiting'] = {'kind': 'confirm', 'id': 'paused', 'own': 'paused', 'text': 'Paused. ARO carries on from here when you say so.'};
    await tester.pump(const Duration(seconds: 10));
    await settle(tester);
    expect(find.text('Paused'), findsOneWidget);
    expect(find.byKey(const ValueKey('build-decline')), findsNothing);
    await tester.tap(find.text('Continue'));
    await settle(tester);
    expect(jobs.replies, ['j1 approve=true']);

    // Finished: the user looks first. A change goes on from its branch; "Looks good" ends it.
    job['state'] = 'completed';
    job['plain'] = 'ready';
    (job['output'] as Map<String, dynamic>).remove('waiting');
    await tester.pump(const Duration(seconds: 10));
    await settle(tester);
    expect(find.text('Ready to check'), findsOneWidget);
    await tester.enterText(find.byKey(const ValueKey('build-note')), 'Make the header smaller');
    await tester.tap(find.byKey(const ValueKey('build-note-send')));
    await settle(tester);
    expect((jobs.submitted.single['message'], jobs.bases.single), ('Make the header smaller', 'aro/shop'));
    jobs.jobs.removeAt(0);
    await tester.tap(find.byKey(const ValueKey('build-accept')));
    await settle(tester);
    expect(find.text('Done'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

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
    expect(AroBackgroundTask.fromIssue(issue(1, '[ARO] Fix it'), const [], now: now.add(const Duration(minutes: 10)))!.state,
        BackgroundTaskState.stalled);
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
      child: MaterialApp(
          theme: AppTheme.dark(), home: const BackgroundTasksScreen(repo: repo, connectionId: 'conn-1', login: 'dev', initialPlace: RunPlace.runner)),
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
      child: MaterialApp(
          theme: AppTheme.dark(), home: const BackgroundTasksScreen(repo: repo, connectionId: 'conn-1', login: 'dev', initialPlace: RunPlace.runner)),
    ));
    await tester.pumpAndSettle();
    expect(find.text('Run in background'), findsNothing);
    await tester.tap(find.text('Add the workflow for me'));
    await tester.pumpAndSettle();
    expect(gh.files, ['.github/workflows/aro.yml']);
    expect(find.text('Run in background'), findsOneWidget);
  });
}
