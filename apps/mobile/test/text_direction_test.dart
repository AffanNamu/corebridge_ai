import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:corebridge_mobile/core/utils/text_direction.dart';

void main() {
  test('Arabic, Hebrew and Urdu messages start from the right, others from the left', () {
    expect(directionOf('مرحبا، كيف يمكنني مساعدتك؟'), TextDirection.rtl);
    expect(directionOf('ARO يمكنه إنشاء شعار لمتجرك'), TextDirection.rtl);
    expect(directionOf('שלום, מה שלומך?'), TextDirection.rtl);
    expect(directionOf('آپ کی ویب سائٹ تیار ہے'), TextDirection.rtl);
    expect(directionOf('هذا هو الكود:\n```dart\nvoid main() { print("hello world, hello again"); }\n```'), TextDirection.rtl);
    for (final s in ['Hello', 'Sannu, ina kwana?', 'Привет, как дела?', 'नमस्ते', '你好', '', '123', 'The word سلام means peace']) {
      expect(directionOf(s), TextDirection.ltr, reason: s);
    }
  });
}
