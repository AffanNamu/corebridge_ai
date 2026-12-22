import 'dart:convert';
import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui';

import 'package:flutter/services.dart';

/// How far the figure makes each movement: jaw, shape, third (the place of the mouth, mouth.dart), talk (how much of it is
/// seen over the resting mouth), smile, shut (the eyes), brow, frown, right, left, up, down, gazeX,
/// gazeY, roll, sway, breath.
typedef AvatarPose = Map<String, double>;

/// From here on (in pixels of the portrait) something of the inside of a mouth is seen.
const _open = 1.5;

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

  /// The colour of the line between nearly closed lips at each of [holePoints] (red, green, blue): a deeper shade of the lips.
  final Uint8List holeLine;
  final List<AvatarLayer> layers;

  /// The mouths are pictures of a grid: m00, m01 ... (the jaw's place, the shape's).
  final List<double> jaw, shape;
  final Map<String, _Move> _moves;
  final Image? picture;
  AvatarPack._(this.size, this.face, this.rest, this.triangles, this.holePoints, this.holeTriangles, this.holeLine, this.layers, this.jaw, this.shape, this._moves, this.picture);

  Iterable<String> get moves => _moves.keys;

  factory AvatarPack.fromJson(Map<String, dynamic> m, [Image? picture]) {
    final unit = (m['unit'] as num).toDouble();
    Float32List scaled(Object? list) => Float32List.fromList([for (final v in list as List) (v as num) * unit]);
    Uint16List whole(Object? list) => Uint16List.fromList((list as List).cast<int>());
    final mouth = m['mouth'] as Map<String, dynamic>;
    final size = (m['size'] as List).cast<num>(), face = (m['face'] as List).cast<num>();
    final rest = scaled(m['points']), hole = whole((m['hole'] as Map)['v']), all = whole(mouth['v']);
    final moves = {for (final e in (m['moves'] as Map<String, dynamic>).entries) e.key: _Move(whole((e.value as Map)['i']), scaled((e.value as Map)['d']))};
    final cover = Uint8List.fromList((mouth['a'] as List).cast<int>()), triangles = whole(mouth['t']);
    // Of a mouth the file only says where its picture is (left, top, scale): the places of its points follow from the movement.
    AvatarLayer aMouth(String name, double open, List<double> from) {
      final at = Float32List.fromList(rest), move = moves[name]!;
      for (var k = 0; k < move.at.length; k++) {
        at[move.at[k] * 2] += move.by[k * 2];
        at[move.at[k] * 2 + 1] += move.by[k * 2 + 1];
      }
      Float32List uv(Uint16List points) => Float32List.fromList([for (final i in points) ...[at[i * 2] * from[2] + from[0], at[i * 2 + 1] * from[2] + from[1]]]);
      return AvatarLayer(name, all, uv(all), cover, triangles, open, open > _open ? uv(hole) : null);
    }

    return AvatarPack._(
      Size(size[0].toDouble(), size[1].toDouble()), Rect.fromLTRB(face[0].toDouble(), face[1].toDouble(), face[2].toDouble(), face[3].toDouble()),
      rest, whole(m['triangles']), hole, whole((m['hole'] as Map)['t']), Uint8List.fromList(((m['hole'] as Map)['c'] as List).cast<int>()),
      [
        for (final l in (m['layers'] as List).cast<Map<String, dynamic>>())
          if (l['from'] case final List from)
            aMouth(l['name'] as String, (l['open'] as num).toDouble(), [for (final v in from) (v as num).toDouble()])
          else
            AvatarLayer(l['name'] as String, whole(l['v']), scaled(l['uv']), Uint8List.fromList((l['a'] as List).cast<int>()), whole(l['t']), null, null),
      ],
      [for (final v in mouth['jaw'] as List) (v as num).toDouble()], [for (final v in mouth['shape'] as List) (v as num).toDouble()],
      moves,
      picture,
    );
  }

  static Future<AvatarPack> load(String id) async {
    final text = await rootBundle.loadString('assets/avatars/$id.json', cache: false);
    final bytes = await rootBundle.load('assets/avatars/$id.jpg');
    final codec = await instantiateImageCodec(bytes.buffer.asUint8List(bytes.offsetInBytes, bytes.lengthInBytes));
    return AvatarPack.fromJson(jsonDecode(text) as Map<String, dynamic>, (await codec.getNextFrame()).image);
  }

  /// Between which two of these numbers it lies, and how near to the second.
  static (int, double) _between(List<double> list, double x) {
    var k = 0;
    while (k < list.length - 2 && x > list[k + 1]) {
      k++;
    }
    return (k, ((x - list[k]) / (list[k + 1] - list[k])).clamp(0.0, 1.0));
  }

  /// How much is seen of the four mouths around this place.
  Map<String, double> mouths(AvatarPose pose) {
    final talk = pose['talk'] ?? 0;
    if (talk < 0.004) return const {};
    final (j, down) = _between(jaw, pose['jaw'] ?? 0);
    final (s, round) = _between(shape, pose['shape'] ?? 0);
    return {
      for (final (name, w) in [('m$j$s', (1 - down) * (1 - round)), ('m$j${s + 1}', (1 - down) * round), ('m${j + 1}$s', down * (1 - round)), ('m${j + 1}${s + 1}', down * round)])
        if (w * talk > 0.002) name: w * talk,
    };
  }

  /// The mesh in a pose.
  Float32List pointsAt(AvatarPose pose, [Float32List? into]) {
    final out = into ?? Float32List(rest.length), mouth = mouths(pose);
    out.setAll(0, rest);
    for (final MapEntry(:key, value: move) in _moves.entries) {
      final amount = mouth[key] ?? (pose[key] ?? 0) * (key == 'third' ? pose['talk'] ?? 0 : 1);
      if (amount == 0) continue;
      for (var k = 0; k < move.at.length; k++) {
        final at = move.at[k] * 2;
        out[at] += move.by[k * 2] * amount;
        out[at + 1] += move.by[k * 2 + 1] * amount;
      }
    }
    return out;
  }

  /// How much of the inside of the mouth is seen: between lips that nearly touch no teeth, but a line in a deeper shade of the lips.
  double lightIn(AvatarPose pose) {
    final seen = mouths(pose);
    var gap = 0.0;
    for (final l in layers) {
      gap += (seen[l.name] ?? 0) * (l.open ?? 0);
    }
    final t = ((gap - 2.5) / 4).clamp(0.0, 1.0);
    return 0.15 + 0.85 * t * t * (3 - 2 * t);
  }

  /// Which pieces are drawn, and how strongly: first the insides of the mouth, then (after the skin) the pieces over it.
  ({List<(AvatarLayer, double)> holes, List<(AvatarLayer, double)> over}) passes(AvatarPose pose) {
    final holes = <(AvatarLayer, double)>[], over = <(AvatarLayer, double)>[], all = <(AvatarLayer, double)>[], seen = mouths(pose);
    var inside = 0.0, sum = 0.0;
    for (final l in layers) {
      final amount = l.open == null ? math.max(0.0, pose[l.name] ?? 0) : seen[l.name] ?? 0;
      if (l.open case final open?) {
        all.add((l, amount));
        sum += amount;
        if (l.hole == null || amount <= 0) continue;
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
    for (final (l, w) in all) {
      if (w <= 0) continue;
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
