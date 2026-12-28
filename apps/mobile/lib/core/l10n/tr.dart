import 'pcm.dart';
import 'speech_choice.dart';

/// [text] in the app's language: itself in English, or in Nigerian Pidgin when the user chose it (docs/PIDGIN.md). What has
/// no translation yet stays in English.
String tr(String text) => SpeechChoice.current.appInPidgin ? inPidgin(text) : text;

/// The texts with changing parts ("Deleted {} chats."), by the letters they start with.
final Map<String, List<(RegExp, String)>> _patterns = () {
  final out = <String, List<(RegExp, String)>>{};
  for (final e in pcm.entries) {
    if (!e.key.contains('{}')) continue;
    final parts = e.key.split('{}').map(RegExp.escape).join('(.*?)');
    (out[_start(e.key)] ??= []).add((RegExp('^$parts\$', dotAll: true), e.value));
  }
  return out;
}();
String _start(String s) => s.startsWith('{}') || s.length < 3 || s.substring(0, 3).contains('{') ? '' : s.substring(0, 3);

final _known = <String, String>{};

String inPidgin(String text) {
  final whole = pcm[text];
  if (whole != null) return whole;
  // Long texts are the user's or ARO's own words.
  if (text.length > 600 || !text.contains(RegExp('[A-Za-z]{2}'))) return text;
  if (_known.length > 2000) _known.clear();
  return _known[text] ??= _look(text);
}

String _look(String text) {
  final trimmed = text.trim();
  if (trimmed != text && pcm[trimmed] != null) return text.replaceFirst(trimmed, pcm[trimmed]!);
  for (final (pattern, say) in [...?_patterns[_start(text)], ...?_patterns['']]) {
    final m = pattern.firstMatch(text);
    if (m == null) continue;
    var i = 0;
    return say.replaceAllMapped(RegExp(r'\{(\d?)\}'), (p) {
      final part = m[p[1]!.isEmpty ? ++i : int.parse(p[1]!)] ?? '';
      return pcm[part] ?? part;
    });
  }
  // "Electronics · Open": several texts in one line.
  for (final between in const ['\n', ' · ']) {
    if (text.contains(between)) return text.split(between).map(inPidgin).join(between);
  }
  return text;
}
