// The avatars of Live Practice: the same mouth shapes as on the website, whole packs, and a figure that is never still.
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:corebridge_mobile/core/avatar/avatar_life.dart';
import 'package:corebridge_mobile/core/avatar/avatar_pack.dart';
import 'package:corebridge_mobile/core/avatar/speech.dart';
import 'package:corebridge_mobile/domain/entities/practice.dart';
import 'package:corebridge_mobile/presentation/widgets/practice/avatar_view.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Map<String, dynamic> _json(String id) => jsonDecode(File('assets/avatars/$id.json').readAsStringSync()) as Map<String, dynamic>;

void main() {
  test('the mouth shapes of words, as on the website', () {
    final words = jsonDecode(File('../../scripts/avatars/shapes.json').readAsStringSync()) as Map<String, dynamic>;
    expect(words, isNotEmpty);
    for (final MapEntry(key: w, value: want) in words.entries) {
      expect([for (final b in beatsOf(w)) [b.at, ...b.shape.values]], want, reason: w);
    }
    for (final w in ['mama', 'мама', 'ماما', '𞤥𞤢𞤥𞤢', '𞤃𞤢𞤥𞤢', 'ɓaɓa', 'mámà']) {
      expect([for (final b in beatsOf(w)) b.shape.press], [1, 0, 1, 0], reason: w);
    }
    for (final w in ['你好', 'नमस्ते', 'ሰላም', '1984']) {
      expect(beatsOf(w).any((b) => b.shape.jaw > 0.15), isTrue, reason: w);
    }
  });

  test('the track follows the voice: word marks correct the place and the speed', () {
    final t = SpeechTrack('Good morning, please sit down.', 0);
    t.word(5, 700); // slower than expected
    expect(t.position(700), 5);
    expect(t.speed, lessThan(14.5));
    expect(t.done(900), isFalse);
    expect(t.done(9000), isTrue);
    expect(t.shape(9000).jaw, 0);
  });

  test('every partner has a whole avatar and a face that is never cut off', () {
    final people = jsonDecode(File('assets/avatars/people.json').readAsStringSync()) as List;
    expect([for (final p in partners) (p.id, p.name, p.female ? 'female' : 'male', p.look)], [for (final p in people) (p['id'], p['name'], p['voice'], p['look'])]);
    for (final p in partners) {
      final pack = AvatarPack.fromJson(_json(p.id));
      expect(pack.moves.toSet(), AvatarLife().pose(0).keys.toSet(), reason: p.id);
      expect(pack.triangles.every((i) => i < pack.rest.length / 2), isTrue);
      for (final s in const [Size(390, 700), Size(1200, 700), Size(500, 500)]) {
        final f = pack.frame(s);
        expect(f.left >= 0 && f.top >= 0 && f.right <= pack.size.width + 0.01 && f.bottom <= pack.size.height + 0.01, isTrue);
        expect(f.left < pack.face.left && f.right > pack.face.right && f.top < pack.face.top && f.bottom > pack.face.bottom, isTrue, reason: '${p.id} $s');
      }
    }
  });

  test('the figure blinks, moves its head, nods, speaks and closes its mouth again, and never jumps', () {
    var seed = 7;
    final life = AvatarLife(style: 'friendly', random: () => (seed = (seed * 16807) % 2147483647) / 2147483647)..doing = Doing.listening;
    AvatarPose? before;
    void run(double from, double to, void Function(double now, AvatarPose p) each) {
      for (var now = from; now < to; now += 16) {
        final p = life.pose(now);
        p.forEach((k, v) {
          expect(v.isFinite && v.abs() <= 1.01, isTrue, reason: '$k = $v');
          if (before != null && !k.startsWith('blink')) expect((v - before![k]!).abs(), lessThan(0.4), reason: '$k jumps at $now');
        });
        before = p;
        each(now, p);
      }
    }

    var blinks = 0, shut = false, nod = 0.0, left = 0.0, right = 0.0;
    run(0, 30000, (now, p) {
      if (p['blinkL']! > 0.95 && !shut) blinks++;
      shut = p['blinkL']! > 0.95;
      if (now % 800 < 16) life.heard(now);
      nod = nod > p['pitch']! ? nod : p['pitch']!;
      left = left < p['yaw']! ? left : p['yaw']!;
      right = right > p['yaw']! ? right : p['yaw']!;
      expect(p['jaw'], lessThan(0.01));
    });
    expect(blinks, inInclusiveRange(4, 16));
    expect(nod, greaterThan(0.2));
    expect(right - left, greaterThan(0.08));
    life.speak('Can you tell me about yourself?', 30000);
    var jaw = 0.0, brow = 0.0;
    run(30000, 32000, (_, p) { jaw = jaw > p['jaw']! ? jaw : p['jaw']!; brow = brow > p['brow']! ? brow : p['brow']!; });
    expect(jaw, greaterThan(0.3));
    expect(brow, greaterThan(0.4));
    life.quiet();
    life.doing = Doing.listening;
    run(32000, 33000, (now, p) { if (now > 32500) expect(p['jaw'], lessThan(0.02)); });
  });

  testWidgets('the portrait is drawn, and an open mouth changes the picture', (tester) async {
    await tester.runAsync(() async {
      final bytes = File('assets/avatars/lena.jpg').readAsBytesSync();
      final picture = (await (await ui.instantiateImageCodec(bytes)).getNextFrame()).image;
      final figure = PortraitFigure(AvatarPack.fromJson(_json('lena'), picture));
      Future<Uint8List> draw(AvatarPose pose) async {
        final recorder = ui.PictureRecorder();
        figure.paint(Canvas(recorder), const Size(200, 300), pose);
        final image = await recorder.endRecording().toImage(200, 300);
        return (await image.toByteData())!.buffer.asUint8List();
      }

      final shut = await draw(const {}), open = await draw(const {'jaw': 0.8}), watch = Stopwatch()..start();
      expect(shut.toSet().length, greaterThan(100)); // a photograph, not one colour
      var changed = 0;
      for (var i = 0; i < shut.length; i++) {
        if ((shut[i] - open[i]).abs() > 24) changed++;
      }
      expect(changed, greaterThan(300));
      final life = AvatarLife();
      for (var i = 0; i < 120; i++) {
        figure.pack.pointsAt(life.pose(i * 16.0));
      }
      debugPrint('one pose: ${watch.elapsedMicroseconds / 120} µs');
      figure.dispose();
    });
  });
}
