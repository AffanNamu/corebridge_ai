import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:isolate';
import 'dart:math' as math;

import 'package:aro_phone_voice/aro_phone_voice.dart';
import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:path_provider/path_provider.dart';

import '../avatar/speech.dart';
import 'lips.dart';
import 'sounds.dart';

final ownVoiceProvider = ChangeNotifierProvider<OwnVoice>((ref) => OwnVoice()..look());

enum OwnVoiceState { unknown, missing, loading, ready, slow }

/// A sentence that has been made: the sound, the mouth, and where every word begins (seconds, character).
typedef Spoken = ({Float32List wave, List<Beat> beats, double start, List<(double, int)> words});

/// ARO's own voices on the phone (docs/LIVE_CONVERSATIONS.md): Kokoro-82M, Apache-2.0. Unlike the phone's voices they sound
/// the same on every phone, have accents, and tell exactly when every sound is heard, so the lips can follow. The model is
/// downloaded once, when the user asks for it. Nothing that is said leaves the phone.
class OwnVoice extends ChangeNotifier {
  static const url = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX-timestamped/resolve/dd4401a9add81ac692d20e240d22ec9dda82cc29/onnx/model_quantized.onnx';
  static const size = 92361055, sha = 'c0c02b3299fd97c34ea92a98e6d41eaa1a739c8f77bf685aac34bd7b34c1132c';

  final AroPhoneVoice engine;
  final Future<Directory> Function() _home;
  final Future<ByteData> Function(String name) _asset;
  final Duration restAfter;
  OwnVoice({this.engine = const AroPhoneVoice(), Future<Directory> Function()? home, Future<ByteData> Function(String)? asset, this.restAfter = const Duration(minutes: 2)})
      : _home = home ?? getApplicationSupportDirectory,
        _asset = asset ?? ((name) => rootBundle.load('assets/voice/$name'));

  OwnVoiceState state = OwnVoiceState.unknown;

  /// 0 to 1 while the model is being downloaded.
  double progress = 0;
  String error = '';
  bool _cancel = false, _closed = false;
  Future<void>? _looking, _loaded;

  bool get ready => state == OwnVoiceState.ready;

  void _set(OwnVoiceState s) {
    if (_closed) return;
    state = s;
    notifyListeners();
  }

  Future<File> _file([String end = '']) async => File('${(await _home()).path}/aro_voice_1.onnx$end');

  /// Whether the model is on this phone.
  Future<void> look() => _looking ??= () async {
        try {
          final f = await _file();
          final there = f.existsSync() && f.lengthSync() == size;
          if (state == OwnVoiceState.unknown) _set(!there ? OwnVoiceState.missing : (await _file('.slow')).existsSync() ? OwnVoiceState.slow : OwnVoiceState.ready);
        } catch (_) {
          _set(OwnVoiceState.missing);
        }
      }();

  /// Fetches the model. A broken download goes on where it stopped.
  Future<void> download() async {
    if (state == OwnVoiceState.loading || state == OwnVoiceState.ready) return;
    _cancel = false;
    error = '';
    progress = 0;
    _set(OwnVoiceState.loading);
    final http = HttpClient()..connectionTimeout = const Duration(seconds: 20);
    IOSink? out;
    try {
      final part = await _file('.part');
      var have = part.existsSync() ? part.lengthSync() : 0;
      if (have > size) {
        part.deleteSync();
        have = 0;
      }
      if (have < size) {
        final ask = await http.getUrl(Uri.parse(url));
        if (have > 0) ask.headers.set(HttpHeaders.rangeHeader, 'bytes=$have-');
        final answer = await ask.close();
        if (answer.statusCode != 200 && answer.statusCode != 206) throw HttpException('${answer.statusCode}');
        if (answer.statusCode == 200) have = 0;
        out = part.openWrite(mode: have > 0 ? FileMode.append : FileMode.write);
        await out.addStream(answer.timeout(const Duration(seconds: 30)).map((bytes) {
          if (_cancel) throw const _Stopped();
          have += bytes.length;
          final p = have / size;
          if (p - progress >= 0.01) {
            progress = p;
            if (!_closed) notifyListeners();
          }
          return bytes;
        }));
        await out.close();
        out = null;
      }
      // Never run a file that is not exactly the one we tested.
      if (part.lengthSync() != size || '${await sha256.bind(part.openRead()).first}' != sha) {
        part.deleteSync();
        throw const FormatException();
      }
      final slow = await _file('.slow');
      if (slow.existsSync()) slow.deleteSync();
      part.renameSync((await _file()).path);
      _set(OwnVoiceState.ready);
    } on _Stopped {
      _set(OwnVoiceState.missing);
    } catch (_) {
      error = 'The download stopped. Check your connection and the free space on your phone, then try again.';
      _set(OwnVoiceState.missing);
    } finally {
      await out?.close().catchError((_) {});
      http.close(force: true);
    }
  }

