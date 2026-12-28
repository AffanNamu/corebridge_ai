import 'dart:async';
import 'dart:io';
import 'dart:ui' show PlatformDispatcher, VoidCallback;

import 'package:flutter_tts/flutter_tts.dart';

import '../avatar/speech.dart' show Beat;
import '../l10n/speech_choice.dart';
import '../voice/own_voice.dart';
import '../voice/sounds.dart' show Accent;

/// ARO Live's voice: the phone's own speech engine. It starts at once and works in every language the phone has a voice
/// for. (ARO Voice sounds better but needs seconds to make a clip, too long for a conversation.) Who speaks, and with which
/// accent, is the user's choice ([SpeechChoice]).
class LiveVoice {
  /// The microphone stays on while it speaks, as in a call.
  final bool call;
  LiveVoice({this.call = false});

  late final FlutterTts _tts = FlutterTts();
  Completer<void>? _saying;
  bool _ready = false;
  String _lang = '', _chosen = '';

  /// Where the voice is in the text (counted from [_base]), and when it got there.
  int _at = 0, _base = 0;
  final _since = Stopwatch();

  Future<void> _prepare() async {
    if (_ready) return;
    _ready = true;
    void done() {
      if (_saying?.isCompleted == false) _saying!.complete();
    }

    _tts.setCompletionHandler(done);
    _tts.setCancelHandler(done);
    _tts.setErrorHandler((_) => done());
    if (!Platform.isIOS) return;
    // Heard also when the iPhone's silent switch is on, like a call.
    await _tts.setIosAudioCategory(IosTextToSpeechAudioCategory.playback, []);
    if (!call) return;
    await _tts.autoStopSharedSession(false);
    _tts.setProgressHandler((_, start, __, ___) { _at = start; _since.reset(); });
  }

  /// Gets the voice ready, so that the first words come at once. In a call this comes before the listening: afterwards the
  /// iPhone's sound settings belong to the listening.
  Future<void> warm() async {
    try {
      await _prepare();
      await _chosenVoice('');
    } catch (_) {/* say() tells whether there is a voice */}
  }

  /// Says [text] and returns when it has been said or stopped. False when the phone has no voice for [lang].
  Future<bool> say(String text, {String lang = ''}) async {
    final words = text.replaceAll(RegExp(r'[*_#`]'), '').trim();
    if (words.isEmpty) return true;
    try {
      await _prepare();
      if (!await _chosenVoice(lang)) return false;
      await _aloud(words);
      return true;
    } catch (_) {
      return false;
    }
  }

  Future<void> _aloud(String words) async {
    final saying = _saying = Completer<void>();
    _at = _base = 0;
    _since..reset()..start();
    await _tts.speak(words);
    final stuck = call && Platform.isIOS ? _keepGoing(words, saying) : null;
    // An engine that never answers must not hold up the talk.
    await saying.future.timeout(Duration(seconds: 6 + words.length ~/ 5), onTimeout: () => _tts.stop());
    stuck?.cancel();
  }

  /// On the iPhone a new listening session can stop the voice in the middle of a word without a sign. Then it goes on from there.
  Timer _keepGoing(String words, Completer<void> saying) {
    var tries = 0;
    return Timer.periodic(const Duration(milliseconds: 500), (t) {
      if (saying.isCompleted || tries >= 2) return t.cancel();
      if (_since.elapsedMilliseconds < 2500) return;
      tries++;
      _base = (_base + _at).clamp(0, words.length);
      _at = 0;
      _since.reset();
      final rest = words.substring(_base).trimRight();
      if (rest.isEmpty) return saying.complete();
      _tts.speak(rest);
    });
  }

  /// The voices this phone has, as the phone describes them.
  Future<List<Map<String, String>>> voices() async {
    try {
      return [for (final v in (await _tts.getVoices as List? ?? const [])) {for (final e in (v as Map).entries) '${e.key}': '${e.value}'}];
    } catch (_) {
      return const [];
    }
  }

  /// The voice the user chose, or the phone's own when nothing was chosen.
  Future<bool> _chosenVoice(String lang) async {
    final choice = SpeechChoice.current;
    if (!choice.picksVoice && lang != 'pcm') {
      if (_chosen.isNotEmpty) {
        _chosen = _lang = '';
        await _tts.setPitch(1);
      }
      return _speaks(lang);
    }
    final own = PlatformDispatcher.instance.locale;
    final want = lang.isEmpty ? (choice.answer.isEmpty ? own.languageCode : choice.answer) : lang.split('-').first;
    final key = '$want ${choice.woman} ${choice.accent}';
    if (key == _chosen) return true;
    final voice = pickVoice(await voices(), want, female: choice.woman, accents: choice.accentsFor(want), region: own.countryCode ?? '');
    if (voice == null) {
      if (!await _speaks(want == 'pcm' ? 'en' : want)) return false;
    } else {
      await _use(voice);
    }
    _lang = '';
    // Only when the phone has no voice of the chosen kind: at least a lower or a higher one.
    final kind = voice == null ? null : voiceIsFemale(voice);
    await _tts.setPitch(choice.woman == null || kind == choice.woman ? 1 : choice.woman! ? 1.12 : 0.8);
    _chosen = key;
    return true;
  }

