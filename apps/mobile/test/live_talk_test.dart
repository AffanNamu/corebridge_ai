// ARO Live: the conversation with stand-ins for the phone's ears, voice and camera, and the screen with its three buttons.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math' show Point;
import 'dart:typed_data';

import 'package:camera_platform_interface/camera_platform_interface.dart';
import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/visual_client.dart';
import 'package:corebridge_mobile/core/services/live_talk.dart';
import 'package:corebridge_mobile/core/services/live_voice.dart';
import 'package:corebridge_mobile/core/services/voice_input_service.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/utils/cancel_token.dart';
import 'package:corebridge_mobile/domain/entities/visual_project.dart';
import 'package:corebridge_mobile/presentation/screens/live_screen.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart' show PlatformException;
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:plugin_platform_interface/plugin_platform_interface.dart';

VisualProject _project() => VisualProject.fromMap(jsonDecode(File('test/fixtures/visual_project.json').readAsStringSync()) as Map<String, dynamic>);

class _Client extends VisualClient {
  _Client() : super('https://test');
  final asked = <({String? id, String text, int pictures, bool watching, int said})>[];
  final firsts = <({bool first, String lang})>[];
  String? studio;
  List<VisualEvent> next = const [VisualEvent('live', text: 'talk', lang: 'en'), VisualEvent('say', text: 'That is a kettle. It holds 1.7 li'), VisualEvent('say', text: 'tres. '), VisualEvent('say', text: 'Shall I go on?')];
  Object? fail;
  Completer<void>? wait;
  int readies = 0;
  @override
  Future<void> ready() async => readies++;

  @override
  Stream<VisualEvent> live(VisualAsk ask, {String? id, List<({bool user, String text})> said = const [], bool watching = false, bool first = false, String lang = '', String? studio, CancelToken? cancel}) async* {
    firsts.add((first: first, lang: lang));
    this.studio = studio;
    asked.add((id: id, text: ask.message, pictures: ask.pictures.length, watching: watching, said: said.length));
    if (wait != null) await Future.any([wait!.future, _gone(cancel)]);
    if (cancel?.isCancelled == true) return;
    if (fail != null) throw fail!;
    for (final e in next) {
      yield e;
    }
  }
}

Future<void> _gone(CancelToken? c) {
  final done = Completer<void>();
  c?.onCancel(done.complete);
  return done.future;
}

class _Ears extends VoiceInputService {
  bool on = false, allowed = true;
  int sessions = 0;
  void Function(String, bool)? hear;
  @override
  Future<bool> startListening({required void Function(String recognizedText, bool isFinal) onResult}) async {
    if (!allowed) return false;
    if (on) throw StateError('still listening');
    on = true;
    sessions++;
    hear = onResult;
    return true;
  }

  @override
  Future<void> stopListening() async => on = false;
  @override
  void dispose() => on = false;
}

class _Voice extends LiveVoice {
  final _Ears ears;
  _Voice(this.ears);
  final said = <String>[];
  bool can = true, heardItself = false;
  int stops = 0;
  Completer<void>? hold;
  @override
  Future<void> warm() async {}
  @override
  Future<bool> say(String text, {String lang = ''}) async {
    if (!can) return false;
    if (ears.on) heardItself = true;
    said.add(text.trim());
    await hold?.future;
    return true;
  }

  @override
  Future<void> stop() async {
    stops++;
    if (hold?.isCompleted == false) hold!.complete();
  }
}

class _Camera extends CameraPlatform with MockPlatformInterfaceMixin {
  final log = <String>[];
  final frames = StreamController<CameraImageData>.broadcast();
  final zooms = <double>[];
  final focused = <Point<double>>[];
  PlatformException? deny;
  int open = 0;
  @override
  Future<List<CameraDescription>> availableCameras() async => const [CameraDescription(name: 'back', lensDirection: CameraLensDirection.back, sensorOrientation: 0)];
  @override
  Future<int> createCameraWithSettings(CameraDescription d, MediaSettings s) async {
    if (deny != null) throw deny!;
    expect(s.enableAudio, isFalse);
    log.add('on');
    return ++open;
  }

