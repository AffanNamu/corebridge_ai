// Live Practice: the conversation with stand-ins for the phone's ears and voice and for the server, and the screens.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:corebridge_mobile/core/avatar/avatar_life.dart';
import 'package:corebridge_mobile/core/avatar/speech.dart';
import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/l10n/speech_choice.dart';
import 'package:corebridge_mobile/core/network/practice_client.dart';
import 'package:corebridge_mobile/core/providers/conversation_provider.dart';
import 'package:corebridge_mobile/core/services/live_voice.dart';
import 'package:corebridge_mobile/core/services/practice_talk.dart';
import 'package:corebridge_mobile/core/services/voice_input_service.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/utils/cancel_token.dart';
import 'package:corebridge_mobile/core/providers/library_providers.dart';
import 'package:corebridge_mobile/domain/entities/aro_asset.dart';
import 'package:corebridge_mobile/domain/entities/practice.dart';
import 'package:corebridge_mobile/presentation/screens/practice_meeting_screen.dart';
import 'package:corebridge_mobile/presentation/screens/practice_screen.dart';
import 'package:corebridge_mobile/presentation/widgets/practice/avatar_view.dart';
import 'package:corebridge_mobile/presentation/widgets/speech_choice_sheet.dart';
import 'package:corebridge_mobile/presentation/widgets/studio_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';

Map<String, dynamic> _json(String name) => jsonDecode(File('test/fixtures/practice_$name.json').readAsStringSync()) as Map<String, dynamic>;
PracticeSession _session([Map<String, dynamic> more = const {}]) => PracticeSession.fromMap({..._json('session'), ...more});

class _Client extends PracticeClient {
  _Client() : super('https://test');
  final asked = <PracticeAsk>[];
  final calls = <(String, Map<String, dynamic>)>[];
  final answers = <List<String>>[];
  bool ended = false;
  Object? fail;
  Completer<void>? hold;
  List<Map<String, dynamic>> sessions = [];

  @override
  Stream<({String say, bool? ended})> ask(PracticeAsk ask, {CancelToken? cancel}) async* {
    asked.add(ask);
    if (fail != null) throw fail!;
    await hold?.future;
    for (final s in answers.isEmpty ? ['I see. ', 'What did you do next?'] : answers.removeAt(0)) {
      yield (say: s, ended: null);
    }
    yield (say: '', ended: ended);
  }

  @override
  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic> payload = const {}]) async {
    calls.add((action, payload));
    return switch (action) {
      'options' => _json('options'),
      'list' => {'sessions': sessions},
      'prepare' => {
          'setup': {'scenario': 'job_interview', 'details': {'position': 'Site engineer'}, 'language': 'en'},
          'brief': {'background': 'You are a surveyor with three years on roads.', 'facts': ['Three years on the Kaduna road', 'You led 40 people'], 'points': ['I finish on time'], 'questions': [], 'challenges': [], 'topics': [], 'focus': [], 'last_time': [], 'sources': ['Your chat']},
        },
      'start' => {'session': _json('session')},
      'finish' || 'get' => {'session': _json('feedback')},
      _ => {},
    };
  }
}

class _Ears extends VoiceInputService {
  bool on = false, allowed = true, knows = true;
  void Function(String, bool)? hear;
  @override
  Future<bool> understands(String language) async => knows;
  @override
  Future<bool> startListening({required void Function(String recognizedText, bool isFinal) onResult}) async {
    if (!allowed) return false;
    on = true;
    hear = onResult;
    return true;
  }

  @override
  Future<void> stopListening() async => on = false;
  @override
  void dispose() => on = false;
}

class _Voice extends PartnerVoice {
  final said = <String>[], female = <bool>{};
  bool can = true, released = false;
  Completer<void>? hold;
  void Function(int)? word;
  @override
  Future<bool> speak(String text, {required String lang, required bool female, String person = '', double rate = 1, void Function()? onStart, void Function(int char)? onWord, void Function(String text, List<Beat> beats, double ms)? onLips, void Function(double ms)? onAt}) async {
    if (!can) return false;
    this.female.add(female);
    said.add(text);
    word = onWord;
    onStart?.call();
    await hold?.future;
    return true;
  }

