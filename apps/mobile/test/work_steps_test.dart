import 'package:corebridge_mobile/domain/entities/message_entity.dart';
import 'package:corebridge_mobile/domain/entities/work_step.dart';
import 'package:corebridge_mobile/presentation/widgets/chat_message_bubble.dart';
import 'package:corebridge_mobile/presentation/widgets/work_steps.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';

Widget _app(Widget child) => ProviderScope(child: MaterialApp(home: Scaffold(body: SingleChildScrollView(child: child))));

const _search = WorkStep(
  id: 's1',
  kind: 'search',
  title: 'Searched the web · 2 results',
  detail: 'latest flutter version',
  ms: 1200,
  items: [WorkStepItem(title: 'Flutter 4.2 released', url: 'https://www.news.example/flutter'), WorkStepItem(title: 'Release notes', url: 'https://docs.example/notes')],
);
const _read = WorkStep(id: 's2', kind: 'read', title: 'Read 1 page', ms: 800, items: [WorkStepItem(title: 'Flutter 4.2', url: 'https://www.news.example/flutter')]);

void main() {
  group('WorkStep', () {
    test('reads the server frame and round-trips', () {
      final step = WorkStep.fromMap({
        'id': 's1',
        'kind': 'search',
        'title': 'Searched the web · 2 results',
        'detail': 'latest flutter version',
        'state': 'done',
        'ms': 1200,
        'items': [
          {'title': 'Flutter 4.2 released', 'url': 'https://www.news.example/flutter'},
          {'title': 'Release notes', 'url': 'https://docs.example/notes'},
          'junk',
        ],
      });
      expect(step, _search);
      expect(WorkStep.fromMap(step!.toMap()), _search);
      expect(WorkStep.fromMap({'kind': 'search'}), isNull, reason: 'no id or title');
      expect(WorkStep.fromMap({'id': 's9', 'title': 'x', 'state': 'weird'})!.state, 'done');
    });

    test('a running step is replaced by its end; unfinished steps settle as errors', () {
      var steps = WorkStep.upsert(const [], const WorkStep(id: 's1', kind: 'search', title: 'Searching the web', state: 'running'));
      steps = WorkStep.upsert(steps, const WorkStep(id: 's2', kind: 'verify', title: 'Checking', state: 'running'));
      steps = WorkStep.upsert(steps, _search);
      expect(steps.map((s) => s.id), ['s1', 's2']);
      expect(steps.first, _search);
      final settled = WorkStep.settle(steps);
      expect(settled[0].state, 'done');
      expect(settled[1].state, 'error');
    });

    test('durations read like a clock', () {
      expect(stepDuration(400), '0.4s');
      expect(stepDuration(8200), '8s');
      expect(stepDuration(62000), '1m 2s');
    });

    test('steps are saved with the message', () {
      final message = MessageEntity(id: 'm1', conversationId: 'c1', role: MessageRole.assistant, content: 'Flutter 4.2', createdAt: DateTime(2026), steps: const [_search, _read]);
      final back = MessageEntity.fromMap('m1', 'c1', message.toMap());
      expect(back.steps, [_search, _read]);
      expect(MessageEntity.fromMap('m2', 'c1', {'role': 'assistant', 'content': 'hi', 'createdAt': 0}).steps, isEmpty);
    });
  });

  group('WorkSteps widget', () {
    testWidgets('while ARO works it shows each step live, then a Thinking line with a timer', (tester) async {
      await tester.pumpWidget(_app(WorkSteps(
        steps: const [_search, WorkStep(id: 's2', kind: 'read', title: 'Reading 2 pages', state: 'running')],
        working: true,
        waiting: true,
        startedAt: DateTime.now(),
      )));
      expect(find.text('Searched the web · 2 results'), findsOneWidget);
      expect(find.text('latest flutter version'), findsOneWidget);
      expect(find.text('1s'), findsOneWidget); // 1200 ms
      expect(find.text('Reading 2 pages'), findsOneWidget);
      expect(find.byIcon(Icons.travel_explore_rounded), findsOneWidget);
      expect(find.byType(CircularProgressIndicator), findsOneWidget, reason: 'the running step spins');
      expect(find.text('Thinking…'), findsNothing, reason: 'a step is running');

      await tester.pumpWidget(_app(WorkSteps(steps: const [_search, _read], working: true, waiting: true, startedAt: DateTime.now())));
      expect(find.text('Thinking…'), findsOneWidget);
      expect(find.byKey(const Key('work-steps-header')), findsNothing, reason: 'a live log before the answer starts');
    });

    testWidgets('once answered, the steps fold into one line that opens on tap; sources open from a step', (tester) async {
      await tester.pumpWidget(_app(WorkSteps(steps: const [_search, _read], working: false, waiting: false, startedAt: DateTime(2026))));
      expect(find.text('2 steps · 2s'), findsOneWidget);
      expect(find.text('Read 1 page'), findsNothing);

      await tester.tap(find.byKey(const Key('work-steps-header')));
      await tester.pumpAndSettle();
      expect(find.text('Read 1 page'), findsOneWidget);
      expect(find.byIcon(Icons.article_outlined), findsOneWidget);

      await tester.tap(find.byKey(const Key('work-step-s1')));
      await tester.pumpAndSettle();
      expect(find.text('Flutter 4.2 released · news.example'), findsOneWidget);
      expect(find.text('Release notes · docs.example'), findsOneWidget);
    });

    testWidgets('a failed step is marked', (tester) async {
      await tester.pumpWidget(_app(WorkSteps(
        steps: const [WorkStep(id: 's1', kind: 'read', title: "Couldn't open the pages; used the search snippets", state: 'error', ms: 5000)],
        working: false,
        waiting: false,
        startedAt: DateTime(2026),
      )));
      await tester.tap(find.byKey(const Key('work-steps-header')));
      await tester.pumpAndSettle();
      final text = tester.widget<Text>(find.text("Couldn't open the pages; used the search snippets"));
      expect(text.style!.color, isNot(equals(null)));
      expect(find.text('5s'), findsOneWidget);
    });
  });

  testWidgets('the chat bubble shows the steps above the answer, and a live Thinking line before it', (tester) async {
    final waiting = MessageEntity(id: 'a1', conversationId: 'c1', role: MessageRole.assistant, content: '', isStreaming: true, createdAt: DateTime.now());
    await tester.pumpWidget(_app(ChatMessageBubble(message: waiting)));
    expect(find.text('Thinking…'), findsOneWidget);

    final answered = waiting.copyWith(content: 'The latest is Flutter 4.2.', isStreaming: false, steps: const [_search, _read]);
    await tester.pumpWidget(_app(ChatMessageBubble(message: answered)));
    expect(find.text('2 steps · 2s'), findsOneWidget);
    expect(find.text('The latest is Flutter 4.2.'), findsOneWidget);
    expect(tester.getTopLeft(find.text('2 steps · 2s')).dy, lessThan(tester.getTopLeft(find.text('The latest is Flutter 4.2.')).dy));

    final plain = waiting.copyWith(content: 'Hello', isStreaming: false);
    await tester.pumpWidget(_app(ChatMessageBubble(message: plain)));
    expect(find.byType(WorkSteps), findsNothing, reason: 'no steps, no row');
  });
}
