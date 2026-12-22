// ARO Vision in the app: a stand-in server with a real project (test/fixtures/visual_project.json, made by the real
// aro-visual handler) and a stand-in camera.
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'package:camera_platform_interface/camera_platform_interface.dart';
import 'package:corebridge_mobile/core/di/providers.dart';
import 'package:corebridge_mobile/core/network/visual_client.dart';
import 'package:corebridge_mobile/core/theme/app_theme.dart';
import 'package:corebridge_mobile/core/utils/cancel_token.dart';
import 'package:corebridge_mobile/core/utils/photo_privacy.dart';
import 'package:corebridge_mobile/core/utils/scene_watch.dart';
import 'package:corebridge_mobile/domain/entities/visual_project.dart';
import 'package:corebridge_mobile/presentation/screens/vision_screen.dart';
import 'package:corebridge_mobile/presentation/widgets/studio_card.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:plugin_platform_interface/plugin_platform_interface.dart';
import 'package:video_player_platform_interface/video_player_platform_interface.dart';
import 'package:corebridge_mobile/core/network/voice_client.dart';
import 'package:corebridge_mobile/presentation/widgets/visual/answer_parts.dart';

Map<String, dynamic> _fixture() => jsonDecode(File('test/fixtures/visual_project.json').readAsStringSync()) as Map<String, dynamic>;

class _Client extends VisualClient {
  _Client() : super('https://test');
  final calls = <(String, Map<String, dynamic>)>[];
  final asked = <(String?, VisualAsk)>[];
  Object? fail;

  @override
  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic> payload = const {}]) async {
    calls.add((action, payload));
    return switch (action) { 'list' => {'projects': [_fixture()]}, 'get' || 'record_correct' || 'update' => {'visual': _fixture()}, _ => {'ok': true} };
  }

  @override
  Stream<VisualEvent> ask(VisualAsk ask, {String? id, CancelToken? cancel}) async* {
    asked.add((id, ask));
    yield const VisualEvent('project', text: 'd84209df-bdc0-484a-b216-6d031d556122');
    if (fail != null) throw fail!;
    yield const VisualEvent('say', text: 'I see **a board**.');
    yield VisualEvent('result', project: VisualProject.fromMap(_fixture()), suggestSolved: true);
  }
}

class _Camera extends CameraPlatform with MockPlatformInterfaceMixin {
  final log = <String>[];
  final frames = StreamController<CameraImageData>.broadcast();
  int open = 0;
  bool? audio;
  Object? deny;

  @override
  Future<List<CameraDescription>> availableCameras() async => const [
        CameraDescription(name: 'back', lensDirection: CameraLensDirection.back, sensorOrientation: 0),
        CameraDescription(name: 'front', lensDirection: CameraLensDirection.front, sensorOrientation: 0),
      ];
  @override
  Future<int> createCameraWithSettings(CameraDescription d, MediaSettings s) async {
    if (deny != null) throw deny!;
    audio = s.enableAudio;
    log.add('open ${d.name}');
    return ++open;
  }

  @override
  Future<void> initializeCamera(int id, {ImageFormatGroup imageFormatGroup = ImageFormatGroup.unknown}) async {}
  @override
  Stream<CameraInitializedEvent> onCameraInitialized(int id) => Stream.value(CameraInitializedEvent(id, 400, 300, ExposureMode.auto, true, FocusMode.auto, true));
  @override
  Stream<CameraErrorEvent> onCameraError(int id) => StreamController<CameraErrorEvent>().stream;
  @override
  Stream<CameraClosingEvent> onCameraClosing(int id) => StreamController<CameraClosingEvent>().stream;
  @override
  Stream<DeviceOrientationChangedEvent> onDeviceOrientationChanged() => StreamController<DeviceOrientationChangedEvent>.broadcast().stream;
  @override
  Future<double> getMinZoomLevel(int id) async => 1;
  @override
  Future<double> getMaxZoomLevel(int id) async => 5;
  @override
  Future<void> setZoomLevel(int id, double zoom) async => log.add('zoom');
  @override
  Future<void> setFlashMode(int id, FlashMode mode) async => log.add('flash ${mode.name}');
  @override
  Future<void> setFocusPoint(int id, Point<double>? p) async => log.add('focus');
  @override
  Future<void> setExposurePoint(int id, Point<double>? p) async {}
  @override
  Widget buildPreview(int id) => const ColoredBox(color: Colors.teal);
  @override
  Future<XFile> takePicture(int id) async {
    log.add('picture');
    return XFile.fromData(Uint8List.fromList([0xff, 0xd8, 0xff, 0xd9]), name: 'a.jpg');
  }

