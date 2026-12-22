import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:aro_phone_voice/aro_phone_voice.dart';
import 'package:corebridge_mobile/core/avatar/speech.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/voice/lips.dart';
import 'package:corebridge_mobile/core/voice/own_voice.dart';
import 'package:corebridge_mobile/core/voice/sounds.dart';
import 'package:corebridge_mobile/domain/entities/practice.dart';
import 'package:corebridge_mobile/presentation/widgets/speech_choice_sheet.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

/// Stands in for the speech model: every sound lasts 100 ms.
class _Engine extends AroPhoneVoice {
  final said = <int>[], styles = <Float32List>[];
  int loads = 0, silences = 0, goOns = 0;
  double at = 0;
  bool running = true, broken = false;
  Duration makes = Duration.zero;
  Completer<bool>? playing;
  @override
  Future<void> load(String path, {int threads = 2}) async => loads++;
  @override
  Future<PhoneSpeech> say(Int64List sounds, Float32List style, {double speed = 1}) async {
    if (broken) throw StateError('say');
    if (makes > Duration.zero) await Future<void>.delayed(makes);
    said.add(sounds.length);
    styles.add(style);
    final n = sounds.length * 2400;
    return (wave: Float32List.fromList([for (var k = 0; k < n; k++) k < 2400 || k >= n - 2400 ? 0 : 0.4 * math.sin(k / 9)]), lengths: Float32List.fromList(List.filled(sounds.length, 4.2)));
  }

  @override
  Future<bool> play(Float32List wave) {
    at = 0.02;
    return (playing = Completer()).future;
  }

  void end([bool whole = true]) {
    if (playing?.isCompleted == false) playing!.complete(whole);
  }

  @override
  Future<({double at, bool running})> where() async => (at: at, running: running);
  @override
  Future<void> goOn() async => goOns++;
  @override
  Future<void> silence() async {
    silences++;
    end(false);
  }

  @override
  Future<void> stop() async {}
  @override
  Future<void> close() async {}
}

Sounds _book(String side) => Sounds.read(utf8.decode(gzip.decode(File('assets/voice/sounds_$side.gz').readAsBytesSync())), american: side == 'us');

