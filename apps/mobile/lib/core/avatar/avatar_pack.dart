import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui';

import 'package:flutter/services.dart';

/// How far the figure makes each movement: jaw, wide, round, press, bite, smile, brow, frown, blinkR, blinkL, gazeX, gazeY,
/// yaw, pitch, roll, sway, breath.
typedef AvatarPose = Map<String, double>;

class _Move {
  final Uint16List at;
  final Float32List by;
  const _Move(this.at, this.by);
}

/// One portrait on a mesh (scripts/avatars/build.py). The points are  rest + sum(amount * movement). The website draws the
/// same packs (apps/web/src/lib/conversation/pack.ts).
class AvatarPack {
  final Size size;

  /// Left, top, right, bottom of the face.
  final Rect face;
  final Float32List rest, texture;
  final Uint16List triangles;
  final Map<String, _Move> _moves;
  final Image? picture;
  AvatarPack._(this.size, this.face, this.rest, this.texture, this.triangles, this._moves, this.picture);

  Iterable<String> get moves => _moves.keys;

  factory AvatarPack.fromJson(Map<String, dynamic> m, [Image? picture]) {
    final unit = (m['unit'] as num).toDouble();
    Float32List scaled(Object? list) => Float32List.fromList([for (final v in list as List) (v as num) * unit]);
    Uint16List whole(Object? list) => Uint16List.fromList((list as List).cast<int>());
    final size = (m['size'] as List).cast<num>(), face = (m['face'] as List).cast<num>();
    return AvatarPack._(
      Size(size[0].toDouble(), size[1].toDouble()), Rect.fromLTRB(face[0].toDouble(), face[1].toDouble(), face[2].toDouble(), face[3].toDouble()),
      scaled(m['points']), scaled(m['texture']), whole(m['triangles']),
      {for (final e in (m['moves'] as Map<String, dynamic>).entries) e.key: _Move(whole((e.value as Map)['i']), scaled((e.value as Map)['d']))},
      picture,
    );
  }

  static Future<AvatarPack> load(String id) async {
    final text = await rootBundle.loadString('assets/avatars/$id.json', cache: false);
    final bytes = await rootBundle.load('assets/avatars/$id.jpg');
    final codec = await instantiateImageCodec(bytes.buffer.asUint8List(bytes.offsetInBytes, bytes.lengthInBytes));
    return AvatarPack.fromJson(jsonDecode(text) as Map<String, dynamic>, (await codec.getNextFrame()).image);
  }

  /// The mesh in a pose.
  Float32List pointsAt(AvatarPose pose, [Float32List? into]) {
    final out = into ?? Float32List(rest.length);
    out.setAll(0, rest);
    for (final MapEntry(:key, value: move) in _moves.entries) {
      final amount = pose[key] ?? 0;
      if (amount == 0) continue;
      for (var k = 0; k < move.at.length; k++) {
        final at = move.at[k] * 2;
        out[at] += move.by[k * 2] * amount;
        out[at + 1] += move.by[k * 2 + 1] * amount;
      }
    }
    return out;
  }

  /// The part of the portrait that fills a screen of this size, with the face well placed.
  Rect frame(Size screen) {
    final ratio = screen.width / screen.height;
    final w = ratio > size.width / size.height ? size.width : size.height * ratio, h = w / ratio;
    return Rect.fromLTWH(
      (face.center.dx - w / 2).clamp(0, math.max(0, size.width - w)).toDouble(),
      (face.center.dy - h * 0.46).clamp(0, math.max(0, size.height - h)).toDouble(),
      w, h,
    );
  }

  void dispose() => picture?.dispose();
}