  void cancelDownload() => _cancel = true;

  Future<void> remove() async {
    await rest();
    for (final end in ['', '.part', '.slow']) {
      final f = await _file(end);
      if (f.existsSync()) f.deleteSync();
    }
    _set(OwnVoiceState.missing);
  }

  // ── the voice ──

  static final _latin = RegExp(r'[A-Za-zÀ-ɏ]'), _other = RegExp(r'[^\x00-\u024F\u2000-\u20BF]');

  /// English and Pidgin, on a phone that has the model.
  bool speaks(String lang, [String text = 'a']) => ready && (lang == 'pcm' || lang.split('-').first == 'en') && _latin.hasMatch(text) && !_other.hasMatch(text.replaceAll(_emoji, ''));
  static final _emoji = RegExp(r'[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]', unicode: true);

  static Accent accentOf(String choice, String lang, String region) => switch (choice) {
        'NG' || 'XF' || 'GH' || 'KE' || 'TZ' || 'ZA' => Accent.nigerian,
        'IN' || 'XS' || 'PK' || 'BD' || 'LK' => Accent.indian,
        'US' || 'CA' || 'PH' => Accent.american,
        '' => lang == 'pcm' ? Accent.nigerian : const {'US', 'CA', 'PH'}.contains(region) ? Accent.american : Accent.british,
        _ => Accent.british,
      };

  /// The accents these voices have, as codes of [SpeechChoice].
  static const accents = {'GB', 'US', 'NG', 'IN'};
  static String nearest(String choice) => const ['US', 'GB', 'NG', 'IN'][accentOf(choice, 'en', '').index];

  /// Everybody in Live Practice has a voice of their own in every accent, mixed from the model's voices.
  static const cast = <String, List<String>>{
    //         american      british                    nigerian                      indian
    'lena': ['af_heart', 'bf_emma', 'bf_emma 5 pf_dora 5', 'hf_alpha'],
    'grace': ['af_kore', 'bf_isabella', 'bf_isabella 6 af_kore 4', 'hf_beta 6 bf_isabella 4'],
    'clara': ['af_bella', 'bf_emma 4 af_sarah 6', 'bf_emma 4 if_sara 6', 'hf_beta'],
    'ruth': ['af_sarah', 'bf_isabella 5 af_bella 5', 'bf_emma 5 hf_alpha 5', 'hf_alpha 6 bf_emma 4'],
    'daniel': ['am_michael', 'bm_george', 'bm_george 5 pm_alex 5', 'hm_omega'],
    'victor': ['am_fenrir', 'bm_fable', 'bm_george 4 am_fenrir 6', 'hm_psi'],
    'auwal': ['am_michael 5 am_fenrir 5', 'bm_george 5 bm_fable 5', 'bm_fable 5 am_michael 5', 'hm_omega 5 hm_psi 5'],
  };

  Map<String, dynamic>? _about;
  Float32List? _voices;
  final _books = <bool, Sounds>{};
  Timer? _tired;

  Future<void> _load() => _loaded ??= () async {
        final about = jsonDecode(utf8.decode(Uint8List.sublistView(await _asset('voices.json')))) as Map<String, dynamic>;
        final half = await _asset('voices.bin');
        final voices = Float32List(half.lengthInBytes ~/ 2);
        for (var k = 0; k < voices.length; k++) {
          voices[k] = _float(half.getUint16(k * 2, Endian.little));
        }
        await engine.load((await _file()).path, threads: Platform.numberOfProcessors >= 8 && Platform.isAndroid ? 4 : 2);
        _about = about;
        _voices = voices;
      }().catchError((Object e) {
        _loaded = null;
        throw e;
      });

  static double _float(int h) {
    final e = (h >> 10) & 31, m = h & 1023, v = e == 0 ? m * 5.960464477539063e-8 : (1 + m / 1024) * math.pow(2, e - 15);
    return (h & 0x8000 == 0 ? v : -v).toDouble();
  }

