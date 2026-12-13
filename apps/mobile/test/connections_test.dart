import 'package:corebridge_mobile/domain/entities/agent_session.dart';
import 'package:corebridge_mobile/domain/entities/aro_connection.dart';
import 'package:corebridge_mobile/domain/entities/github_repo.dart';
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
}
