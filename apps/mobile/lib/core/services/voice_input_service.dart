import 'package:permission_handler/permission_handler.dart';
import 'package:speech_to_text/speech_to_text.dart' as stt;

import '../l10n/speech_choice.dart';
import 'dictation_buffer.dart';

/// Continuous dictation. The phone's speech engine ends its own listening session after a few seconds of silence
/// (outside our control). This service starts a new session at once and keeps everything heard so far
/// ([DictationBuffer]), so a pause never deletes words: it becomes a comma, and the user keeps talking. Recording only
/// stops when [stopListening] is called (mic tap or send).
///
/// A result can still arrive after a deliberate stop (a callback the engine had already queued). [_manualStop] drops it,
/// so a box the caller already cleared after send is never filled again.
class VoiceInputService {
  final stt.SpeechToText _speech = stt.SpeechToText();
  final DictationBuffer _buffer = DictationBuffer();
  bool _isInitialized = false;
  bool _manualStop = true;
  bool _restarting = false;
  void Function(String recognizedText, bool isFinal)? _onResult;

  /// The language to listen for ("fr"); empty for the phone's own.
  String language = '';
  String? _locale;

  bool get isListening => _speech.isListening;

  /// The phone's own name for [language], or null for its usual language.
  Future<String?> _localeFor(String language) async {
    final asked = language.isEmpty && SpeechChoice.current.pidgin ? 'pcm' : language.toLowerCase().split('-').first;
    if (asked.isEmpty) return null;
    // No phone writes down Pidgin as such. Its English of West Africa understands it best.
    final pidgin = asked == 'pcm', want = pidgin ? 'en' : asked;
    String part(String id, int n) => id.toLowerCase().split(RegExp('[-_]')).elementAtOrNull(n) ?? '';
    try {
      final own = (await _speech.systemLocale())?.localeId ?? '';
      if (part(own, 0) == want && !pidgin) return null;
      final same = [for (final l in await _speech.locales()) if (part(l.localeId, 0) == want) l.localeId];
      if (pidgin) {
        for (final country in const ['ng', 'gh', 'ke']) {
          if (same.where((l) => part(l, 1) == country).firstOrNull case final l?) return l;
        }
        if (part(own, 0) == want) return null;
      }
      return same.where((l) => part(l, 1) == part(own, 1)).firstOrNull ?? same.firstOrNull;
    } catch (_) {
      return null;
    }
  }

  /// Whether the phone said it can write down speech in [language]. Some phones don't list everything they can do.
  Future<bool> understands(String language) async {
    if (!await _ensureInitialized()) return true;
    final own = (await _speech.systemLocale())?.localeId.toLowerCase().split(RegExp('[-_]')).first;
    return own == (language == 'pcm' ? 'en' : language) || await _localeFor(language) != null;
  }

  Future<bool> _ensureInitialized() async {
    if (_isInitialized) return true;

    final micStatus = await Permission.microphone.request();
    if (!micStatus.isGranted) return false;

    _isInitialized = await _speech.initialize(onStatus: _handleStatus, onError: (_) => _restartAfterPause());
    return _isInitialized;
  }

  void _handleStatus(String status) {
    // 'done' and 'notListening' both mean the engine ended the session on its own (a pause, or its time limit).
    if (status == 'done' || status == 'notListening') _restartAfterPause();
  }

  /// The engine stopped by itself: keep what it heard and listen again. Both statuses (and an error such as
  /// "no match" after silence) can arrive for one pause, so only one restart runs at a time.
  Future<void> _restartAfterPause() async {
    if (_manualStop || _restarting) return;
    _restarting = true;
    try {
      await Future<void>.delayed(const Duration(milliseconds: 150)); // let the engine settle before listening again
      // A late status from the session that just ended can come after the new one already started: leave that one be.
      if (_manualStop || _speech.isListening) return;
      _startSession(_buffer.nextSession());
    } finally {
      _restarting = false;
    }
  }

  Future<void> _startSession(int session) async {
    try {
      await _speech.listen(
        onResult: (result) {
          if (_manualStop) return;
          final text = _buffer.result(session, result.recognizedWords);
          if (text != null) _onResult?.call(text, false);
        },
        listenOptions: stt.SpeechListenOptions(
          localeId: _locale,
          partialResults: true,
          listenMode: stt.ListenMode.dictation,
          cancelOnError: false,
          autoPunctuation: true, // iOS adds . , ? as people speak; elsewhere a pause becomes a comma
          listenFor: const Duration(minutes: 5),
          pauseFor: const Duration(seconds: 30),
        ),
      );
    } catch (_) {
      // The engine was busy finishing the last session: try again shortly.
      if (!_manualStop) _restartAfterPause();
    }
  }

  /// Starts continuous dictation. [onResult] fires with the FULL text spoken so far in this dictation, across every
  /// pause. isFinal is always false; call [stopListening] to end dictation.
  Future<bool> startListening({
    required void Function(String recognizedText, bool isFinal) onResult,
  }) async {
    final ready = await _ensureInitialized();
    if (!ready) return false;

    _locale = await _localeFor(language);
    _buffer.reset();
    _manualStop = false;
    _onResult = onResult;

    await _startSession(_buffer.session);
    return true;
  }

  /// Ends dictation deliberately. The guard is set BEFORE awaiting the native stop, so no result can arrive after it.
  Future<void> stopListening() async {
    _manualStop = true;
    await _speech.stop();
  }

  void dispose() {
    _manualStop = true;
    _speech.cancel();
  }
}