  Future<Sounds> _book(bool american) async {
    if (_books[american] case final b?) return b;
    final data = Uint8List.sublistView(await _asset(american ? 'sounds_us.gz' : 'sounds_gb.gz'));
    return _books[american] = await Isolate.run(() => Sounds.read(utf8.decode(gzip.decode(data)), american: american));
  }

  /// Gets ready, so that the first words come sooner.
  Future<void> warm(Accent accent) async {
    await look();
    if (!ready) return;
    _tired?.cancel();
    await _load();
    await _book(accent == Accent.american);
    _tire();
  }

  /// The model needs memory: after a while without words it goes.
  void _tire() {
    _tired?.cancel();
    if (!_closed) _tired = Timer(restAfter, rest);
  }

  Future<void> rest() async {
    _tired?.cancel();
    if (_loaded == null) return;
    stop();
    _made.clear();
    _loaded = null;
    _voices = null;
    _books.clear();
    await engine.close();
  }

  Float32List _style(String mix, int sounds) {
    final a = _about!, names = (a['names'] as List).cast<String>(), rows = a['rows'] as int, row = math.min(rows - 1, sounds ~/ (a['step'] as int));
    final parts = mix.split(' '), out = Float32List(256);
    for (var k = 0; k < parts.length; k += 2) {
      final share = parts.length == 1 ? 1.0 : int.parse(parts[k + 1]) / 10, from = (names.indexOf(parts[k]) * rows + row) * 256;
      for (var i = 0; i < 256; i++) {
        out[i] += _voices![from + i] * share;
      }
    }
    return out;
  }

  final _made = <String, Future<Spoken?>>{};
  Future<void> _line = Future.value();
  int _wish = 0;
  double _pace = 0;
  int _paces = 0;

  /// Makes a part of a sentence ([from] is its place in the whole text) before it is needed.
  Future<Spoken?> _make(String text, int from, String person, Accent accent, double rate) {
    final key = '$person ${accent.name} $rate $from $text';
    if (_made[key] case final there?) return there;
    final wish = _wish;
    final job = _line.then((_) async {
      if (wish != _wish || !ready) return null;
      await _load();
      final sounds = (await _book(accent == Accent.american)).of(text, accent);
      final alphabet = _about!['sounds'] as Map<String, dynamic>;
      final said = [for (final s in sounds) if (alphabet.containsKey(s.s)) (s: s.s, at: s.at + from)].take(500).toList();
      if (said.isEmpty) return null;
      final watch = Stopwatch()..start();
      final voice = (cast[person] ?? cast['lena']!)[accent.index];
      final made = await engine.say(Int64List.fromList([0, for (final s in said) alphabet[s.s] as int, 0]), _style(voice, said.length), speed: rate);
      unawaited(_judge(watch.elapsedMicroseconds / 1e6, made.wave.length / 24000));
      return _spoken(said, made);
    }).onError((_, __) => null);
    _line = job.then((_) {});
    _made[key] = job;
    job.then((s) { if (s == null) _made.remove(key); });
    if (_made.length > 12) _made.remove(_made.keys.first);
    return job;
  }

  /// A phone that needs longer to make the words than to say them would stammer: it keeps its own voice.
  Future<void> _judge(double took, double long) async {
    if (long < 1.5) return;
    _pace = _paces++ == 0 ? took / long : _pace * 0.6 + took / long * 0.4;
    if (_paces < 3 || _pace < 0.9) return;
    _set(OwnVoiceState.slow);
    try {
      (await _file('.slow')).writeAsStringSync(_pace.toStringAsFixed(2));
    } catch (_) {/* it is found out again next time */}
  }

  static Spoken _spoken(List<Sound> said, PhoneSpeech made) {
    // The model rounds its lengths to whole steps of 25 ms.
    final long = [for (final l in made.lengths) math.max(1, l.roundToDouble()) * 0.025];
    final lips = lipsOf(said, long.sublist(1, 1 + said.length), long.first, made.wave);
    // Without the silence before and after the words.
    var first = 0, last = made.wave.length - 1;
    var loud = 0.0;
    for (final x in made.wave) {
      loud = math.max(loud, x.abs());
    }
    while (first < last && made.wave[first].abs() < loud * 0.02) {
      first++;
    }
    while (last > first && made.wave[last].abs() < loud * 0.02) {
      last--;
    }
    final stop = '.!?…'.contains(said.last.s);
    first = math.max(0, math.min(first, (lips.start * 24000).round()) - 720);
    last = math.min(made.wave.length, last + (stop ? 5000 : 1700));
    final wave = Float32List.sublistView(made.wave, first, last), gain = loud == 0 ? 1.0 : math.min(2.0, 0.85 / loud);
    final out = Float32List(wave.length);
    for (var k = 0; k < out.length; k++) {
      out[k] = wave[k] * gain;
    }
    final words = <(double, int)>[];
    var t = long.first - soundLead - first / 24000;
    for (var k = 0; k < said.length; k++) {
      if ((k == 0 || said[k - 1].s == ' ') && said[k].s != ' ') words.add((math.max(0, t), said[k].at));
      t += long[k + 1];
    }
    return (wave: out, beats: lips.beats, start: lips.start - first / 24000, words: words);
  }

