// The avatars of Live Practice: the same mouth shapes as on the website, whole packs, and a figure that is never still.
import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:corebridge_mobile/core/avatar/avatar_life.dart';
import 'package:corebridge_mobile/core/avatar/avatar_pack.dart';
import 'package:corebridge_mobile/core/avatar/mouth.dart';
import 'package:corebridge_mobile/core/avatar/speech.dart';
import 'package:corebridge_mobile/domain/entities/practice.dart';
import 'package:corebridge_mobile/presentation/widgets/practice/avatar_view.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

Map<String, dynamic> _json(String id) => jsonDecode(File('assets/avatars/$id.json').readAsStringSync()) as Map<String, dynamic>;

void main() {
  test('the mouths of whole sentences, as on the website', () {
    final sentences = jsonDecode(File('../../scripts/avatars/shapes.json').readAsStringSync()) as List;
    expect(sentences.length, greaterThan(10));
    for (final row in sentences) {
      final [String lang, String text, List want, List places] = row as List;
      final beats = beatsOf(text, lang), curve = MouthCurve(beats);
      expect([for (final b in beats) [b.at, b.sound, b.size, b.long]], want, reason: text);
      for (final (k, place) in places.indexed) {
        final p = curve.at(k * 3.3);
        expect([p.jaw, p.shape, p.third], [for (final v in place as List) closeTo(v as num, 0.02)], reason: '$text $k');
      }
    }
    // The lips close for m, b and p in every writing we know.
    for (final w in ['mama', 'мама', 'ماما', '𞤥𞤢𞤥𞤢', '𞤃𞤢𞤥𞤢', 'ɓaɓa', 'mámà']) {
      expect([for (final b in beatsOf(w)) b.sound], ['m', 'æ', 'm', 'æ'], reason: w);
    }
    for (final w in ['你好', 'नमस्ते', 'ሰላም', '1984']) {
      expect(beatsOf(w).any((b) => b.sound != ' '), isTrue, reason: w);
    }
  });

  test('the track follows the voice: word marks correct the place and the speed', () {
    final t = SpeechTrack('Good morning, please sit down.', 0, null, 'en'), before = t.position(1100);
    t.word(5, 1100); // slower than expected
    expect(t.position(1100), lessThan(before));
    expect(t.speed, lessThan(12.5));
    expect(t.done(1300), isFalse);
    expect(t.done(9000), isTrue);
    expect(t.still(9000), isTrue);
    expect(t.mouth(9000), closedMouth);
  });

  test('every partner has a whole avatar and a face that is never cut off', () {
    final people = jsonDecode(File('assets/avatars/people.json').readAsStringSync()) as List;
    expect([for (final p in partners) (p.id, p.name, p.female ? 'female' : 'male', p.look)], [for (final p in people) (p['id'], p['name'], p['voice'], p['look'])]);
    for (final p in partners) {
      final pack = AvatarPack.fromJson(_json(p.id));
      final grid = {for (var j = 0; j < pack.jaw.length; j++) for (var s = 0; s < pack.shape.length; s++) 'm$j$s'};
      // The place of the mouth chooses among the grid's pictures; everything else is a movement of its own.
      expect(pack.moves.toSet(), {...grid, ...AvatarLife().pose(0).keys}..removeAll(['jaw', 'shape', 'talk']), reason: p.id);
      final n = pack.rest.length / 2;
      expect([...pack.triangles, ...pack.holePoints].every((i) => i < n), isTrue);
      expect(pack.layers.map((l) => l.name).toSet(), {...grid, 'smile', 'shut', 'brow', 'frown'});
      for (final l in pack.layers) {
        expect(l.points.every((i) => i < n) && l.triangles.every((i) => i < l.points.length) && l.cover.length == l.points.length && l.texture.length == l.points.length * 2, isTrue, reason: '${p.id} ${l.name}');
        if (l.hole case final h?) expect(h.length, pack.holePoints.length * 2);
      }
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
    double open(AvatarPose p) => p['talk']! * p['jaw']!;
    double turn(AvatarPose p) => p['left']! - p['right']!;
    void run(double from, double to, void Function(double now, AvatarPose p) each) {
      for (var now = from; now < to; now += 16) {
        final p = life.pose(now);
        p.forEach((k, v) {
          expect(v.isFinite && v.abs() <= (const {'jaw', 'shape', 'third'}.contains(k) ? 6 : 1.01), isTrue, reason: '$k = $v');
          if (before != null && k != 'shut') expect((v - before![k]!).abs(), lessThan(const {'jaw', 'shape', 'third'}.contains(k) ? 1.15 : 0.5), reason: '$k jumps at $now');
        });
        before = p;
        each(now, p);
      }
    }

    var blinks = 0, shut = false, nod = 0.0, left = 0.0, right = 0.0;
    run(0, 30000, (now, p) {
      if (p['shut']! > 0.95 && !shut) blinks++;
      shut = p['shut']! > 0.95;
      if (now % 800 < 16) life.heard(now);
      nod = nod > p['down']! ? nod : p['down']!;
      left = left < turn(p) ? left : turn(p);
      right = right > turn(p) ? right : turn(p);
      expect(open(p), lessThan(0.01));
    });
    expect(blinks, inInclusiveRange(4, 16));
    expect(nod, greaterThan(0.2));
    expect(right - left, greaterThan(0.08));
    life.speak('Can you tell me about yourself?', 30000, 'en');
    var jaw = 0.0, brow = 0.0;
    run(30000, 32000, (_, p) { jaw = math.max(jaw, open(p)); brow = brow > p['brow']! ? brow : p['brow']!; });
    expect(jaw, greaterThan(1.5));
    expect(brow, greaterThan(0.4));
    life.quiet();
    life.doing = Doing.listening;
    run(32000, 33000, (now, p) { if (now > 32500) expect(open(p), lessThan(0.02)); });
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

      final shut = await draw(const {}), open = await draw(const {'talk': 1, 'jaw': 3.5, 'smile': 0.4}), watch = Stopwatch()..start();
      expect(shut.toSet().length, greaterThan(100)); // a photograph, not one colour
      var changed = 0;
      for (var i = 0; i < shut.length; i++) {
        if ((shut[i] - open[i]).abs() > 24) changed++;
      }
      expect(changed, greaterThan(300));
      final life = AvatarLife();
      for (var i = 0; i < 120; i++) {
        figure.pack.pointsAt(life.pose(i * 16.0));
        figure.pack.passes(life.pose(i * 16.0));
      }
      debugPrint('one pose: ${watch.elapsedMicroseconds / 120} µs');
      figure.dispose();
    });
  });
}
