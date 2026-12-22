// ARO's own voice in the microphone is not the user. The website passes the same examples.
import 'dart:convert';
import 'dart:io';

import 'package:corebridge_mobile/core/services/talk_over.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  final data = jsonDecode(File('test/fixtures/talk_over.json').readAsStringSync()) as Map<String, dynamic>;
  for (final c in (data['cases'] as List).cast<Map<String, dynamic>>()) {
    test('${c['name']}', () {
      final over = talkedOver(c['heard'] as String, data['aloud'] as String);
      expect(over?.text, c['text']);
      if (over != null) expect([over.sure, over.stop], [c['sure'], c['stop']]);
    });
  }

  test('scripts without spaces, and sounds of listening', () {
    expect(talkedOver('这是一个稳压器这个多少钱', '这是一个稳压器。它给小电脑供电。')?.text, contains('多少钱'));
    expect(talkedOver('这是一个稳压器', '这是一个稳压器。它给小电脑供电。'), isNull);
    expect([onlyNods('mm-hmm, okay'), onlyNods('okay go on'), onlyStop('hold on'), onlyStop('hold the lamp')], [true, false, true, false]);
  });
}
