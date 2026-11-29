import 'package:corebridge_mobile/data/repositories_impl/agent_session_repository_impl.dart';
import 'package:corebridge_mobile/domain/entities/agent_session.dart';
import 'package:corebridge_mobile/presentation/screens/history_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

AgentSession _session({String id = 's', DateTime? updated, String? state, List<AgentTimelineItem> timeline = const []}) => AgentSession(
      id: id,
      ownerId: 'u1',
      repoOwner: 'acme',
      repoName: 'app',
      title: 'Fix login',
      baseBranch: 'main',
      pushMode: 'branch',
      stateJson: state,
      timeline: timeline,
      createdAt: DateTime(2026, 11, 1),
      updatedAt: updated ?? DateTime(2026, 11, 2),
    );

void main() {
  test('a small session is saved unchanged', () {
    final s = _session(state: '{"a":1}');
    final map = s.toMap();
    expect(map['stateJson'], '{"a":1}');
    expect(AgentSession.documentBytes(map), lessThan(AgentSession.maxDocumentBytes));
  });

  test('a session over the Firestore limit is trimmed, never rejected', () {
    final big = 'x' * 20000;
    final timeline = List.generate(
      AgentSession.maxDetailedSteps,
      (i) => AgentTimelineItem(kind: 'tool', text: 'step $i', input: big, output: big, at: DateTime(2026)),
    );
    final map = _session(state: 'y' * 300000, timeline: timeline).toMap();
    expect(AgentSession.documentBytes(map), lessThanOrEqualTo(AgentSession.maxDocumentBytes));
    // The resumable state survives when dropping step details is enough.
    expect(map['stateJson'], isNotNull);
    expect((map['timeline'] as List).every((e) => !(e as Map).containsKey('output')), isTrue);
  });

  test('as a last resort the state is dropped but the task stays in history', () {
    final map = _session(state: 'z' * (AgentSession.maxDocumentBytes + 10)).toMap();
    expect(AgentSession.documentBytes(map), lessThanOrEqualTo(AgentSession.maxDocumentBytes));
    expect(map['stateJson'], isNull);
    expect(map['repoFullName'], 'acme/app');
    expect(AgentSession.fromMap('s', map).title, 'Fix login');
  });

  test('sessions are listed newest first and capped', () {
    final list = AgentSessionRepositoryImpl.newestFirst([
      _session(id: 'old', updated: DateTime(2026, 1, 1)),
      _session(id: 'new', updated: DateTime(2026, 11, 1)),
      _session(id: 'mid', updated: DateTime(2026, 6, 1)),
    ], limit: 2);
    expect(list.map((s) => s.id), ['new', 'mid']);
  });

  testWidgets('a code task in History shows its repo and status', (tester) async {
    var tapped = false;
    await tester.pumpWidget(MaterialApp(
      home: Scaffold(
        body: TaskHistoryCard(
          task: _session().copyWith(status: 'awaiting_input'),
          timeLabel: 'Nov 2',
          onTap: () => tapped = true,
          onDelete: () {},
        ),
      ),
    ));
    expect(find.text('Fix login'), findsOneWidget);
    expect(find.textContaining('acme/app · Waiting for your answer'), findsOneWidget);
    await tester.tap(find.text('Fix login'));
    expect(tapped, isTrue);
  });
}