  @override
  Future<void> initializeCamera(int id, {ImageFormatGroup imageFormatGroup = ImageFormatGroup.unknown}) async {}
  @override
  Stream<CameraInitializedEvent> onCameraInitialized(int id) => Stream.value(CameraInitializedEvent(id, 400, 300, ExposureMode.auto, true, FocusMode.auto, true));
  @override
  Stream<CameraErrorEvent> onCameraError(int id) => StreamController<CameraErrorEvent>().stream;
  @override
  Stream<CameraClosingEvent> onCameraClosing(int id) => const Stream.empty();
  @override
  Stream<DeviceOrientationChangedEvent> onDeviceOrientationChanged() => const Stream.empty();
  @override
  Future<void> setFlashMode(int id, FlashMode mode) async {
    if (mode == FlashMode.torch) log.add('light');
  }

  @override
  Future<void> setZoomLevel(int id, double zoom) async => zooms.add(zoom);
  @override
  Future<void> setFocusPoint(int id, Point<double>? point) async => focused.add(point!);
  @override
  Future<void> setExposurePoint(int id, Point<double>? point) async {}
  @override
  Future<double> getMinZoomLevel(int id) async => 1;
  @override
  Future<double> getMaxZoomLevel(int id) async => 8;
  @override
  bool supportsImageStreaming() => true;
  @override
  Stream<CameraImageData> onStreamedFrameAvailable(int id, {CameraImageStreamOptions? options}) => frames.stream;
  @override
  Future<XFile> takePicture(int id) async {
    log.add('picture');
    return XFile.fromData(Uint8List.fromList([0xFF, 0xD8, 0xFF, 0xD9]), mimeType: 'image/jpeg');
  }

  @override
  Widget buildPreview(int id) => const ColoredBox(color: Colors.blueGrey);
  @override
  Future<void> dispose(int id) async => log.add('off');
}