  static final _breath = RegExp(r'[,;:.!?…—–]["”)]?\s+');

  /// A long sentence is made in parts, so that its first words come soon.
  static List<(int, String)> partsOf(String text) {
    final out = <(int, String)>[];
    var from = 0;
    void cut(int to) {
      out.add((from, text.substring(from, to)));
      from = to;
    }

    if (text.length > 90) {
      for (final m in _breath.allMatches(text)) {
        if (m.end - from >= (out.isEmpty ? 24 : 70) && text.length - m.end >= 20) cut(m.end);
      }
    }
    while (text.length - from > 260) {
      final gap = text.lastIndexOf(' ', from + 220);
      cut(gap <= from ? from + 220 : gap + 1);
    }
    if (from < text.length) cut(text.length);
    return out;
  }

  /// Makes the words that come next while others are still being said.
  void prepare(String text, {required String person, required Accent accent, double rate = 1}) {
    if (!ready) return;
    for (final (from, part) in partsOf(text)) {
      _make(part, from, person, accent, rate);
    }
  }

  /// Says [text]; returns when it was said or stopped. False when it can't.
  /// [onStart] comes with the first sound of every part: the mouths, and the text up to the end of the part.
  /// [onAt] tells several times a second how many milliseconds of the part have been heard.
  Future<bool> speak(String text, {required String person, required Accent accent, double rate = 1, void Function(String text, List<Beat> beats, double ms)? onStart, void Function(double ms)? onAt, void Function(int char)? onWord}) async {
    final wish = _wish, parts = partsOf(text);
    _tired?.cancel();
    prepare(text, person: person, accent: accent, rate: rate);
    try {
      for (final (from, part) in parts) {
        final s = await _make(part, from, person, accent, rate);
        if (wish != _wish) return true;
        if (s == null) return from > 0;
        if (!await _play(s, wish, () => onStart?.call(text.substring(0, from + part.length), s.beats, 0 - s.start * 1000), (ms) => onAt?.call(ms - s.start * 1000), onWord)) return wish != _wish;
      }
      return true;
    } finally {
      _tire();
    }
  }

  Future<bool> _play(Spoken s, int wish, VoidCallback begin, void Function(double ms) at, void Function(int char)? onWord) async {
    var begun = false, word = 0, asking = false, last = -1.0, still = 0, over = false;
    final end = engine.play(s.wave).whenComplete(() => over = true);
    Future<void> look() async {
      if (asking || over || wish != _wish) return;
      asking = true;
      try {
        final w = await engine.where();
        if (over || wish != _wish) return;
        if (w.at > 0 && !begun) {
          begun = true;
          begin();
        }
        if (begun) at(w.at * 1000);
        while (word < s.words.length && s.words[word].$1 <= w.at) {
          onWord?.call(s.words[word++].$2);
        }
        // On the iPhone a new listening session can stop the sound without a sign.
        still = w.at == last ? still + 1 : 0;
        last = w.at;
        if (still >= 8 && !w.running) {
          still = 0;
          await engine.goOn();
        }
      } catch (_) {/* the next look */} finally {
        asking = false;
      }
    }

    final eyes = Timer.periodic(const Duration(milliseconds: 40), (_) => look());
    try {
      return await end.timeout(Duration(milliseconds: s.wave.length ~/ 24 + 6000), onTimeout: () async {
        await engine.silence();
        return true;
      });
    } catch (_) {
      return false;
    } finally {
      eyes.cancel();
    }
  }

  /// Quiet at once. What has been made stays for a moment: after a short stop the same words may be said again.
  void stop() {
    _wish++;
    if (_loaded == null) return;
    engine.stop().ignore();
    engine.silence().ignore();
  }

  @override
  void dispose() {
    _cancel = true;
    unawaited(rest());
    _closed = true;
    super.dispose();
  }
}

class _Stopped implements Exception {
  const _Stopped();
}
