import 'dart:async';
import 'dart:io';
import 'dart:ui' show PlatformDispatcher;

import 'package:flutter_tts/flutter_tts.dart';

/// ARO Live's voice: the phone's own speech engine. It starts at once and works in every language the phone has a voice
/// for. (ARO Voice sounds better but needs seconds to make a clip, too long for a conversation.)
class LiveVoice {
  late final FlutterTts _tts = FlutterTts();
  Completer<void>? _saying;
  bool _ready = false;
  String _lang = '';

  Future<void> _prepare() async {
    if (_ready) return;
    _ready = true;
    void done() {
      if (_saying?.isCompleted == false) _saying!.complete();
    }

    _tts.setCompletionHandler(done);
    _tts.setCancelHandler(done);
    _tts.setErrorHandler((_) => done());
    // Heard also when the iPhone's silent switch is on, like a call.
    if (Platform.isIOS) await _tts.setIosAudioCategory(IosTextToSpeechAudioCategory.playback, []);
  }

  /// Says [text] and returns when it has been said or stopped. False when the phone has no voice for [lang].
  Future<bool> say(String text, {String lang = ''}) async {
    final words = text.replaceAll(RegExp(r'[*_#`]'), '').trim();
    if (words.isEmpty) return true;
    try {
      await _prepare();
      if (!await _speaks(lang)) return false;
      final saying = _saying = Completer<void>();
      await _tts.speak(words);
      // An engine that never answers must not hold up the talk.
      await saying.future.timeout(Duration(seconds: 6 + words.length ~/ 5), onTimeout: () => _tts.stop());
      return true;
    } catch (_) {
      return false;
    }
  }

  Future<bool> _speaks(String lang) async {
    // The phone's own form of the language ("en-GB"), when it is the same language.
    final own = PlatformDispatcher.instance.locale;
    final want = lang.isEmpty || lang == own.languageCode ? (own.countryCode == null ? own.languageCode : '${own.languageCode}-${own.countryCode}') : lang;
    if (want == _lang) return true;
    for (final l in {want, want.split('-').first}) {
      if (await _tts.isLanguageAvailable(l) == true) {
        await _tts.setLanguage(l);
        _lang = want;
        return true;
      }
    }
    return false;
  }

  Future<void> stop() async {
    if (_saying?.isCompleted == false) _saying!.complete();
    if (_ready) await _tts.stop();
  }
}
