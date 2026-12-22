import 'package:flutter/widgets.dart';

final _code = RegExp(r'```[\s\S]*?(?:```|$)|`[^`\n]*`');
// Hebrew, Arabic (also Persian, Urdu, Pashto…), Syriac, Thaana, N'Ko, their presentation forms, and Adlam (Fulfulde).
final _rightToLeft = RegExp(r'[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{1E900}-\u{1E95F}]', unicode: true);
final _leftToRight = RegExp(r'[A-Za-z\u00C0-\u02B8\u0370-\u058F\u0900-\u1FFF\u2C00-\uD7FF]');

/// The side a message starts from: right to left when most of its letters are (Arabic, Hebrew, Urdu…), so a product
/// name at the start of an Arabic answer doesn't turn the whole answer around.
TextDirection directionOf(String text) {
  final t = text.replaceAll(_code, ' ');
  final rtl = _rightToLeft.allMatches(t).length;
  return rtl > 0 && rtl > _leftToRight.allMatches(t).length ? TextDirection.rtl : TextDirection.ltr;
}