void main() {
  late _Client client;
  late _Ears ears;
  late _Voice voice;
  late LiveTalk talk;
  setUp(() {
    client = _Client();
    ears = _Ears();
    voice = _Voice(ears);
    talk = LiveTalk(client: client, ears: ears, voice: voice, run: (r) => r());
  });

  Future<void> say(WidgetTester t, String words) async {
    ears.hear!(words, false);
    await t.pump(const Duration(seconds: 2));
    await t.pump();
  }

  testWidgets('listens, waits for the end of the sentence, answers whole sentences aloud, and listens again', (t) async {
    await talk.listen();
    ears.hear!('what is', false);
    await t.pump(const Duration(milliseconds: 900));
    expect(client.asked, isEmpty, reason: 'a short pause is not the end');
    await say(t, 'what is this');
    expect(client.asked.single, (id: null, text: 'what is this', pictures: 0, watching: false, said: 0));
    expect(voice.said, ['That is a kettle.', 'It holds 1.7 litres.', 'Shall I go on?']);
    expect(talk.state, LiveState.listening);
    expect(ears.on, isTrue);
    await say(t, 'yes');
    expect(client.asked.last.said, 2, reason: 'ARO knows what was said before');
    expect(client.readies, 1);
    // A finished sentence needs a shorter wait.
    ears.hear!('How are you doing?', false);
    await t.pump(const Duration(milliseconds: 700));
    expect(client.asked.last.text, 'How are you doing?');
    talk.dispose();
  });

  testWidgets('the user goes on while ARO thinks: the words belong to the same question', (t) async {
    client.wait = Completer();
    await talk.listen();
    await say(t, 'what is this');
    expect((talk.state, ears.on), (LiveState.thinking, true));
    ears.hear!('mm-hmm', false);
    expect(talk.state, LiveState.thinking);
    ears.hear!('on the left', false);
    expect((talk.state, talk.heard), (LiveState.listening, 'what is this on the left'));
    client.wait = null;
    await t.pump(const Duration(seconds: 2));
    await t.pump();
    expect((client.asked.last.text, client.asked.last.said), ('what is this on the left', 0));
    expect(client.asked, hasLength(2));
    talk.dispose();
  });

  testWidgets('the user talks while ARO speaks: it is quiet at once, hears them out, and answers that', (t) async {
    voice.hold = Completer();
    await talk.listen();
    await say(t, 'what is this');
    expect((talk.state, ears.on), (LiveState.speaking, true));
    ears.hear!('that is a kettle', false);
    expect(talk.state, LiveState.speaking, reason: 'that was ARO itself');
    final stops = voice.stops;
    ears.hear!('that is a kettle wait how much', false);
    expect((voice.stops, talk.state, talk.heard), (stops + 1, LiveState.listening, 'wait how much'));
    await t.pump(const Duration(milliseconds: 500));
    ears.hear!('that is a kettle wait how much does it cost', false);
    await t.pump(const Duration(milliseconds: 900));
    expect(client.asked, hasLength(1), reason: 'it waits until the user has finished');
    await t.pump(const Duration(milliseconds: 100));
    await t.pump();
    expect((client.asked.last.text, client.asked.last.said), ('wait how much does it cost', 2), reason: 'the old question and how far ARO came');
    expect(voice.said.take(2), ['That is a kettle.', 'That is a kettle.'], reason: 'the rest of the old answer is never said');
    talk.dispose();
  });

  testWidgets('"stop" is only that: ARO is quiet and listens', (t) async {
    voice.hold = Completer();
    await talk.listen();
    await say(t, 'what is this');
    ears.hear!('that is a stop', false);
    await t.pump(const Duration(seconds: 2));
    expect((talk.state, talk.heard, client.asked.length, ears.on), (LiveState.listening, '', 1, true));
    talk.dispose();
  });

  testWidgets('its own voice, badly heard: the sentence goes on, and after two times the microphone rests while it speaks', (t) async {
    client.next = const [VisualEvent('live', text: 'talk', lang: 'en'), VisualEvent('say', text: 'That is a kettle for boiling water. ')];
    voice.hold = Completer();
    await talk.listen();
    await say(t, 'what is this');
    for (var i = 1; i <= 2; i++) {
      ears.hear!('that is a kettle four boy ling water', false);
      await t.pump();
      ears.hear!('that is a kettle hit knives boiling water', false);
      expect(talk.state, LiveState.speaking);
      voice.hold = Completer();
      await t.pump(const Duration(seconds: 1));
      expect(voice.said, List.filled(i + 1, 'That is a kettle for boiling water.'));
      expect(ears.on, i == 1);
    }
    expect(talk.hearsYou, isFalse);
    voice.hold!.complete();
    await t.pump();
    await t.pump();
    expect((talk.state, ears.on), (LiveState.listening, true));
    talk.dispose();
  });

  testWidgets('a quick "yes" to a question is not lost, and another language keeps the microphone off', (t) async {
    voice.hold = Completer();
    client.next = const [VisualEvent('live', text: 'talk', lang: 'en'), VisualEvent('say', text: 'Shall I go on?')];
    await talk.listen();
    await say(t, 'what is this');
    ears.hear!('shall I go on yes', false);
    voice.hold!.complete();
    voice.hold = null;
    await t.pump();
    expect((talk.state, talk.heard), (LiveState.listening, 'yes'));
    voice.hold = Completer();
    client.next = const [VisualEvent('live', text: 'talk', lang: 'fr'), VisualEvent('say', text: 'Bonjour à vous. ')];
    await t.pump(const Duration(seconds: 1));
    await t.pump();
    expect((client.asked.last.text, talk.state, ears.on), ('yes', LiveState.speaking, false));
    talk.dispose();
  });

  testWidgets('it never stays on "Thinking": after half a minute it says so, aloud too', (t) async {
    client.wait = Completer();
    await talk.listen();
    await say(t, 'how are you doing');
    await t.pump(const Duration(seconds: 27));
    expect(talk.state, LiveState.thinking);
    await t.pump(const Duration(seconds: 3));
    await t.pump();
    expect((talk.state, talk.notice), (LiveState.listening, 'ARO took too long to answer. Say it again.'));
    expect(voice.said.single, contains('Please say it again'));
    talk.dispose();
  });

  testWidgets('work that needs time begins with a word at once', (t) async {
    client.next = [const VisualEvent('live', text: 'work', category: 'electronics', lang: 'en', moment: 'Okay, let me look at that.'), VisualEvent('result', text: 'Look at the fuse.', lang: 'en', project: _project())];
    await talk.listen();
    await say(t, 'it is dead');
    expect(voice.said, ['Okay, let me look at that.', 'Look at the fuse.']);
    talk.dispose();
  });

  testWidgets('a tap stops ARO in the middle; an old answer never comes back', (t) async {
    voice.hold = Completer();
    await talk.listen();
    await say(t, 'what is this');
    expect(talk.state, LiveState.speaking);
    await talk.interrupt();
    await t.pump();
    expect(voice.said, ['That is a kettle.']);
    expect(talk.state, LiveState.listening);
    talk.dispose();
  });

  testWidgets('real work moves into a project: the checked answer is spoken, and the talk goes on there', (t) async {
    client.next = [
      const VisualEvent('live', text: 'work', category: 'electronics', lang: 'en'), const VisualEvent('project', text: 'p1'),
      const VisualEvent('say', text: 'Measure 3.3 V. '), VisualEvent('result', text: 'Measure 3.3 volts.', lang: 'en', project: _project()),
    ];
    await talk.listen();
    await say(t, 'my board is dead');
    expect((talk.projectId, talk.category), ('p1', 'electronics'));
    expect(voice.said, ['Measure 3.3 volts.']);
    await say(t, 'I measured 3.2 volts');
    expect(client.asked.last.id, 'p1');
    talk.picture = () async => VisualPicture(Uint8List(3), 'image/jpeg');
    // It goes on looking by itself, knows the project, and the work on the screen stays.
    client.next = const [VisualEvent('live', text: 'talk', lang: 'en'), VisualEvent('say', text: 'Now I see the fuse.')];
    await talk.look();
    await t.pump();
    expect((client.asked.last.id, client.asked.last.watching), ('p1', true));
    expect(voice.said.last, 'Now I see the fuse.');
    expect((talk.projectId, talk.category), ('p1', 'electronics'));
    talk.dispose();
  });

  testWidgets('when the camera shows something new ARO says it; the user always goes first', (t) async {
    talk.picture = () async => VisualPicture(Uint8List(3), 'image/jpeg');
    await talk.listen();
    client.next = const [VisualEvent('live', text: 'quiet')];
    await talk.look();
    expect(client.asked.single.watching, isTrue);
    expect(voice.said, isEmpty);
    expect((talk.state, ears.on), (LiveState.listening, true));
    client.next = const [VisualEvent('live', text: 'talk', lang: 'en'), VisualEvent('say', text: 'Now I see a toaster.')];
    await talk.look();
    await t.pump();
    expect(voice.said, ['Now I see a toaster.']);
    ears.hear!('wait', false);
    expect(talk.mayLook, isFalse);
    talk.dispose();
  });

  testWidgets('the camera goes on and ARO speaks first; it can be answered or talked over', (t) async {
    talk.picture = () async => VisualPicture(Uint8List(3), 'image/jpeg');
    await talk.listen();
    client.next = const [VisualEvent('live', text: 'talk', lang: 'en'), VisualEvent('say', text: 'I see a green board. What is wrong with it?')];
    await talk.look(first: true);
    await t.pump();
    expect(client.asked.single.watching, isTrue);
    expect(client.firsts.single.first, isTrue);
    expect(client.firsts.single.lang, isNotEmpty);
    expect(voice.said, ['I see a green board.', 'What is wrong with it?']);
    expect((talk.state, talk.firstLook), (LiveState.listening, false));
    client.next = const [VisualEvent('live', text: 'talk', lang: 'en'), VisualEvent('say', text: 'Is the fuse whole?')];
    await say(t, 'it is dead');
    expect((client.asked.last.said, client.asked.last.watching), (1, false), reason: 'ARO knows what it said first');
    // Without a microphone it still looks and speaks, and says why it can't hear.
    ears.allowed = false;
    await talk.listen();
    await talk.look(first: true);
    expect(talk.notice, contains('Allow the microphone'));
    client.fail = const HttpException('Busy.');
    await talk.look(first: true);
    expect(talk.notice, 'Busy.', reason: 'silence after a tap would look broken');
    talk.dispose();
  });

  testWidgets('problems are said in plain words and the talk goes on', (t) async {
    client.fail = const HttpException('The model is busy.');
    await talk.listen();
    await say(t, 'hello');
    expect((talk.notice, talk.state), ('The model is busy.', LiveState.listening));
    client.fail = null;
    voice.can = false;
    await say(t, 'hello');
    expect(talk.answer, contains('kettle'));
    expect(talk.notice, contains('no voice for this language'));
    await t.pump(const Duration(minutes: 3));
    expect((talk.state, ears.on), (LiveState.quiet, false), reason: 'the microphone does not stay on for nothing');
    ears.allowed = false;
    await talk.listen();
    expect(talk.notice, contains('Allow the microphone'));
    talk.dispose();
  });

  testWidgets('live camera: one tap, and ARO looks, speaks and listens; zoom, focus, light and typing are there', (t) async {
    t.view.physicalSize = const Size(390 * 3, 780 * 3);
    t.view.devicePixelRatio = 3;
    addTearDown(t.view.reset);
    final camera = _Camera();
    CameraPlatform.instance = camera;
    client.next = const [VisualEvent('live', text: 'talk', lang: 'en'), VisualEvent('say', text: 'I see a kettle. Does it leak?')];
    Future<void> settle() async {
      for (var i = 0; i < 10; i++) {
        await t.pump(const Duration(milliseconds: 200));
      }
    }
    await t.pumpWidget(ProviderScope(
      overrides: [visualClientProvider.overrideWithValue(client), liveEarsProvider.overrideWith((_) => ears), liveVoiceProvider.overrideWith((_) => voice)],
      child: MaterialApp(theme: AppTheme.light(), home: const LiveScreen(video: true)),
    ));
    await settle();
    expect(camera.log, ['on', 'picture']);
    expect((client.asked.single.watching, client.asked.single.pictures, client.firsts.single.first), (true, 1, true));
    expect(voice.said, ['I see a kettle.', 'Does it leak?']);
    expect(ears.on, isTrue, reason: 'the user just answers');
    expect(find.text('Listening'), findsOneWidget);
    expect(find.text('I see a kettle. Does it leak?'), findsOneWidget, reason: 'the question stays until it is answered');
    expect(camera.frames.hasListener, isTrue, reason: 'it goes on noticing what is new');
    expect(find.byType(TextField), findsNothing);

    await t.tapAt(const Offset(195, 300));
    await settle();
    expect(camera.focused.single.x, closeTo(0.5, 0.01));
    final a = await t.startGesture(const Offset(150, 300)), b = await t.startGesture(const Offset(230, 300));
    await a.moveBy(const Offset(-60, 0));
    await b.moveBy(const Offset(60, 0));
    await a.up();
    await b.up();
    expect(camera.zooms.last, greaterThan(1.2));
    await t.tap(find.byKey(const ValueKey('live-light')));
    await settle();
    expect(camera.log, contains('light'));

    await t.tap(find.byKey(const ValueKey('live-type')));
    await settle();
    await t.enterText(find.byKey(const ValueKey('live-typed')), 'how much does it hold');
    await t.tap(find.byKey(const ValueKey('live-typed-send')));
    await settle();
    expect((client.asked.last.text, client.asked.last.pictures), ('how much does it hold', 1));
    expect(t.takeException(), isNull);
    await t.pumpWidget(const SizedBox());
    expect(camera.log.last, 'off');
  });

  testWidgets('a studio takes over the picture and the words of the user', (t) async {
    t.view.physicalSize = const Size(390 * 3, 780 * 3);
    t.view.devicePixelRatio = 3;
    addTearDown(t.view.reset);
    CameraPlatform.instance = _Camera();
    ({VisualPicture? picture, String words})? got;
    await t.pumpWidget(ProviderScope(
      overrides: [visualClientProvider.overrideWithValue(client), liveEarsProvider.overrideWith((_) => ears), liveVoiceProvider.overrideWith((_) => voice)],
      child: MaterialApp(theme: AppTheme.light(), home: Builder(builder: (context) => TextButton(onPressed: () async => got = await openLiveFor(context, const LiveUse(studio: 'electronics', label: 'Use for the design', hint: 'Show it.')), child: const Text('go')))),
    ));
    await t.tap(find.text('go'));
    for (var i = 0; i < 12; i++) {
      await t.pump(const Duration(milliseconds: 200));
    }
    expect(client.studio, 'electronics');
    await say(t, 'make it for twelve volts');
    await t.tap(find.byKey(const ValueKey('live-use')));
    for (var i = 0; i < 6; i++) {
      await t.pump(const Duration(milliseconds: 200));
    }
    expect((got?.picture?.mimeType, got?.words), ('image/jpeg', 'make it for twelve volts'));
    expect(find.text('go'), findsOneWidget);
    expect(t.takeException(), isNull);
  });

  testWidgets('without camera permission it says what to do and the talk still works', (t) async {
    CameraPlatform.instance = _Camera()..deny = PlatformException(code: 'CameraAccessDenied');
    await t.pumpWidget(ProviderScope(
      overrides: [visualClientProvider.overrideWithValue(client), liveEarsProvider.overrideWith((_) => ears), liveVoiceProvider.overrideWith((_) => voice)],
      child: MaterialApp(theme: AppTheme.light(), home: const LiveScreen(video: true)),
    ));
    for (var i = 0; i < 6; i++) {
      await t.pump(const Duration(milliseconds: 200));
    }
    expect(find.textContaining('ARO may not use the camera'), findsOneWidget);
    expect(client.asked, isEmpty);
    expect(ears.on, isTrue);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('the screen: voice, video and end; work done by voice opens in ARO Vision', (t) async {
    t.view.physicalSize = const Size(390 * 3, 780 * 3);
    t.view.devicePixelRatio = 3;
    addTearDown(t.view.reset);
    final camera = _Camera();
    CameraPlatform.instance = camera;
    final router = GoRouter(routes: [
      GoRoute(path: '/', builder: (context, _) => Scaffold(body: TextButton(onPressed: () => openLive(context), child: const Text('go')))),
      GoRoute(path: '/vision', builder: (_, s) => Text('project ${s.uri.queryParameters['id']}')),
    ]);
    await t.pumpWidget(ProviderScope(
      overrides: [visualClientProvider.overrideWithValue(client), liveEarsProvider.overrideWith((_) => ears), liveVoiceProvider.overrideWith((_) => voice)],
      child: MaterialApp.router(theme: AppTheme.light(), routerConfig: router),
    ));
    await t.tap(find.text('go'));
    for (var i = 0; i < 6; i++) {
      await t.pump(const Duration(milliseconds: 200));
    }
    expect(find.text('Listening'), findsOneWidget);
    for (final k in ['live-mic', 'live-video', 'live-close']) {
      expect(find.byKey(ValueKey(k)), findsOneWidget);
    }
    await say(t, 'good morning');
    expect(client.asked.last.pictures, 0);
    expect(camera.log, isEmpty, reason: 'the camera is on only when the user wants it');

    await t.tap(find.byKey(const ValueKey('live-video')));
    await t.pump();
    for (var i = 0; i < 8; i++) {
      await t.pump(const Duration(milliseconds: 200));
    }
    expect(client.firsts.last.first, isTrue, reason: 'turning the video on is enough');
    expect(find.textContaining('still pictures, not the video'), findsOneWidget);
    client.next = [const VisualEvent('live', text: 'work', category: 'electronics', lang: 'en'), const VisualEvent('project', text: 'p1'), VisualEvent('result', text: 'Look at the fuse.', project: _project())];
    await say(t, 'why is it dead');
    await t.pump(const Duration(milliseconds: 100));
    expect((client.asked.last.pictures, client.asked.last.text), (1, 'why is it dead'));
    expect(find.text('ARO Vision · Electronics · Open'), findsOneWidget);

    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    await t.pump();
    expect((ears.on, camera.log.last), (false, 'off'));
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await t.pump();
    expect(find.text('Microphone off'), findsOneWidget);
    await t.tap(find.byKey(const ValueKey('live-close')));
    await t.pumpAndSettle();
    expect(find.text('project p1'), findsOneWidget);
    expect(t.takeException(), isNull);
  });
}