  @override
  bool supportsImageStreaming() => true;
  @override
  Stream<CameraImageData> onStreamedFrameAvailable(int id, {CameraImageStreamOptions? options}) => frames.stream;
  @override
  Future<void> dispose(int id) async => log.add('off');
}

class _Voice extends VoiceClient {
  _Voice() : super('https://test');
  final said = <String>[];
  @override
  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic> body = const {}]) async {
    if (action == 'voices') return {'enabled': true};
    said.add(body['text'] as String);
    return {'state': 'ready', 'url': 'https://test/say.m4a'};
  }
}

/// Plays nothing; the test says how far it is.
class _Player extends VideoPlayerPlatform {
  Duration at = Duration.zero;
  final events = StreamController<VideoEvent>(); // keeps the first event until someone listens
  @override
  Future<void> init() async {}
  @override
  Future<int?> createWithOptions(VideoCreationOptions options) async {
    events.add(VideoEvent(eventType: VideoEventType.initialized, duration: const Duration(seconds: 10), size: Size.zero));
    return 1;
  }

  @override
  Stream<VideoEvent> videoEventsFor(int playerId) => events.stream;
  @override
  Future<Duration> getPosition(int playerId) async => at;
  @override
  Future<void> play(int playerId) async {}
  @override
  Future<void> pause(int playerId) async {}
  @override
  Future<void> dispose(int playerId) async {}
  @override
  Future<void> setLooping(int playerId, bool looping) async {}
  @override
  Future<void> setVolume(int playerId, double volume) async {}
  @override
  Future<void> setPlaybackSpeed(int playerId, double speed) async {}
}

Widget _app(_Client client, Widget child) => ProviderScope(overrides: [visualClientProvider.overrideWithValue(client)], child: MaterialApp(theme: AppTheme.dark(), home: child));

void _phone(WidgetTester t, [Size size = const Size(390, 844)]) {
  t.view.physicalSize = size;
  t.view.devicePixelRatio = 1;
  addTearDown(t.view.reset);
}

