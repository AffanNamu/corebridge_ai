import 'package:corebridge_mobile/core/studios/studio_catalog.dart';
import 'package:corebridge_mobile/domain/entities/agent_session.dart';
import 'package:flutter_test/flutter_test.dart';

AgentSession _session({int commits = 0, String? pr, List<AgentTimelineItem> timeline = const []}) => AgentSession(
      id: 's1',
      ownerId: 'u1',
      repoOwner: 'acme',
      repoName: 'app',
      title: 'Fix the login bug',
      baseBranch: 'main',
      workBranch: 'aro/fix-login',
      pushMode: 'branch',
      commitCount: commits,
      pullRequestUrl: pr,
      timeline: timeline,
      createdAt: DateTime(2026, 11, 29),
      updatedAt: DateTime(2026, 11, 29),
    );

void main() {
  test('a task that changed nothing is not saved to the Library', () {
    expect(agentResultAsset(_session()), isNull);
  });

  test('a task with commits and a pull request becomes a code asset that links back to GitHub', () {
    final asset = agentResultAsset(_session(commits: 2, pr: 'https://github.com/acme/app/pull/7', timeline: [
      AgentTimelineItem(kind: 'commit', text: 'Fix token refresh', url: 'https://github.com/acme/app/commit/abc', at: DateTime(2026)),
      AgentTimelineItem(kind: 'text', text: 'I fixed the refresh and added a test.', at: DateTime(2026)),
    ]))!;
    expect(asset['kind'], 'code');
    expect(asset['source'], 'agent');
    expect(asset['source_ref'], 's1');
    expect(asset['title'], 'PR: Fix the login bug');
    final text = (asset['version'] as Map)['text'] as String;
    expect(text, contains('- Repository: acme/app'));
    expect(text, contains('- Pull request: https://github.com/acme/app/pull/7'));
    expect(text, contains('- Fix token refresh (https://github.com/acme/app/commit/abc)'));
    expect(text, contains('I fixed the refresh and added a test.'));
    expect(agentResultAsset(_session(commits: 1))!['title'], 'Changes: Fix the login bug');
  });

  test('Spec mode is read back from the saved task', () {
    expect(_session().specMode, isFalse);
    final spec = AgentSession(
      id: 's2', ownerId: 'u1', repoOwner: 'acme', repoName: 'app', title: 'CSV export', baseBranch: 'main', pushMode: 'branch',
      stateJson: '{"specMode": true, "transcript": []}', createdAt: DateTime(2026), updatedAt: DateTime(2026),
    );
    expect(spec.specMode, isTrue);
    expect(_session().copyWith(stateJson: 'not json').specMode, isFalse);
  });

  test('Studios open their own screens', () {
    expect(studioById('research')!.route, '/research-studio');
    expect(studioById('video')!.route, '/video-studio');
    expect(studioById('code')!.route, '/code');
    expect(studioById('music')!.route, '/music-studio');
    expect(studioById('3d')!.route, '/3d-studio');
    expect(studioById('image')!.route, '/image-studio');
    expect(studioById('voice')!.route, isNull);
  });
}
