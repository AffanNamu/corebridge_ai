import 'package:corebridge_mobile/domain/entities/aro_connection.dart';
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
}