void main() {
  test('a photo leaves without where and when it was taken; which way up it is stays', () {
    List<int> block(List<int> b) => [0xff, 0xe1, (b.length + 2) >> 8, (b.length + 2) & 255, ...b];
    final exif = [...'Exif'.codeUnits, 0, 0, ...'II'.codeUnits, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0, ...'GPS 9.05785N'.codeUnits];
    final rest = [0xff, 0xdb, 0, 4, 7, 7, 0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9];
    final out = withoutCameraData(Uint8List.fromList([0xff, 0xd8, ...block(exif), ...block('http://ns.adobe.com GPS'.codeUnits), ...rest]));
    expect(String.fromCharCodes(out), isNot(contains('GPS')));
    expect(out.sublist(out.length - rest.length), rest);
    expect(out[31], 6, reason: 'the smallest EXIF block keeps the turn');
    expect(withoutCameraData(out), out);
    final png = Uint8List.fromList([0x89, 0x50, 0x4e, 0x47, 1]);
    expect(withoutCameraData(png), same(png));
  });

  test('the camera looks again only when the scene has changed and is still, with a pause and a limit', () {
    Uint8List scene(int seed) => Uint8List.fromList([for (var i = 0; i < 768; i++) (i * seed) % 256]);
    final w = SceneWatch(limit: 2);
    var now = Duration.zero;
    int run(Uint8List f, int seconds) {
      var n = 0;
      for (var i = 0; i < seconds * 2; i++) {
        now += const Duration(milliseconds: 500);
        if (w.look(f, now)) n++;
      }
      return n;
    }

    final a = scene(7);
    w.mark(a, now);
    expect(run(a, 60), 0, reason: 'the same picture is never sent again');
    expect(run(Uint8List.fromList([for (final v in a) min(255, v + 5)]), 30), 0, reason: 'a little more light is not a change');
    expect(run(scene(31), 3), 1, reason: 'one look for one change');
    expect(run(a, 5), 0, reason: 'not again right away');
    expect(run(a, 60), 1);
    expect(run(scene(31), 60), 0, reason: 'the limit');
    // Android gives brightness first; iPhones give four bytes a point.
    final small = SceneWatch.small(Uint8List.fromList([for (var i = 0; i < 64 * 48; i++) ...[0, 200, 0, 255]]), frameWidth: 64, frameHeight: 48, bytesPerRow: 256, bytesPerPixel: 4);
    expect(small.every((v) => v == 200), isTrue);
  });

  test('values are written the way people read them', () {
    expect(shownValue(1000000, 'Ω'), '1 MΩ');
    expect(shownValue(4700, 'Ω'), '4.7 kΩ');
    expect(shownValue(4.98, 'V'), '4.98 V');
    final p = VisualProject.fromMap(_fixture());
    expect(p.nextStep!.expects, '1 kΩ to 1 MΩ');
    expect(p.records.firstWhere((r) => r.kind == 'measurement').statusLabel, 'Too low');
  });

  test('the chat’s button carries the project, and only a real one', () {
    const id = 'd84209df-bdc0-484a-b216-6d031d556122';
    expect(StudioHint.fromMap({'studio': 'vision', 'label': 'Continue: Board', 'visual': id})!.visual, id);
    expect(StudioHint.fromMap({'studio': 'vision', 'label': 'x', 'visual': '../admin'})!.visual, isNull);
    expect(StudioHint.fromMap({'studio': 'image', 'label': 'x', 'visual': id})!.visual, isNull);
  });

  test('a close-up has the shape of its window and stays inside the photo', () {
    for (final box in const [Rect.fromLTRB(0, 0, 40, 40), Rect.fromLTRB(400, 300, 500, 380), Rect.fromLTRB(960, 940, 1000, 1000)]) {
      final c = closeUp(box, 1.5, 1.6);
      expect(c.width * 1.5 / c.height, closeTo(1.6, 0.001));
      expect(c.left >= 0 && c.top >= 0 && c.right <= 1.0001 && c.bottom <= 1.0001, isTrue);
      expect(c.left * 1000 <= box.left && c.right * 1000 >= box.right - 0.1 && c.top * 1000 <= box.top && c.bottom * 1000 >= box.bottom - 0.1, isTrue);
    }
    // A tall photo in a wide window: all of it, in the middle.
    final whole = closeUp(const Rect.fromLTRB(0, 0, 1000, 1000), 0.5, 1.6);
    expect(whole.center.dx, closeTo(0.5, 0.001));
    expect(whole.width, greaterThan(1));
  });

  testWidgets('play: the photo moves to each part while ARO speaks; a close-up opens its mark', (t) async {
    _phone(t);
    final player = _Player(), voice = _Voice();
    VideoPlayerPlatform.instance = player;
    final data = _fixture();
    (data['images'] as List).first['url'] = 'https://test/board.jpg';
    final marks = data['annotations'] as List, turns = data['turns'] as List;
    turns[1]['parts'] = [{'mark': marks[0]['id'], 'at': 200}, {'mark': marks[1]['id'], 'at': 600}, {'mark': 'gone', 'at': 700}];
    final turn = VisualTurn.fromMap(Map<String, dynamic>.from(turns[1] as Map));
    VisualMark? opened;
    await t.pumpWidget(ProviderScope(
      overrides: [voiceClientProvider.overrideWithValue(voice)],
      child: MaterialApp(theme: AppTheme.dark(), home: Scaffold(body: SingleChildScrollView(child: AnswerParts(turn: turn, project: VisualProject.fromMap(data), onOpen: (m) => opened = m)))),
    ));
    await t.pumpAndSettle();
    expect(find.byType(CloseUp), findsNWidgets(2));
    expect(find.byKey(const ValueKey('play-stage')), findsNothing);
    await t.tap(find.byKey(const ValueKey('part-2')));
    expect(opened?.label, 'Voltage regulator U1');

    await t.tap(find.text('Play'));
    await t.pump();
    await t.pump(const Duration(milliseconds: 50));
    expect(voice.said.single, startsWith('This is a small sensor board'));
    Future<String> caption(int ms) async {
      player.at = Duration(milliseconds: ms);
      await t.pump(const Duration(milliseconds: 600));
      await t.pump(const Duration(milliseconds: 600));
      return t.widget<Text>(find.byKey(const ValueKey('play-caption'))).data!;
    }

    expect(await caption(500), 'The whole photo');
    expect(await caption(2500), '1. Burnt capacitor C3');
    expect(await caption(7000), '2. Voltage regulator U1');
    await t.tap(find.text('Stop'));
    await t.pumpAndSettle();
    expect(find.byKey(const ValueKey('play-stage')), findsNothing);
    expect(find.text('Play'), findsOneWidget);
  });

  testWidgets('a project opens from the list where the work stopped; a reading goes in with its unit', (t) async {
    _phone(t);
    final client = _Client();
    await t.pumpWidget(_app(client, const VisionScreen()));
    await t.pumpAndSettle();
    expect(find.textContaining('Next: '), findsOneWidget);
    await t.tap(find.textContaining('Next: '));
    await t.pumpAndSettle();
    expect(find.byKey(const ValueKey('next-step')), findsOneWidget);
    expect(find.textContaining('You should read 1 kΩ to 1 MΩ'), findsOneWidget);
    await t.enterText(find.byKey(const ValueKey('reading')), '3');
    await t.tap(find.text('Save reading'));
    await t.pumpAndSettle();
    final (id, ask) = client.asked.single;
    expect(id, 'd84209df-bdc0-484a-b216-6d031d556122');
    expect(ask.message, '3 Ω');
    expect(find.text('Is the problem solved?'), findsOneWidget);
    await t.tap(find.text('Yes, solved'));
    await t.pumpAndSettle();
    expect(client.calls.last.$1, 'update');
    expect(client.calls.last.$2, {'id': id, 'status': 'solved'});
  });

  testWidgets('marks sit where they belong; a part can be looked at closely, named or called wrong', (t) async {
    _phone(t);
    final client = _Client();
    await t.pumpWidget(_app(client, const VisualWorkspaceScreen(projectId: 'd84209df-bdc0-484a-b216-6d031d556122')));
    await t.pumpAndSettle();
    await t.tap(find.text('Photos (1)'));
    await t.pumpAndSettle();
    final p = VisualProject.fromMap(_fixture());
    final first = p.marksOn(p.photos.first.id).first;
    final plane = t.getRect(find.byKey(const ValueKey('photo-plane')));
    final mark = t.getCenter(find.byKey(const ValueKey('mark-1')));
    expect((mark.dx - plane.left) / plane.width * 1000, closeTo(first.box.center.dx, 2));
    expect((mark.dy - plane.top) / plane.height * 1000, closeTo(first.box.center.dy, 2));
    await t.tapAt(mark);
    await t.pumpAndSettle();
    expect(find.byKey(const ValueKey('mark-details')), findsOneWidget);
    await t.tap(find.text('That’s wrong'));
    await t.pumpAndSettle();
    expect(client.calls.any((c) => c.$1 == 'mark_save' && c.$2['status'] == 'rejected' && c.$2['id'] == first.id), isTrue);

    await t.tap(find.byKey(const ValueKey('point-to-part')));
    await t.pumpAndSettle();
    Offset at(double x, double y) => Offset(plane.left + plane.width * x, plane.top + plane.height * y);
    final g = await t.startGesture(at(0.4, 0.4));
    for (var i = 1; i <= 10; i++) {
      await g.moveTo(at(0.4 + i * 0.02, 0.4 + i * 0.02));
    }
    await g.up();
    await t.pumpAndSettle();
    await t.tap(find.text('Ask about this part'));
    await t.pumpAndSettle();
    final (photo, box) = client.asked.single.$2.focus!;
    expect(photo, p.photos.first.id);
    expect(box[2], closeTo(600, 4));
    expect(box[3], closeTo(600, 4));
    expect(box[0], closeTo(400, 4), reason: 'where the finger went down');
  });

  testWidgets('memory: where each entry comes from, corrected and deleted by the user', (t) async {
    _phone(t);
    final client = _Client();
    await t.pumpWidget(_app(client, const VisualWorkspaceScreen(projectId: 'd84209df-bdc0-484a-b216-6d031d556122')));
    await t.pumpAndSettle();
    await t.tap(find.text('Memory'));
    await t.pumpAndSettle();
    expect(find.textContaining('You said'), findsWidgets);
    expect(find.byIcon(Icons.delete_outline_rounded), findsNothing, reason: 'only behind the three dots');
    await t.tap(find.byTooltip('More for M1'));
    await t.pumpAndSettle();
    await t.tap(find.text('Correct'));
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextField).last, '1,4');
    await t.tap(find.text('Save'));
    await t.pumpAndSettle();
    expect(client.calls.last.$1, 'record_correct');
    expect(client.calls.last.$2['body'], {'value': 1.4});
    await t.tap(find.byTooltip('More for M1'));
    await t.pumpAndSettle();
    await t.tap(find.text('Delete'));
    await t.pumpAndSettle();
    expect(client.calls.last.$1, 'record_correct', reason: 'asks first');
    await t.tap(find.text('Delete'));
    await t.pumpAndSettle();
    expect(client.calls.any((c) => c.$1 == 'record_delete'), isTrue);
  });

  testWidgets('when ARO cannot answer, the same message is sent again under the same number', (t) async {
    _phone(t);
    final client = _Client()..fail = const HttpException('The model is busy.');
    await t.pumpWidget(_app(client, const VisualWorkspaceScreen()));
    await t.pumpAndSettle();
    await t.enterText(find.byKey(const ValueKey('vision-message')), 'What is this?');
    await t.tap(find.byKey(const ValueKey('vision-send')));
    await t.pumpAndSettle();
    expect(find.textContaining('The model is busy.'), findsOneWidget);
    client.fail = null;
    await t.ensureVisible(find.text('Try again'));
    await t.pumpAndSettle();
    await t.tap(find.text('Try again'));
    await t.pumpAndSettle();
    expect(client.asked.map((a) => a.$2.turnId).toSet(), hasLength(1));
    expect(client.asked.last.$1, isNotNull, reason: 'the project made by the first try is used');
  });

  group('live camera', () {
    late _Camera camera;
    setUp(() {
      camera = _Camera();
      CameraPlatform.instance = camera;
    });

    testWidgets('one still picture when the user asks; no sound, no flash; off in pause, in the background and when closed', (t) async {
      _phone(t);
      final client = _Client();
      await t.pumpWidget(_app(client, const VisualWorkspaceScreen(start: VisionStart.live)));
      await t.pumpAndSettle();
      expect(find.text('Camera on'), findsOneWidget);
      expect(camera.audio, isFalse);
      expect(camera.log, ['open back', 'flash off']);
      await t.enterText(find.byType(TextField), 'What is this?');
      await t.tap(find.byKey(const ValueKey('camera-ask')));
      await t.pumpAndSettle();
      expect(client.asked.single.$2.taken, 'live');
      expect(client.asked.single.$2.pictures, hasLength(1));
      expect(camera.log.where((l) => l == 'picture'), hasLength(1));
      expect(find.text('Camera on'), findsOneWidget, reason: 'the camera stays while ARO answers');

      await t.tap(find.text('Pause'));
      await t.pumpAndSettle();
      expect(find.text('Camera paused'), findsOneWidget);
      expect(camera.log.last, 'off');
      await t.tap(find.text('Resume'));
      await t.pumpAndSettle();
      await t.tap(find.text('Switch'));
      await t.pumpAndSettle();
      expect(camera.log, contains('open front'));

      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
      await t.pumpAndSettle();
      expect(camera.log.last, 'off');
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
      await t.pumpAndSettle();
      expect(find.textContaining('switched off while you were away'), findsOneWidget);
      await t.tap(find.byTooltip('Turn off the camera'));
      await t.pumpAndSettle();
      expect(find.byKey(const ValueKey('live-camera')), findsNothing);
      expect(find.byKey(const ValueKey('vision-message')), findsOneWidget);
    });

    testWidgets('it looks by itself only after the user switches that on', (t) async {
      _phone(t);
      final client = _Client();
      await t.pumpWidget(_app(client, const VisualWorkspaceScreen(start: VisionStart.live)));
      await t.pumpAndSettle();
      expect(camera.frames.hasListener, isFalse);
      await t.ensureVisible(find.byKey(const ValueKey('camera-auto')));
      await t.tap(find.byKey(const ValueKey('camera-auto')));
      await t.pumpAndSettle();
      expect(camera.frames.hasListener, isTrue);
      await t.tap(find.byKey(const ValueKey('camera-auto')));
      await t.pumpAndSettle();
      expect(camera.frames.hasListener, isFalse);
      expect(client.asked, isEmpty);
    });

    testWidgets('without permission it says what to do', (t) async {
      _phone(t);
      camera.deny = PlatformException(code: 'CameraAccessDenied');
      await t.pumpWidget(_app(_Client(), const VisualWorkspaceScreen(start: VisionStart.live)));
      await t.pumpAndSettle();
      expect(find.textContaining('ARO may not use the camera'), findsOneWidget);
      expect(find.text('Turn on the camera'), findsOneWidget);
    });
  });

  testWidgets('a tablet shows the talk and the photos side by side', (t) async {
    _phone(t, const Size(1180, 820));
    await t.pumpWidget(_app(_Client(), const VisualWorkspaceScreen(projectId: 'd84209df-bdc0-484a-b216-6d031d556122')));
    await t.pumpAndSettle();
    expect(find.byKey(const ValueKey('next-step')), findsOneWidget);
    expect(find.byKey(const ValueKey('photo-plane')), findsOneWidget);
    expect(find.text('What ARO remembers'), findsOneWidget);
  });
}
