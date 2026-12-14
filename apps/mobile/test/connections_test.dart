import 'package:corebridge_mobile/domain/entities/agent_session.dart';
import 'package:corebridge_mobile/domain/entities/aro_connection.dart';
import 'package:corebridge_mobile/domain/entities/github_repo.dart';
import 'package:corebridge_mobile/core/network/connect_client.dart';
import 'package:corebridge_mobile/presentation/widgets/service_connections.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('a connection from the server never carries a key', () {
    final c = AroConnection.fromMap({
      'id': '11111111-1111-1111-1111-111111111111',
      'provider': 'github',
      'kind': 'source',
      'host': 'github.com',
      'login': 'dev',
      'scopes': ['repo'],
      'status': 'needs_reauth',
    });
    expect(c.login, 'dev');
    expect(c.scopes, ['repo']);
    expect(c.needsReauth, isTrue);
  });

  test('capabilities: yes, no with a fix, unknown', () {
    final caps = capabilitiesFrom({
      'commit.push': {'status': 'no', 'reason': 'the repository is archived', 'fix': 'Unarchive it on GitHub.'},
      'ci.read': {'status': 'unknown'},
      'repo.read': {'status': 'yes'},
      'bad': 'x',
    });
    expect(caps.keys, ['commit.push', 'ci.read', 'repo.read']);
    expect(caps['commit.push']!.fix, 'Unarchive it on GitHub.');
    expect(capabilityLabels['change_request.open'], 'Open pull requests');
    expect(capabilitiesFrom(null), isEmpty);
  });

  test('platforms: available and planned', () {
    final gh = PlatformInfo.fromMap({
      'id': 'github',
      'label': 'GitHub',
      'kind': 'source',
      'status': 'available',
      'phase': 0,
      'tokenHelp': {'url': 'https://github.com/settings/personal-access-tokens/new'}
    });
    final render = PlatformInfo.fromMap({'id': 'render', 'label': 'Render', 'kind': 'deploy', 'status': 'planned', 'phase': 2});
    expect(gh.available, isTrue);
    expect(gh.tokenHelpUrl, contains('github.com'));
    expect(render.available, isFalse);
    expect(render.phase, 2);
  });

  test('a GitLab project from aro-connect: nested group, its own words', () {
    final r = GitHubRepo.fromConnect({
      'provider': 'gitlab',
      'host': 'gitlab.example.com',
      'owner': 'acme/web',
      'name': 'app',
      'defaultBranch': 'develop',
      'private': true,
      'canPush': true,
    }, connectionId: 'c1');
    expect(r.fullName, 'acme/web/app');
    expect(r.isGitHub, isFalse);
    expect(r.platform, 'GitLab (gitlab.example.com)');
    expect(r.changeRequestWord, 'merge request');
    expect(r.webUrl, 'https://gitlab.example.com/acme/web/app');
    expect(r.connectionId, 'c1');
    const gh = GitHubRepo(owner: 'acme', name: 'app', defaultBranch: 'main', isPrivate: false, canPush: true);
    expect(gh.platform, 'GitHub');
    expect(gh.changeRequestWord, 'pull request');
    expect(gh == r, isFalse);
  });

  test('a Bitbucket repository from aro-connect: a workspace, pull requests', () {
    final r = GitHubRepo.fromConnect(const {
      'provider': 'bitbucket',
      'host': 'bitbucket.org',
      'owner': 'acme',
      'name': 'web',
      'defaultBranch': 'main',
      'private': true,
      'canPush': true,
    }, connectionId: 'c2');
    expect(r.isGitHub, isFalse);
    expect(r.platform, 'Bitbucket');
    expect(r.changeRequestWord, 'pull request');
    expect(r.webUrl, 'https://bitbucket.org/acme/web');
  });

  test('a saved session remembers its code host; older sessions are GitHub', () {
    final now = DateTime(2026, 12, 1);
    final s = AgentSession(
      id: 's1',
      ownerId: 'u1',
      provider: 'gitlab',
      host: 'gitlab.com',
      repoOwner: 'acme/web',
      repoName: 'app',
      title: 'Task',
      baseBranch: 'main',
      pushMode: 'branch',
      createdAt: now,
      updatedAt: now,
    );
    final back = AgentSession.fromMap('s1', s.toMap());
    expect(back.provider, 'gitlab');
    expect(back.host, 'gitlab.com');
    expect(back.copyWith(status: 'paused').provider, 'gitlab');
    final old = s.toMap()
      ..remove('provider')
      ..remove('host');
    expect(AgentSession.fromMap('s1', old).provider, 'github');
    expect(capabilityLabels['change_request.merge'], contains('after you approve'));
  });

  testWidgets('Your services: Supabase and Firebase, connected or with steps to connect', (tester) async {
    final supabase = AroConnection.fromMap({
      'id': '22222222-2222-2222-2222-222222222222',
      'provider': 'supabase',
      'kind': 'service',
      'host': 'api.supabase.com',
      'login': 'Acme',
    });
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: SingleChildScrollView(
          child: ServiceConnectionsSection(connections: [supabase], client: ConnectClient(''), onChanged: () async {}),
        ),
      ),
    ));
    expect(find.text('Connected · Acme'), findsOneWidget);
    expect(find.text('Connect another Supabase account'), findsOneWidget);
    await tester.ensureVisible(find.byKey(const ValueKey('firebase-add')));
    await tester.tap(find.byKey(const ValueKey('firebase-add')));
    await tester.pump();
    expect(find.textContaining('Generate new private key'), findsOneWidget);
    expect(find.byKey(const ValueKey('firebase-secret')), findsOneWidget);
    await tester.ensureVisible(find.byKey(const ValueKey('firebase-connect')));
    await tester.tap(find.byKey(const ValueKey('firebase-connect')));
    await tester.pump();
    expect(find.text('Paste the key file.'), findsOneWidget);
    expect(capabilityLabels['db.write'], contains('after you approve'));
  });
}
