import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui';

import 'package:flutter/services.dart';

/// The mouths: open, half open, "e", "i", "o", "u", teeth together, lips together, lip at the teeth.
const avatarMouths = ['aa', 'ih', 'eh', 'ee', 'oh', 'oo', 'ss', 'mm', 'ff'];

/// How far the figure makes each movement: the mouths, smile, shut (the eyes), brow, frown, right, left, up, down, gazeX,
/// gazeY, roll, sway, breath.
typedef AvatarPose = Map<String, double>;

class _Move {
  final Uint16List at;
  final Float32List by;
  const _Move(this.at, this.by);
}

/// A piece of another picture of the same person (closed eyes, an open mouth), faded in over the mesh.
class AvatarLayer {
  final String name;

  /// The points of the mesh it covers, where each is in the picture file, how strongly it covers there, and its triangles.
  final Uint16List points, triangles;
  final Float32List texture;
  final Uint8List cover;

  /// How far this mouth is open (null: not a mouth), and the inside of it in the picture file.
  final double? open;
  final Float32List? hole;
  const AvatarLayer(this.name, this.points, this.texture, this.cover, this.triangles, this.open, this.hole);
}

/// One portrait on a mesh, and pieces of other pictures (scripts/avatars/build.py). The points are
/// rest + sum(amount * movement). The website draws the same packs (apps/web/src/lib/conversation/pack.ts).
class AvatarPack {
  final Size size;

  /// Left, top, right, bottom of the face.
  final Rect face;
  final Float32List rest;

  /// The eyes first, then the skin over them.
  final Uint16List triangles;

  /// The opening between the lips; drawn before the skin.
  final Uint16List holePoints, holeTriangles;
  final List<AvatarLayer> layers;
  final Map<String, _Move> _moves;
  final Image? picture;
  AvatarPack._(this.size, this.face, this.rest, this.triangles, this.holePoints, this.holeTriangles, this.layers, this._moves, this.picture);

  Iterable<String> get moves => _moves.keys;

  factory AvatarPack.fromJson(Map<String, dynamic> m, [Image? picture]) {
    final unit = (m['unit'] as num).toDouble();
    Float32List scaled(Object? list) => Float32List.fromList([for (final v in list as List) (v as num) * unit]);
    Uint16List whole(Object? list) => Uint16List.fromList((list as List).cast<int>());
    final size = (m['size'] as List).cast<num>(), face = (m['face'] as List).cast<num>();
    return AvatarPack._(
      Size(size[0].toDouble(), size[1].toDouble()), Rect.fromLTRB(face[0].toDouble(), face[1].toDouble(), face[2].toDouble(), face[3].toDouble()),
      scaled(m['points']), whole(m['triangles']), whole((m['hole'] as Map)['v']), whole((m['hole'] as Map)['t']),
      [
        for (final l in (m['layers'] as List).cast<Map<String, dynamic>>())
          AvatarLayer(l['name'] as String, whole(l['v']), scaled(l['uv']), Uint8List.fromList((l['a'] as List).cast<int>()), whole(l['t']), (l['open'] as num?)?.toDouble(), l['hole'] == null ? null : scaled(l['hole'])),
      ],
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

  /// Which pieces are drawn, and how strongly: first the insides of the mouth, then (after the skin) the pieces over it.
  ({List<(AvatarLayer, double)> holes, List<(AvatarLayer, double)> over}) passes(AvatarPose pose) {
    final holes = <(AvatarLayer, double)>[], over = <(AvatarLayer, double)>[], mouths = <(AvatarLayer, double)>[];
    var inside = 0.0, sum = 0.0;
    for (final l in layers) {
      final amount = math.max(0.0, pose[l.name] ?? 0);
      if (l.open case final open?) {
        mouths.add((l, amount));
        sum += amount;
        if (l.hole == null || amount * open < 0.05) continue;
        final much = amount * open * amount * open;
        inside += much;
        holes.add((l, much / inside));
      } else {
        // Half-closed eyes are still eyes: the picture of the closed ones comes at the end of the way.
        final alpha = l.name == 'shut' ? ((amount - 0.35) / 0.5).clamp(0.0, 1.0) : math.min(1.0, amount);
        if (alpha > 0.02) over.add((l, alpha));
      }
    }
    // What is left belongs to the resting mouth. Each piece takes its share of what is there already.
    var total = math.max(0.0, 1 - sum);
    for (final (l, w) in mouths) {
      if (w <= 0.01) continue;
      total += w;
      over.add((l, w / total));
    }
    return (holes: holes, over: over);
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