  Future<void> _use(Map<String, String> voice) => _tts.setVoice({for (final k in const ['name', 'locale', 'identifier']) if (voice[k] case final v?) k: v});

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

/// Whether a voice is a woman's or a man's. The iPhone says so; the names of Google's Android voices don't, so they are
/// listed here (facts from the open list of the Readium project, github.com/readium/speech).
const _women = 'ar-xa:arc ar-xa:arz de-de:dea de-de:nfh en-au:aua en-au:auc en-gb:gba en-gb:gbc en-gb:gbg en-in:ena en-in:enc en-us:iob en-us:iog en-us:sfg en-us:tpc en-us:tpf es-es:eea es-es:eec es-es:eee es-us:esc es-us:sfb fr-ca:caa fr-ca:cac fr-fr:fra fr-fr:frc fr-fr:vlf hi-in:hia hi-in:hic id-id:idc id-id:idd it-it:itb it-it:kda ja-jp:htm ja-jp:jab ko-kr:ism ko-kr:kob nl-be:bec nl-nl:lfc nl-nl:tfb nl-nl:yfr pt-br:afs pt-br:pte pt-pt:jfb pt-pt:sfs ru-ru:dfc ru-ru:ruc ru-ru:rue tr-tr:cfs tr-tr:efu tr-tr:mfm';
const _men = 'ar-xa:ard ar-xa:are de-de:deb de-de:deg en-au:aub en-au:aud en-gb:gbb en-gb:gbd en-gb:rjs en-in:end en-in:ene en-us:iol en-us:iom en-us:tpd es-es:eed es-es:eef es-us:esd es-us:esf fr-ca:cab fr-ca:cad fr-fr:frb fr-fr:frd hi-in:hid hi-in:hie id-id:dfz id-id:ide it-it:itc it-it:itd ja-jp:jac ja-jp:jad ko-kr:koc ko-kr:kod nl-be:bed nl-nl:bmh nl-nl:dma pt-br:ptd pt-pt:jmn pt-pt:pmj ru-ru:rud ru-ru:ruf tr-tr:ama tr-tr:tmc';
bool? voiceIsFemale(Map<String, String> voice) {
  if (voice['gender'] case final g? when g == 'female' || g == 'male') return g == 'female';
  final m = RegExp(r'^([a-z]{2,3}-[a-z]{2,3})-x-([a-z]{3})').firstMatch((voice['name'] ?? '').toLowerCase());
  if (m == null) return null;
  final code = '${m[1]}:${m[2]}';
  return _women.split(' ').contains(code) ? true : _men.split(' ').contains(code) ? false : null;
}

/// The country of a voice ("NG" of "en-NG"); empty when the phone doesn't say.
String voiceCountry(Map<String, String> voice) {
  final parts = (voice['locale'] ?? '').split(RegExp('[-_]'));
  return parts.length > 1 && parts[1].length == 2 ? parts[1].toUpperCase() : '';
}

/// The countries of the English voices on this phone, best known first.
List<String> englishAccents(List<Map<String, String>> all) {
  final have = {for (final v in all) if ((v['locale'] ?? '').toLowerCase().startsWith('en') && !(v['features'] ?? '').contains('notInstalled')) voiceCountry(v)};
  return [for (final c in accentNames.keys) if (have.contains(c)) c];
}

const accentNames = {
  'XF': 'African', 'XS': 'Asian',
  'NG': 'Nigerian', 'GH': 'Ghanaian', 'KE': 'Kenyan', 'TZ': 'Tanzanian', 'ZA': 'South African',
  'IN': 'Indian', 'SG': 'Singaporean', 'PH': 'Filipino', 'HK': 'Hong Kong', 'MY': 'Malaysian', 'PK': 'Pakistani', 'BD': 'Bangladeshi', 'LK': 'Sri Lankan',
  'GB': 'British', 'US': 'American', 'IE': 'Irish', 'AU': 'Australian', 'NZ': 'New Zealand', 'CA': 'Canadian',
};

/// The best voice for a language: the right kind, with the wanted accent ([accents], best first), on the phone (a voice from
/// the internet starts late), of good quality. Pidgin ("pcm") is read by an English voice: no phone has one of its own.
Map<String, String>? pickVoice(List<Map<String, String>> all, String lang, {required bool? female, String region = '', List<String> accents = const []}) {
  final pidgin = lang == 'pcm';
  final want = pidgin ? 'en' : lang.split('-').first.toLowerCase();
  final near = pidgin && accents.isEmpty ? const SpeechChoice().accentsFor('pcm') : accents;
  int score(Map<String, String> v) {
    final kind = voiceIsFemale(v), id = v['identifier'] ?? '';
    // The iPhone's old joke and robot voices.
    final odd = id.contains('eloquence') || id.contains('speech.synthesis.voice');
    final accent = near.indexOf(voiceCountry(v));
    return (female == null || kind == female ? 100 : kind == null ? 40 : 0) +
        (want == 'en' && accent >= 0 ? 59 - accent * 3 : 0) +
        (v['network_required'] == '1' ? 0 : 30) +
        (odd ? 0 : 50) +
        (region.isNotEmpty && (v['locale'] ?? '').toLowerCase().endsWith('-${region.toLowerCase()}') ? 8 : 0) +
        switch (v['quality']) { 'premium' || 'very high' => 6, 'enhanced' || 'high' => 5, _ => 0 };
  }

  final same = all.where((v) => (v['locale'] ?? '').toLowerCase().split(RegExp('[-_]')).first == want && !(v['features'] ?? '').contains('notInstalled')).toList();
  if (same.isEmpty) return null;
  return same.reduce((a, b) => score(b) > score(a) ? b : a);
}

/// How fast the people of Live Practice talk (1 is the model's own speed, which sounds read aloud), and for a beginner.
const usualPace = 1.12, calmPace = 1.0;

/// The voice of somebody in Live Practice. The person on the screen decides whether it is a woman's or a man's; the accent is
/// the user's choice, also when they change it during the conversation. It says which word it is at, so the lips can follow.
class PartnerVoice extends LiveVoice {
  /// ARO's own voices, when they are on this phone: they have real accents, and their sounds lead the lips.
  final OwnVoice? own;
  PartnerVoice({this.own}) : super(call: true);
  String _key = '';
  bool _can = false;
  VoidCallback? _onStart;
  void Function(int char)? _onWord;

