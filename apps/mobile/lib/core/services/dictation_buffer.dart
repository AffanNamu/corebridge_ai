/// Joins what the speech engine hears across its own restarts, so nothing said before a pause is lost.
///
/// The phone's speech engine ends a listening session after a short silence (its own rule, not ours) and the app
/// starts a new one at once. Each session reports only its own words. The old code kept a session's words only when
/// the engine marked them "final", but engines often end a session without that mark. The next session then replaced
/// the box with its new words, so everything said before the pause disappeared.
///
/// Here every session's latest words are kept, final or not, and added to the text when the next session starts.
/// A pause becomes a comma (or nothing, if the words already end with punctuation), the way dictation reads on
/// phones and in chat apps.
class DictationBuffer {
  String _kept = '';
  String _live = '';
  int _session = 0;

  /// The session that results belong to now. Results from an older session are ignored (a late result after a
  /// restart would otherwise repeat words).
  int get session => _session;

  /// Everything heard so far, across sessions.
  String get text => _join(_kept, _live);

  /// Starts over for a new dictation.
  void reset() {
    _kept = '';
    _live = '';
    _session++;
  }

  /// A new listening session starts (after the engine ended the last one at a pause). Returns its number.
  int nextSession() {
    if (_live.isNotEmpty) {
      _kept = _join(_kept, _live);
      _live = '';
      _kept = _withPause(_kept);
    }
    return ++_session;
  }

  /// A result from session [from]: the words that session has heard so far (engines report the whole session each
  /// time). Returns the full text, or null when the result is from an old session.
  String? result(int from, String words) {
    if (from != _session) return null;
    _live = words.trim();
    return text;
  }

  static final _endsWithMark = RegExp(r'[.,!?;:…]$');

  static String _withPause(String s) => s.isEmpty || _endsWithMark.hasMatch(s) ? s : '$s,';

  static String _join(String a, String b) {
    if (a.isEmpty) return b;
    if (b.isEmpty) return a;
    return '$a $b';
  }
}