  @override
  Future<void> stop() async {
    if (hold?.isCompleted == false) hold!.complete();
  }

  @override
  Future<void> warm([String lang = 'en']) async {}
  @override
  Future<void> release() async => released = true;
}

class _Speech extends StateNotifier<SpeechChoice> implements SpeechChoiceController {
  _Speech(super.choice);
  @override
  Future<void> choose(SpeechChoice choice) async => state = choice;
}

void main() {
  late _Client client;
  late _Ears ears;
  late _Voice voice;
  setUp(() {
    client = _Client();
    ears = _Ears();
    voice = _Voice();
  });
  PracticeTalk talk([PracticeSession? s]) {
    final watch = Stopwatch()..start();
    return PracticeTalk(session: s ?? _session(), client: client, ears: ears, voice: voice, life: AvatarLife(), now: () => watch.elapsedMicroseconds / 1000 + 1, run: (r) => r());
  }

  test('an unfinished sentence gets more time', () {
    const normal = Duration(milliseconds: 1500);
    expect(pauseFor('I led the team.', normal), normal);
    expect(pauseFor('I led the team and', normal), normal * 2);
    expect(pauseFor('Na yi aiki amma', normal), normal * 2);
    expect(pauseFor('I love this band', normal), normal);
  });

  test('the phone voice: a woman or a man, on the phone, not a robot, in the right language', () {
    Map<String, String> v(String name, String locale, [Map<String, String> more = const {}]) => {'name': name, 'locale': locale, ...more};
    final android = [v('en-us-x-sfg-local', 'en-US', {'network_required': '0'}), v('en-us-x-iom-network', 'en-US', {'network_required': '1'}), v('en-us-x-iom-local', 'en-US', {'network_required': '0'}), v('fr-fr-x-frb-local', 'fr-FR', {'network_required': '0'})];
    expect(pickVoice(android, 'en', female: false)!['name'], 'en-us-x-iom-local');
    expect(pickVoice(android, 'en', female: true)!['name'], 'en-us-x-sfg-local');
    expect(pickVoice(android, 'fr', female: true)!['name'], 'fr-fr-x-frb-local'); // the only one there is
    expect(pickVoice(android, 'ha', female: true), isNull);
    final iphone = [v('Fred', 'en-US', {'gender': 'male', 'identifier': 'com.apple.speech.synthesis.voice.Fred', 'quality': 'default'}), v('Daniel', 'en-GB', {'gender': 'male', 'identifier': 'com.apple.voice.compact.en-GB.Daniel', 'quality': 'default'}), v('Samantha', 'en-US', {'gender': 'female', 'identifier': 'com.apple.voice.compact.en-US.Samantha'})];
    expect(pickVoice(iphone, 'en', female: false)!['name'], 'Daniel');
    expect([voiceIsFemale({'name': 'en-us-x-tpd-network'}), voiceIsFemale({'name': 'en-gb-x-gba-local'}), voiceIsFemale({'name': 'something'})], [false, true, null]);
  });

  testWidgets('starts, says whole sentences while they arrive, listens, and waits for the end of the answer', (tester) async {
    client.answers.add(['Good morning, I am Le', 'na. Tell me about', ' yourself.']);
    final t = talk()..begin();
    await tester.pump();
    await tester.pump();
    expect(client.asked.single.kind, 'start');
    expect(voice.said, ['Good morning, I am Lena.', 'Tell me about yourself.']);
    expect(voice.female, {true});
    expect((t.state, ears.on, ears.language), (TalkState.listening, true, 'en'));
    ears.hear!('I worked on roads and', false);
    await tester.pump(const Duration(milliseconds: 1600));
    expect(client.asked.length, 1); // "and": there is more to come
    ears.hear!('I worked on roads and bridges', false);
    await tester.pump(const Duration(milliseconds: 1600));
    await tester.pump();
    expect((client.asked.last.kind, client.asked.last.text), ('answer', 'I worked on roads and bridges'));
    expect([for (final l in t.lines) l.text], ['Good morning, I am Lena. Tell me about yourself.', 'I worked on roads and bridges', 'I see. What did you do next?']);
    expect(t.delays, hasLength(1));
    t.dispose();
    expect(voice.released, isTrue);
  });

  testWidgets('interrupting: only what was heard stays, and the server learns where the partner was cut', (tester) async {
    voice.hold = Completer();
    client.answers.add(['Good morning and welcome to our company.']);
    final t = talk()..begin();
    await tester.pump();
    await tester.pump();
    expect(t.state, TalkState.speaking);
    voice.word!(13);
    t.interrupt();
    voice.hold = null;
    await tester.pump();
    expect((t.state, t.lines.single.text, t.lines.single.cut), (TalkState.listening, 'Good morning', true));
    t.type('Sorry, one question first.');
    await tester.pump();
    await tester.pump();
    expect((client.asked.last.cut, client.asked.last.kind), ('Good morning', 'answer'));
    expect([for (final l in t.lines) l.text], ['Good morning', 'Sorry, one question first.', 'I see. What did you do next?']);
    t.dispose();
  });

  testWidgets('"I was not finished": the words that were on their way are not added', (tester) async {
    final t = talk()..begin();
    await tester.pump();
    await tester.pump();
    client.hold = Completer();
    t.type('First part');
    await tester.pump();
    expect(t.state, TalkState.thinking);
    t.interrupt();
    client.hold!.complete();
    client.hold = null;
    await tester.pump();
    t.type('second part');
    await tester.pump();
    await tester.pump();
    expect(client.asked.last.cut, '…'); // nothing of the partner's words was heard
    expect([for (final l in t.lines) l.user], [false, true, true, false]);
    t.dispose();
  });

  // The partner is saying this, and the microphone is on.
  const line = 'Good morning and welcome to our company.';
  Future<PracticeTalk> speaking(WidgetTester tester, [String words = line]) async {
    voice.hold = Completer();
    client.answers.add([words]);
    final t = talk()..begin();
    await tester.pump();
    await tester.pump();
    expect((t.state, t.hearsYou, ears.on), (TalkState.speaking, true, true));
    return t;
  }

  testWidgets('talking over the partner: it is quiet at once, and only the user\'s words are the answer', (tester) async {
    final t = await speaking(tester);
    ears.hear!('good morning and', false); // its own voice
    ears.hear!('good morning and mm-hmm', false); // somebody listening
    await tester.pump();
    expect(t.state, TalkState.speaking);
    voice.word!(13);
    ears.hear!('good morning and sorry can I ask you something first', false);
    voice.hold = null;
    await tester.pump();
    expect((t.state, t.heard), (TalkState.listening, 'sorry can I ask you something first'));
    expect((t.lines.single.text, t.lines.single.cut), ('Good morning', true));
    await tester.pump(const Duration(milliseconds: 1300));
    await tester.pump();
    expect((client.asked.last.text, client.asked.last.cut), ('sorry can I ask you something first', 'Good morning'));
    t.dispose();
  });

  testWidgets('two strange words: a moment of silence, then the same sentence again when nobody goes on', (tester) async {
    final t = await speaking(tester);
    ears.hear!('good morning and welkom', false);
    ears.hear!('good morning and welkom too', false); // the phone understood its own voice badly
    final hold = voice.hold!;
    await tester.pump();
    expect(hold.isCompleted, isTrue); // quiet
    voice.hold = Completer();
    ears.hear!('good morning and welkom too our company', false);
    await tester.pump(const Duration(milliseconds: 900));
    await tester.pump();
    expect(voice.said, [line, line]);
    expect(t.state, TalkState.speaking);
    t.dispose();
  });

  testWidgets('"wait" makes the partner quiet and is not an answer; a quick "yes" is one', (tester) async {
    final t = await speaking(tester);
    ears.hear!('good morning and welcome wait stop', false);
    await tester.pump(const Duration(milliseconds: 900));
    voice.hold = null;
    await tester.pump();
    expect((t.state, t.heard, client.asked.length), (TalkState.listening, '', 1));
    await tester.pump(const Duration(seconds: 3));
    expect(client.asked.length, 1);
    voice.hold = Completer();
    client.answers.add(['Shall we begin?']);
    t.type('I am ready');
    await tester.pump();
    await tester.pump();
    expect(t.state, TalkState.speaking);
    ears.hear!('shall we begin yes', false);
    expect(t.state, TalkState.speaking); // "yes" alone doesn't cut anybody off
    voice.hold!.complete();
    voice.hold = null;
    await tester.pump();
    await tester.pump();
    expect((t.state, t.heard), (TalkState.listening, 'yes'));
    await tester.pump(const Duration(milliseconds: 1300));
    expect(client.asked.last.text, 'yes');
    t.dispose();
  });

  testWidgets('going on after the answer was sent: "I was not finished", without a tap', (tester) async {
    final t = talk()..begin();
    await tester.pump();
    await tester.pump();
    client.hold = Completer();
    ears.hear!('I led the team.', false);
    await tester.pump(const Duration(milliseconds: 1000)); // a finished sentence is answered sooner
    expect((t.state, client.asked.last.text), (TalkState.thinking, 'I led the team.'));
    await tester.pump();
    ears.hear!('and we finished two months early', false);
    expect((t.state, t.heard), (TalkState.listening, 'and we finished two months early'));
    client.hold!.complete();
    client.hold = null;
    await tester.pump(const Duration(milliseconds: 1300));
    await tester.pump();
    expect(client.asked.last.text, 'and we finished two months early');
    t.dispose();
  });

  testWidgets('silence: the partner helps once, then the conversation pauses; going on says the question again', (tester) async {
    final t = talk()..begin();
    await tester.pump();
    await tester.pump();
    await tester.pump(const Duration(seconds: 17));
    await tester.pump();
    expect(client.asked.last.kind, 'silence');
    await tester.pump(const Duration(seconds: 91));
    expect((t.state, client.asked.length, ears.on), (TalkState.paused, 2, false));
    final seconds = t.seconds;
    await tester.pump(const Duration(seconds: 30));
    expect(t.seconds, seconds); // a pause is not practice time
    voice.said.clear();
    unawaited(t.resume());
    await tester.pump();
    await tester.pump();
    expect(voice.said, ['I see.', 'What did you do next?']);
    expect((client.asked.length, t.state), (2, TalkState.listening));
    await t.repeat(); // the same words once more, without asking the server ... and after that in other words
    await tester.pump();
    expect(client.asked.last.kind, 'repeat');
    t.dispose();
  });

  testWidgets('microphone off, a lost connection, and a phone without the language', (tester) async {
    final t = talk()..begin();
    await tester.pump();
    await tester.pump();
    t.toggleMic();
    await tester.pump();
    expect((t.state, ears.on, t.mic), (TalkState.quiet, false, false));
    t.type('An answer');
    await tester.pump();
    await tester.pump();
    expect((t.state, ears.on), (TalkState.quiet, false)); // it stays off, also while the partner spoke
    t.toggleMic();
    await tester.pump();
    expect((t.state, ears.on), (TalkState.listening, true));
    client.fail = const HttpException('The connection broke.');
    t.type('Another answer');
    await tester.pump();
    await tester.pump(const Duration(seconds: 2)); // once more by itself
    expect((client.asked.length, t.canRetry, t.notice), (4, true, 'The connection broke.'));
    final id = client.asked.last.turnId;
    client.fail = null;
    voice.can = false;
    t.retry();
    await tester.pump();
    await tester.pump();
    expect((client.asked.last.turnId, t.silent, t.caption), (id, true, 'I see.'));
    await tester.pump(const Duration(seconds: 6));
    await tester.pump(const Duration(seconds: 6));
    expect(t.lines.where((l) => l.text == 'Another answer').length, 1);
    t.dispose();
  });

  Future<void> show(WidgetTester tester, Widget screen, {Size size = const Size(390, 844), PracticeFromChat? from}) async {
    tester.view
      ..physicalSize = size * 2
      ..devicePixelRatio = 2;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ProviderScope(
      overrides: [
        practiceClientProvider.overrideWithValue(client), practiceEarsProvider.overrideWithValue(ears), practiceVoiceProvider.overrideWithValue(voice), speechChoiceProvider.overrideWith((_) => _Speech(const SpeechChoice())), practiceFromChatProvider.overrideWith((ref) => from),
      ],
      child: MaterialApp(theme: AppTheme.dark(), home: screen),
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
  }

  testWidgets('from a chat: the chat is read at once, wrong points are removed, and the conversation starts with it', (tester) async {
    await show(tester, const PracticeScreen(), from: const PracticeFromChat(chatId: 'c1', scenario: 'job_interview', messages: [(user: true, text: 'Help me prepare my interview'), (user: false, text: 'Tell me about your work.')]));
    await tester.pump();
    final (action, sent) = client.calls.firstWhere((c) => c.$1 == 'prepare');
    expect((action, sent['conversation_id'], (sent['messages'] as List).length, sent['scenario']), ('prepare', 'c1', 2, 'job_interview'));
    await tester.scrollUntilVisible(find.byTooltip('Remove: You led 40 people'), 300, scrollable: find.byType(Scrollable).first);
    await tester.ensureVisible(find.byTooltip('Remove: You led 40 people'));
    await tester.pump();
    await tester.tap(find.byTooltip('Remove: You led 40 people'));
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('practice-start')));
    for (var i = 0; i < 8; i++) {
      await tester.pump(const Duration(milliseconds: 200));
    }
    final start = client.calls.firstWhere((c) => c.$1 == 'start').$2;
    expect((start['brief'] as Map)['facts'], ['Three years on the Kaduna road']);
    expect(start['chat_id'], 'c1');
    expect((start['setup'] as Map)['details'], {'position': 'Site engineer'});
    expect(find.byKey(const ValueKey('practice-meeting')), findsOneWidget);
    expect(find.text('AI character'), findsOneWidget);
    // The end, and the feedback.
    ears.hear!('I worked three years on the Kaduna road.', false);
    await tester.pump(const Duration(milliseconds: 1600));
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('practice-end')));
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('practice-feedback')));
    await tester.pump();
    await tester.pump(const Duration(seconds: 1));
    await tester.pump(const Duration(seconds: 1));
    expect(client.calls.last.$1, 'finish');
    expect(find.text('Repeat the difficult question'), findsOneWidget);
    expect(find.textContaining('“I worked three years'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('practice-difficult')));
    await tester.pump();
    expect((client.calls.last.$2['from'] as Map)['again'], 'difficult');
    await tester.pump(const Duration(seconds: 1));
    expect(find.byKey(const ValueKey('practice-meeting')), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the meeting: typing, captions, transcript, pause in the background, on a phone, a tablet and lying down', (tester) async {
    ears.knows = false;
    await show(tester, PracticeMeetingScreen(session: _session()));
    await tester.pump();
    expect(find.textContaining('may not understand spoken English'), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('practice-keyboard')));
    await tester.pump();
    await tester.enterText(find.byKey(const ValueKey('practice-type')), 'My answer');
    await tester.testTextInput.receiveAction(TextInputAction.send);
    await tester.pump();
    await tester.pump();
    expect(client.asked.last.text, 'My answer');
    expect(find.byKey(const ValueKey('practice-caption')), findsOneWidget);
    await tester.tap(find.byKey(const ValueKey('practice-words')));
    await tester.pump();
    expect(find.textContaining('My answer'), findsWidgets);
    for (final s in const [AppLifecycleState.inactive, AppLifecycleState.hidden, AppLifecycleState.paused]) {
      tester.binding.handleAppLifecycleStateChanged(s);
    }
    await tester.pump();
    expect(ears.on, isFalse);
    for (final s in const [AppLifecycleState.hidden, AppLifecycleState.inactive, AppLifecycleState.resumed]) {
      tester.binding.handleAppLifecycleStateChanged(s);
    }
    for (final size in const [Size(1180, 820), Size(844, 390), Size(320, 568)]) {
      tester.view.physicalSize = size * 2;
      await tester.pump();
      expect(tester.takeException(), isNull, reason: '$size');
    }
    expect(find.byType(AvatarView), findsNothing); // the transcript is open on the small phone
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the voice during the conversation: a pause, the accent for this partner, and on it goes', (tester) async {
    await show(tester, PracticeMeetingScreen(session: _session()));
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('practice-voice')));
    await tester.pumpAndSettle();
    expect(find.byType(SpeechChoicePanel), findsOneWidget);
    expect(find.byKey(const ValueKey('speech-who')), findsNothing); // who speaks is on the screen
    expect(ears.on, isFalse);
    await tester.tapAt(const Offset(10, 10));
    await tester.pump(const Duration(milliseconds: 500));
    await tester.pump(const Duration(milliseconds: 500));
    expect(ears.on, isTrue);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('the first time, the voice chosen for the whole app decides who is on the screen and the language', (tester) async {
    await tester.pumpWidget(ProviderScope(
      overrides: [practiceClientProvider.overrideWithValue(client), practiceEarsProvider.overrideWithValue(ears), practiceVoiceProvider.overrideWithValue(voice), speechChoiceProvider.overrideWith((_) => _Speech(const SpeechChoice(woman: false, accent: 'NG', app: 'pcm', answer: 'pcm')))],
      child: MaterialApp(theme: AppTheme.dark(), home: const PracticeScreen()),
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.tap(find.text('Job interview'));
    await tester.pump();
    await tester.tap(find.byKey(const ValueKey('practice-start')));
    await tester.pump(const Duration(milliseconds: 300));
    final setup = client.calls.firstWhere((c) => c.$1 == 'start').$2['setup'] as Map;
    expect((setup['language'], partnerOf(setup['partner'] as String).female), ('pcm', false));
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('earlier conversations: open, still open, renamed and deleted', (tester) async {
    client.sessions = [
      {..._json('feedback'), 'summary': 'Clear facts, one answer too short.', 'hard': 1}..remove('feedback'),
      {..._json('session'), 'id': '2', 'title': 'Investor meeting'},
    ];
    client.sessions.first['chat_id'] = 'c1';
    await show(tester, const PracticeScreen());
    expect(find.textContaining('1 to practise again'), findsOneWidget);
    expect(find.textContaining('Still open'), findsOneWidget);
    await tester.tap(find.byTooltip('More for Investor meeting'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Delete'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Delete').last);
    await tester.pumpAndSettle();
    expect(client.calls.any((c) => c.$1 == 'delete' && c.$2['id'] == '2'), isTrue);
    await tester.tap(find.text('Job interview: site engineer'));
    await tester.pumpAndSettle();
    expect(find.text('Your answers'), findsOneWidget);
    await tester.tap(find.byTooltip('Back'));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('practice-new')));
    await tester.pumpAndSettle();
    expect(find.text('What do you want to practise?'), findsOneWidget);
  });

  testWidgets('back to the chat the preparation came from', (tester) async {
    final container = ProviderContainer(overrides: [practiceClientProvider.overrideWithValue(client)]);
    addTearDown(container.dispose);
    final session = PracticeSession.fromMap({..._json('feedback'), 'chat_id': 'c1'});
    final router = GoRouter(initialLocation: '/practice', routes: [
      GoRoute(path: '/chat', builder: (_, __) => const Text('the chat')),
      GoRoute(path: '/practice', builder: (context, _) => TextButton(onPressed: () => Navigator.of(context, rootNavigator: true).push(MaterialPageRoute<void>(builder: (_) => PracticeSessionScreen(session: session))), child: const Text('open'))),
    ]);
    await tester.pumpWidget(UncontrolledProviderScope(container: container, child: MaterialApp.router(theme: AppTheme.dark(), routerConfig: router)));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    await tester.ensureVisible(find.byKey(const ValueKey('practice-chat')));
    await tester.tap(find.byKey(const ValueKey('practice-chat')));
    await tester.pumpAndSettle();
    expect(find.text('the chat'), findsOneWidget);
    expect(find.byType(PracticeSessionScreen), findsNothing);
    expect(container.read(activeConversationIdProvider), 'c1');
  });

  test('the chat offers it with the kind of conversation', () {
    final hint = StudioHint.fromMap({'studio': 'practice', 'label': 'Practise it live', 'scenario': 'defence'})!;
    expect((hint.info.route, hint.scenario), ('/practice', 'defence'));
  });

  const id = '11111111-1111-4111-8111-111111111111';

  test('the chat offers an earlier practice only with a real id', () {
    final h = StudioHint.fromMap({'studio': 'practice', 'label': 'Repeat the difficult question', 'session': id, 'again': 'difficult'})!;
    expect((h.session, h.difficult), (id, true));
    final open = StudioHint.fromMap({'studio': 'practice', 'label': 'Open your feedback', 'session': id})!;
    expect((open.session, open.difficult), (id, false));
    final bad = StudioHint.fromMap({'studio': 'practice', 'label': 'x', 'session': '../x', 'again': 'difficult'})!;
    expect((bad.session, bad.difficult), (null, false));
    expect(StudioHint.fromMap({'studio': 'image', 'label': 'x', 'session': id})!.session, isNull);
  });

  Future<void> remembered(WidgetTester tester, PracticeAgain again) async {
    await tester.pumpWidget(ProviderScope(
      overrides: [
        practiceClientProvider.overrideWithValue(client), practiceEarsProvider.overrideWithValue(ears), practiceVoiceProvider.overrideWithValue(voice), practiceAgainProvider.overrideWith((ref) => again),
      ],
      child: MaterialApp(theme: AppTheme.dark(), home: const PracticeScreen()),
    ));
    for (var i = 0; i < 10; i++) {
      await tester.pump(const Duration(milliseconds: 200));
    }
  }

  testWidgets('from the chat, the difficult questions start at once and lead back to that chat', (tester) async {
    await remembered(tester, const PracticeAgain(id, difficult: true, chatId: 'c9'));
    expect(client.calls.firstWhere((c) => c.$1 == 'get').$2['id'], id);
    final starts = client.calls.where((c) => c.$1 == 'start').toList();
    expect(starts.length, 1);
    expect((starts.single.$2['from'] as Map)['again'], 'difficult');
    expect(starts.single.$2['chat_id'], 'c9');
    expect(find.byKey(const ValueKey('practice-meeting')), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('from the chat, the feedback opens with what changed since the last practice', (tester) async {
    await remembered(tester, const PracticeAgain(id));
    expect(client.calls.where((c) => c.$1 == 'start'), isEmpty);
    expect(find.byKey(const ValueKey('practice-session')), findsOneWidget);
    await tester.scrollUntilVisible(find.byKey(const ValueKey('practice-progress')), 200, scrollable: find.byType(Scrollable).last);
    expect(find.textContaining('Better: clear'), findsOneWidget);
    expect(find.text('0 of 3 strong'), findsOneWidget);
    expect(find.text('1 of 2 strong'), findsOneWidget);
    expect(find.textContaining('The level was different'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });

  testWidgets('a project becomes the preparation', (tester) async {
    await tester.pumpWidget(ProviderScope(
      overrides: [
        practiceClientProvider.overrideWithValue(client), practiceEarsProvider.overrideWithValue(ears), practiceVoiceProvider.overrideWithValue(voice),
        projectsProvider.overrideWith((ref) async => [AroProject(id: 'p1', name: 'Road job', description: 'Site engineer', updatedAt: DateTime(2026))]),
      ],
      child: MaterialApp(theme: AppTheme.dark(), home: const PracticeScreen()),
    ));
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 400));
    await tester.scrollUntilVisible(find.byKey(const ValueKey('practice-project')), 200, scrollable: find.byType(Scrollable).first);
    await tester.ensureVisible(find.byKey(const ValueKey('practice-project')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('practice-project')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('practice-project-p1')));
    await tester.pumpAndSettle();
    expect(find.widgetWithText(InputChip, 'Road job'), findsOneWidget);
    expect(find.byKey(const ValueKey('practice-project')), findsNothing);
    await tester.ensureVisible(find.byKey(const ValueKey('practice-read')));
    await tester.tap(find.byKey(const ValueKey('practice-read')));
    await tester.pumpAndSettle();
    expect(client.calls.firstWhere((c) => c.$1 == 'prepare').$2['project_id'], 'p1');
    await tester.tap(find.byKey(const ValueKey('practice-start')));
    await tester.pump(const Duration(milliseconds: 300));
    await tester.pump(const Duration(milliseconds: 300));
    expect(client.calls.firstWhere((c) => c.$1 == 'start').$2['project_id'], 'p1');
    await tester.pumpWidget(const SizedBox());
  });
}
