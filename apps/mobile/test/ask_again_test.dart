import 'dart:io';

import 'package:corebridge_mobile/core/network/ask_again.dart';
import 'package:corebridge_mobile/core/utils/cancel_token.dart';
import 'package:corebridge_mobile/domain/entities/ai_stream_event.dart';
import 'package:corebridge_mobile/domain/entities/work_step.dart';
import 'package:flutter_test/flutter_test.dart';

const _hello = AiStreamEvent(type: AiStreamEventType.content, text: 'Hello');
const _waking = AiStreamEvent(type: AiStreamEventType.step, step: WorkStep(id: 's1', kind: 'think', title: 'Waking', state: 'running'));

Stream<AiStreamEvent> _fails(Object error, [List<AiStreamEvent> first = const []]) async* {
  yield* Stream.fromIterable(first);
  throw error;
}

void main() {
  late List<int> waits;
  setUp(() => waits = []);
  Future<void> wait(Duration d) async => waits.add(d.inSeconds);

  test('the connection drops while ARO wakes up: asked again, and the user reads the answer', () async {
    final attempts = <int>[];
    final events = await askAgain((n) {
      attempts.add(n);
      return switch (n) {
        1 => _fails(const HttpException('Connection closed while receiving data'), [_waking]),
        2 => _fails(const AnswerCutOff()),
        _ => Stream.value(_hello),
      };
    }, wait: wait).toList();
    expect(attempts, [1, 2, 3]);
    expect([for (final e in events) if (e.type == AiStreamEventType.content) e.text], ['Hello']);
    expect([for (final e in events) if (e.step != null) '${e.step!.title} ${e.step!.state}'],
        ['Waking running', 'Waking done', '$askingAgainTitle running', '$stillWaitingTitle running', '$askedAgainTitle done']);
    expect(waits, [2]);
  });

  test('half an answer is kept, with how to get the rest', () async {
    final events = await askAgain((_) => _fails(const SocketException('Connection reset by peer'), [_hello]), wait: wait).toList();
    expect([for (final e in events) e.text], ['Hello', cutOffNote]);
  });

  test('no network at all: plain words after a few tries', () async {
    var tries = 0;
    await expectLater(
      askAgain((_) { tries++; return _fails(const SocketException('Failed host lookup')); }, wait: wait).drain<void>(),
      throwsA(isA<HttpException>().having((e) => e.message, 'message', unreachableMessage)),
    );
    expect((tries, waits.join(' ')), (maxAttempts, '2 4 8 16'));
  });

  test("ARO's own errors are shown at once, and Stop ends the asking", () async {
    await expectLater(askAgain((_) => _fails(const HttpException('Your plan is used up')), wait: wait).drain<void>(),
        throwsA(isA<HttpException>().having((e) => e.message, 'message', 'Your plan is used up')));
    final stop = CancelToken();
    var tries = 0;
    await askAgain((_) { tries++; return _fails(const SocketException('gone')); }, cancelToken: stop, wait: (_) async => stop.cancel()).drain<void>();
    expect(tries, 1);
  });

  test("the platform's own error pages are told from ARO's", () {
    expect(platformFailed(546, '{"code":"WORKER_LIMIT"}'), isTrue);
    expect(platformFailed(504, '<html>'), isTrue);
    expect(platformFailed(503, '{"error":"ARO is not set up"}'), isFalse);
    expect(platformFailed(401, ''), isFalse);
  });
}