  Accent _accent(String lang) => OwnVoice.accentOf(SpeechChoice.current.accent, lang, PlatformDispatcher.instance.locale.countryCode ?? '');

  @override
  Future<void> warm([String lang = 'en']) async {
    try {
      await _prepare();
      await own?.look();
      if (own?.speaks(lang) == true) await own!.warm(_accent(lang));
    } catch (_) {/* speak() tells whether there is a voice */}
  }

  /// These words come next: the own voice makes them while others are still being said.
  void prepare(String text, {required String lang, required String person, double rate = usualPace}) {
    if (own?.speaks(lang, text) == true) own!.prepare(text, person: person, accent: _accent(lang), rate: rate);
  }

  @override
  Future<void> stop() async {
    own?.stop();
    await super.stop();
  }

  Future<bool> _choose(String lang, bool female, double rate) async {
    await _prepare();
    _tts.setStartHandler(() => _onStart?.call());
    _tts.setProgressHandler((_, start, __, ___) {
      _at = start;
      _since.reset();
      _onWord?.call(_base + start);
    });
    final voice = pickVoice(await voices(), lang, female: female, accents: SpeechChoice.current.accentsFor(lang), region: PlatformDispatcher.instance.locale.countryCode ?? '');
    if (voice == null) {
      if (!await _speaks(lang == 'pcm' ? 'en' : lang)) return false;
    } else {
      await _use(voice);
      _lang = '';
    }
    // No voice of the right kind: at least a lower or a higher one.
    final kind = voice == null ? null : voiceIsFemale(voice);
    await _tts.setPitch(kind == female ? 1 : female ? 1.12 : 0.78);
    // 0.5 is the usual speed on both systems. The phones' voices are quicker by themselves than ARO's, and an iPhone makes more
    // of every step above 0.5: they get a third of what is added.
    await _tts.setSpeechRate(rate > 1 ? 0.5 + (rate - 1) / 6 : 0.5 * rate);
    return true;
  }

  /// Says [text] and returns when it has been said or stopped. False when the phone has no voice for [lang].
  /// With one of ARO's own voices ([person] of Live Practice) [onLips] comes in place of [onStart], and [onAt] keeps the lips in time.
  Future<bool> speak(String text, {required String lang, required bool female, String person = '', double rate = usualPace, VoidCallback? onStart, void Function(int char)? onWord, void Function(String text, List<Beat> beats, double ms)? onLips, void Function(double ms)? onAt}) async {
    try {
      if (person.isNotEmpty && own?.speaks(lang, text) == true) {
        await _prepare();
        if (await own!.speak(text, person: person, accent: _accent(lang), rate: rate, onStart: onLips, onAt: onAt, onWord: onWord)) return true;
      }
      final key = '$lang $female $rate ${SpeechChoice.current.accent}';
      if (key != _key) {
        _can = await _choose(lang, female, rate);
        _key = key;
      }
      if (!_can) return false;
      _onStart = onStart;
      _onWord = onWord;
      await _aloud(text);
      return true;
    } catch (_) {
      return false;
    } finally {
      _onStart = null;
      _onWord = null;
    }
  }

  /// Other parts of the app speak with their usual voice again.
  Future<void> release() async {
    await stop();
    if (!_ready) return;
    await _tts.setPitch(1);
    await _tts.setSpeechRate(0.5);
  }
}
