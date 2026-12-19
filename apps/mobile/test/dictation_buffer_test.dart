import 'package:corebridge_mobile/core/services/dictation_buffer.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  group('DictationBuffer', () {
    test('a pause keeps the words said before it and adds a comma', () {
      final b = DictationBuffer()..reset();
      var s = b.session;
      b.result(s, 'open the');
      b.result(s, 'open the settings page');
      // The engine ends the session at a pause WITHOUT a final result (the bug that deleted words).
      s = b.nextSession();
      expect(b.text, 'open the settings page,');
      expect(b.result(s, 'and make it blue'), 'open the settings page, and make it blue');
    });

    test('no extra comma when the words already end with punctuation', () {
      final b = DictationBuffer()..reset();
      b.result(b.session, 'Fix the login bug.');
      final s = b.nextSession();
      expect(b.result(s, 'Then run the tests'), 'Fix the login bug. Then run the tests');
    });

    test('a pause with nothing said adds nothing', () {
      final b = DictationBuffer()..reset();
      b.result(b.session, 'hello');
      b.nextSession();
      b.nextSession(); // silence: the engine restarted twice
      expect(b.text, 'hello,');
    });

    test('a late result from an old session is ignored', () {
      final b = DictationBuffer()..reset();
      final old = b.session;
      b.result(old, 'first part');
      final s = b.nextSession();
      expect(b.result(old, 'first part again'), isNull);
      expect(b.result(s, 'second part'), 'first part, second part');
    });

    test('each result replaces the live words of its own session', () {
      final b = DictationBuffer()..reset();
      final s = b.session;
      b.result(s, 'write');
      b.result(s, 'write a');
      expect(b.result(s, 'write a poem'), 'write a poem');
    });

    test('reset starts a new dictation', () {
      final b = DictationBuffer()..reset();
      b.result(b.session, 'old words');
      b.nextSession();
      b.reset();
      expect(b.text, '');
      expect(b.result(b.session, 'new'), 'new');
    });
  });
}
