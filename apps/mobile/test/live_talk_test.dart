// ARO Live: the conversation with stand-ins for the phone's ears, voice and camera, and the screen with its three buttons.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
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
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:go_router/go_router.dart';
import 'package:plugin_platform_interface/plugin_platform_interface.dart';

VisualProject _project() => VisualProject.fromMap(jsonDecode(File('test/fixtures/visual_project.json').readAsStringSync()) as Map<String, dynamic>);

class _Client extends VisualClient {
  _Client() : super('https://test');
  final asked = <({String? id, String text, int pictures, bool watching, int said})>[];
  List<VisualEvent> next = const [VisualEvent('live', text: 'talk', lang: 'en'), VisualEvent('say', text: 'That is a kettle. It holds 1.7 li'), VisualEvent('say', text: 'tres. '), VisualEvent('say', text: 'Shall I go on?')];
  Object? fail;

  @override
  Stream<VisualEvent> live(VisualAsk ask, {String? id, List<({bool user, String text})> said = const [], bool watching = false, CancelToken? cancel}) async* {
    asked.add((id: id, text: ask.message, pictures: ask.pictures.length, watching: watching, said: said.length));
    if (fail != null) throw fail!;
    for (final e in next) {
      yield e;
    }
  }
}

class _Ears extends VoiceInputService {
  bool on = false, allowed = true;
  void Function(String, bool)? hear;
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

class _Voice extends LiveVoice {
  final _Ears ears;
  _Voice(this.ears);
  final said = <String>[];
  bool can = true, heardItself = false;
  Completer<void>? hold;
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
    if (hold?.isCompleted == false) hold!.complete();
  }
}

class _Camera extends CameraPlatform with MockPlatformInterfaceMixin {
  final log = <String>[];
  int open = 0;
  @override
  Future<List<CameraDescription>> availableCameras() async => const [CameraDescription(name: 'back', lensDirection: CameraLensDirection.back, sensorOrientation: 0)];
  @override
  Future<int> createCameraWithSettings(CameraDescription d, MediaSettings s) async {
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
  Future<void> setFlashMode(int id, FlashMode mode) async {}
  @override
  Future<double> getMinZoomLevel(int id) async => 1;
  @override
  Future<double> getMaxZoomLevel(int id) async => 1;
  @override
  bool supportsImageStreaming() => true;
  @override
  Stream<CameraImageData> onStreamedFrameAvailable(int id, {CameraImageStreamOptions? options}) => const Stream.empty();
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
    await t.pump(const Duration(seconds: 1));
    expect(client.asked, isEmpty, reason: 'a short pause is not the end');
    await say(t, 'what is this');
    expect(client.asked.single, (id: null, text: 'what is this', pictures: 0, watching: false, said: 0));
    expect(voice.said, ['That is a kettle.', 'It holds 1.7 litres.', 'Shall I go on?']);
    expect(voice.heardItself, isFalse);
    expect(talk.state, LiveState.listening);
    expect(ears.on, isTrue);
    await say(t, 'yes');
    expect(client.asked.last.said, 2, reason: 'ARO knows what was said before');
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
    expect(talk.mayLook, isFalse, reason: 'looking by itself would fill the memory of the project');
    await say(t, 'I measured 3.2 volts');
    expect(client.asked.last.id, 'p1');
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
    await t.pump(const Duration(milliseconds: 300));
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
