import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/data/remote/github/github_api.dart';
import 'package:corebridge_mobile/domain/entities/github_repo.dart';
import 'package:corebridge_mobile/presentation/widgets/repo_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

const _created = GitHubRepo(owner: 'amina', name: 'shop', defaultBranch: 'main', isPrivate: true, canPush: true);

Future<GitHubRepo?> _open(WidgetTester tester, CreateRepo create) async {
  GitHubRepo? result;
  await tester.pumpWidget(MaterialApp(
    theme: AppTheme.dark(),
    home: Builder(
      builder: (context) => Scaffold(
        body: TextButton(
          onPressed: () async => result = await showDialog<GitHubRepo>(context: context, builder: (_) => NewRepoDialog(create: create)),
          child: const Text('open'),
        ),
      ),
    ),
  ));
  await tester.tap(find.text('open'));
  await tester.pumpAndSettle();
  return result;
}

void main() {
  test('repository names are checked before asking GitHub', () {
    expect(GitHubApi.repoNameProblem('my-new_app.v2'), isNull);
    expect(GitHubApi.repoNameProblem(''), contains('name'));
    expect(GitHubApi.repoNameProblem('my app'), contains('no spaces'));
    expect(GitHubApi.repoNameProblem('x' * 101), contains('100'));
    expect(GitHubApi.repoNameProblem('..'), contains("isn't allowed"));
  });

  testWidgets('the form creates a private repository by default and returns it', (tester) async {
    final calls = <List<Object?>>[];
    GitHubRepo? result;
    await tester.pumpWidget(MaterialApp(
      theme: AppTheme.dark(),
      home: Builder(
        builder: (context) => Scaffold(
          body: TextButton(
            onPressed: () async => result = await showDialog<GitHubRepo>(
              context: context,
              builder: (_) => NewRepoDialog(create: (name, description, isPrivate) async {
                calls.add([name, description, isPrivate]);
                return _created;
              }),
            ),
            child: const Text('open'),
          ),
        ),
      ),
    ));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.textContaining('README.md and PLAN.md'), findsOneWidget);

    await tester.enterText(find.byKey(const ValueKey('new-repo-name')), 'my app');
    await tester.tap(find.byKey(const ValueKey('new-repo-create')));
    await tester.pumpAndSettle();
    expect(find.textContaining('no spaces'), findsOneWidget);
    expect(calls, isEmpty);

    await tester.enterText(find.byKey(const ValueKey('new-repo-name')), ' shop ');
    await tester.enterText(find.byKey(const ValueKey('new-repo-description')), 'An online shop');
    await tester.tap(find.byKey(const ValueKey('new-repo-create')));
    await tester.pumpAndSettle();
    expect(calls, [
      ['shop', 'An online shop', true],
    ]);
    expect(result, _created);
  });

  testWidgets("GitHub's refusal is shown in the form", (tester) async {
    await _open(tester, (_, __, ___) async => throw const GitHubApiException(403, GitHubApi.createRepoPermissionHelp));
    await tester.enterText(find.byKey(const ValueKey('new-repo-name')), 'shop');
    await tester.tap(find.byKey(const ValueKey('new-repo-create')));
    await tester.pumpAndSettle();
    expect(find.textContaining('Administration'), findsOneWidget);
    expect(find.byType(AlertDialog), findsOneWidget);
  });
}