void main() {
  final gb = _book('gb'), us = _book('us');
  String say(String text, Accent a) => (a == Accent.american ? us : gb).of(text, a).map((s) => s.s).join();

  test('the same words sound different in every accent', () {
    expect(say('My name is Ruth.', Accent.british), 'mI nˈAm ɪz ɹˈuːθ.');
    expect(say('My name is Ruth.', Accent.nigerian), 'mI nˈem iz ɹˈut.');
    expect(say('My name is Ruth.', Accent.indian), 'mI nˈeːm ɪz ɾˈuːt.');
    expect(say('doctor', Accent.nigerian), 'dˈɔkta');
    expect(say('Wetin you dey do?', Accent.nigerian), 'wˈetin ju dˈe dˈu?');
    expect(say('Auwal', Accent.nigerian), isNot(contains('ɔː')));
  });

  test('Nigerian English says the full vowel, as people write it: too-day, mo-ment, nation-al', () {
    for (final (word, sounds) in const [
      ('today', 'tudˈe'), ('tonight', 'tunˈIt'), ('together', 'tuɡˈɛda'), ('tomorrow', 'tumˈɔɹo'), ('potato', 'potˈeto'), ('professional', 'pɹofˈɛʃɔnal'), ('position', 'pozˈiʃɔn'),
      ('moment', 'mˈomɛnt'), ('student', 'stjˈudɛnt'), ('questions', 'kwˈɛsʧɔnz'), ('region', 'ɹˈiʤɔn'), ('national', 'nˈaʃɔnal'), ('special', 'spˈɛʃal'), ('model', 'mˈɔdɛl'), ('people', 'pˈipul'),
      ('table', 'tˈebul'), ('available', 'avˈelebul'), ('company', 'kˈɔmpani'), ('government', 'ɡˈɔvamɛnt'), ('interview', 'ˈintavju'), ('message', 'mˈɛsɛʤ'), ('private', 'pɹˈIvet'),
      ('experience', 'ɛkspˈiɹiɛns'), ('serious', 'sˈiɹiɔs'), ('market', 'mˈakɛt'), ('wanted', 'wˈɔntɛd'), ('seven', 'sˈɛvɛn'), ('second', 'sˈɛkɔnd'), ('chair', 'ʧˈɛa'), ('society', 'sosˈIɛti'),
    ]) {
      expect(say(word, Accent.nigerian), sounds, reason: word);
    }
    expect(say('today', Accent.british), 'tədˈA');
    expect(say('organised', Accent.british), say('organized', Accent.british));
    expect(say('promise advise', Accent.british), isNot(contains('Iz ')));
  });

  test('numbers, money, times, short forms and capital letters are read as people say them', () {
    for (final (written, said) in const [
      ('2027', 'twenty twenty seven'), ('1905', 'nineteen oh five'), ('2008', 'two thousand and eight'), ('350', 'three hundred and fifty'), ('2,500,000', 'two million five hundred thousand'),
      ('12.5%', 'twelve point five percent'), (r'$3.50', 'three dollars fifty'), ('₦5000', 'five thousand naira'), ('3:30', 'three thirty'), ('21st', 'twenty first'), ('20th', 'twentieth'), ('007', 'zero zero seven'),
    ]) {
      expect(Sounds.numberWords(written), said, reason: written);
    }
    expect(say('Mr. Bello', Accent.british), isNot(contains('.')));
    expect(say('CV', Accent.british), 'siːvˈiː');
    expect(say('🙂 …', Accent.british).trim(), isEmpty);
  });

  test('every sound belongs to a character of the text, in order, and the model knows it', () {
    final alphabet = (jsonDecode(File('assets/voice/voices.json').readAsStringSync()) as Map)['sounds'] as Map;
    const text = 'Thanks for coming, Mr. Bello! In 2027 you want \$2,500 for YouTube ads & a CV; why, Chukwuemeka?';
    for (final a in Accent.values) {
      final s = (a == Accent.american ? us : gb).of(text, a);
      expect(s.every((x) => x.at >= 0 && x.at < text.length), isTrue);
      expect([for (var k = 1; k < s.length; k++) if (s[k].at < s[k - 1].at) s[k]], isEmpty);
      expect({for (final x in s) if (!alphabet.containsKey(x.s)) x.s}, isEmpty, reason: a.name);
    }
  });

  test('the lips: closed at p, b and m, also when it is fast; open more for a loud vowel', () {
    final sounds = [for (final (k, s) in ['m', 'ˈ', 'a', 'p', 'ə', '.'].indexed) (s: s, at: k)];
    final wave = Float32List.fromList([for (var k = 0; k < 24000; k++) k < 9600 ? 0.5 : 0.02]);
    final lips = lipsOf(sounds, [0.05, 0.025, 0.2, 0.025, 0.1, 0.3], 0.3, wave);
    expect(lips.start, closeTo(0.3 - soundLead, 1e-9));
    expect([for (final b in lips.beats) b.mouth], ['mm', 'aa', 'mm', 'ih', 'rest']);
    expect(lips.beats[2].long, greaterThan(0.7));
    expect(lips.beats.fold(0.0, (a, b) => a + b.long) / 12.5, closeTo(0.7, 1e-6), reason: 'borrowed, not added');
    expect(lips.beats[1].size, greaterThan(lips.beats[3].size));
    final track = SpeechTrack.heard('map', lips.beats, -100, 1000);
    expect(track.mouths(1000), isEmpty, reason: 'the sound begins in 100 ms');
    expect(track.mouths(1100 + 180)['aa'], greaterThan(0.7));
    // The phone says it is further: a small step at a time, a large one at once.
    track.at(200, 1280);
    expect(track.position(1280) / 12.5, closeTo(0.185, 0.001));
    track.at(600, 1280);
    expect(track.position(1280) / 12.5, closeTo(0.6, 0.001));
  });

  test('a long sentence is made in parts, a short one is not', () {
    const long = 'That is a good start, and I like how you think about it, but tell me, in your own words, what you would do if the whole plan failed in the first month?';
    final parts = OwnVoice.partsOf(long);
    expect(parts.length, greaterThan(1));
    expect(parts.map((p) => p.$2).join(), long);
    expect(parts.every((p) => long.startsWith(p.$2, p.$1)), isTrue);
    expect(OwnVoice.partsOf('Good morning, and welcome.').length, 1);
    expect(OwnVoice.partsOf('word ' * 200).every((p) => p.$2.length <= 260), isTrue);
  });

  test('everybody has a voice of their own in every accent', () {
    final names = ((jsonDecode(File('assets/voice/voices.json').readAsStringSync()) as Map)['names'] as List).toSet();
    expect(OwnVoice.cast.keys.toSet(), {for (final p in partners) p.id});
    for (final a in Accent.values) {
      expect({for (final c in OwnVoice.cast.values) c[a.index]}.length, partners.length, reason: a.name);
    }
    for (final mix in OwnVoice.cast.values.expand((c) => c)) {
      final parts = mix.split(' ');
      expect(names, containsAll([for (var k = 0; k < parts.length; k += 2) parts[k]]));
      if (parts.length > 1) expect([for (var k = 1; k < parts.length; k += 2) int.parse(parts[k])].reduce((a, b) => a + b), 10);
    }
    expect(OwnVoice.accentOf('', 'pcm', 'GB'), Accent.nigerian);
    expect(OwnVoice.accentOf('XS', 'en', 'US'), Accent.indian);
    expect(OwnVoice.accentOf('', 'en', 'US'), Accent.american);
    expect([for (final c in OwnVoice.accents) OwnVoice.nearest(c)], OwnVoice.accents);
  });

  group('the voice', () {
    late Directory home;
    late _Engine engine;
    late OwnVoice own;
    setUp(() {
      home = Directory.systemTemp.createTempSync('own_voice');
      engine = _Engine();
      own = OwnVoice(engine: engine, home: () async => home, asset: (n) async => ByteData.sublistView(File('assets/voice/$n').readAsBytesSync()))..state = OwnVoiceState.ready;
    });
    tearDown(() {
      own.dispose();
      home.deleteSync(recursive: true);
    });
    Future<void> until(bool Function() done) async {
      for (var k = 0; k < 400 && !done(); k++) {
        await Future<void>.delayed(const Duration(milliseconds: 5));
      }
      expect(done(), isTrue);
    }

    test('speaks, tells the lips and the words, and prepares the next sentence meanwhile', () async {
      final lips = <String>[], words = <int>[], at = <double>[];
      own.prepare('Good morning.', person: 'auwal', accent: Accent.nigerian);
      own.prepare('How are you?', person: 'auwal', accent: Accent.nigerian);
      final done = own.speak('Good morning.', person: 'auwal', accent: Accent.nigerian, onStart: (t, beats, ms) => lips.add('$t ${beats.length > 5} ${ms <= 0}'), onAt: at.add, onWord: words.add);
      await until(() => engine.playing != null && engine.said.length == 2);
      engine.at = 5;
      await until(() => words.length == 2);
      engine.end();
      expect(await done, isTrue);
      expect(lips, ['Good morning. true true']);
      expect(words, [0, 5]);
      expect(at, isNotEmpty);
      expect(engine.loads, 1);
      expect(engine.said.length, 2, reason: 'nothing is made twice');
    });

    test('is quiet at once, and can say the same again without making it again', () async {
      final done = own.speak('Good morning.', person: 'lena', accent: Accent.british);
      await until(() => engine.playing != null);
      own.stop();
      expect(await done, isTrue);
      expect(engine.silences, 1);
      engine.playing = null;
      final again = own.speak('Good morning.', person: 'lena', accent: Accent.british);
      await until(() => engine.playing != null);
      engine.end();
      expect(await again, isTrue);
      expect(engine.said.length, 1);
    });

    test('goes on when the phone stopped the sound by itself', () async {
      final done = own.speak('Good morning.', person: 'lena', accent: Accent.british);
      await until(() => engine.playing != null);
      engine.running = false;
      await until(() => engine.goOns > 0);
      engine.end();
      await done;
    });

    test('says no when it can’t: the phone’s voice takes over', () async {
      engine.broken = true;
      expect(await own.speak('Good morning.', person: 'lena', accent: Accent.british), isFalse);
      expect(own.speaks('fr'), isFalse);
      expect(own.speaks('en', 'Привет'), isFalse);
      expect(own.speaks('pcm', 'How far 🙂'), isTrue);
    });

    test('a phone that is too slow keeps its own voice', () async {
      engine.makes = const Duration(milliseconds: 2200);
      for (var k = 0; k < 3; k++) {
        own.prepare('Good day $k.', person: 'lena', accent: Accent.british);
      }
      for (var k = 0; k < 90 && own.state != OwnVoiceState.slow; k++) {
        await Future<void>.delayed(const Duration(milliseconds: 100));
      }
      expect(own.state, OwnVoiceState.slow);
      expect(own.speaks('en'), isFalse);
      expect(File('${home.path}/aro_voice_1.onnx.slow').existsSync(), isTrue);
    });
  });

  testWidgets('the card: download, progress with stop, ready with remove', (t) async {
    final own = OwnVoice(engine: _Engine(), home: () async => Directory.systemTemp);
    addTearDown(own.dispose);
    Future<void> show(OwnVoiceState s) async {
      own.state = s;
      await t.pumpWidget(MaterialApp(theme: AppTheme.dark(), home: Scaffold(body: OwnVoiceCard(own, key: UniqueKey()))));
      expect(t.takeException(), isNull);
    }

    await show(OwnVoiceState.missing);
    expect(find.byKey(const ValueKey('own-voice-get')), findsOneWidget);
    own.progress = 0.42;
    await show(OwnVoiceState.loading);
    expect(find.text('42%'), findsOneWidget);
    expect(find.byKey(const ValueKey('own-voice-cancel')), findsOneWidget);
    await show(OwnVoiceState.ready);
    expect(find.byKey(const ValueKey('own-voice-remove')), findsOneWidget);
    expect(find.byKey(const ValueKey('own-voice-get')), findsNothing);
  });
}
