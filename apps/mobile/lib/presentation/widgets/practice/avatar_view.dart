import 'dart:math' as math;
import 'dart:typed_data';
import 'dart:ui' as ui;

import 'package:flutter/scheduler.dart';

import '../../../core/l10n/ui.dart';
import '../../../core/avatar/avatar_life.dart';
import '../../../core/avatar/avatar_pack.dart';

/// One clock for the avatar and its voice, in milliseconds.
final _clock = Stopwatch()..start();
double avatarNow() => _clock.elapsedMicroseconds / 1000;

/// What shows a speaking person. A 3D figure can replace the portrait without changing the conversation.
abstract class AvatarFigure {
  void paint(Canvas canvas, Size size, AvatarPose pose);
  void dispose();
}

class PortraitFigure implements AvatarFigure {
  final AvatarPack pack;
  late final Paint _paint = Paint()
    ..shader = ui.ImageShader(pack.picture!, TileMode.clamp, TileMode.clamp, Matrix4.identity().storage, filterQuality: FilterQuality.medium);
  late final _points = Float32List(pack.rest.length);
  PortraitFigure(this.pack);

  void _draw(Canvas canvas, Float32List at, Float32List texture, Uint16List triangles, [Int32List? colors]) {
    final vertices = ui.Vertices.raw(ui.VertexMode.triangles, at, textureCoordinates: texture, indices: triangles, colors: colors);
    // A colour makes the picture see-through.
    canvas.drawVertices(vertices, colors == null ? BlendMode.srcOver : BlendMode.modulate, _paint);
    vertices.dispose();
  }

  Float32List _at(Uint16List points) {
    final out = Float32List(points.length * 2);
    for (var k = 0; k < points.length; k++) {
      out[k * 2] = _points[points[k] * 2];
      out[k * 2 + 1] = _points[points[k] * 2 + 1];
    }
    return out;
  }

  @override
  void paint(Canvas canvas, Size size, AvatarPose pose) {
    final f = pack.frame(size), passes = pack.passes(pose);
    pack.pointsAt(pose, _points);
    canvas
      ..save()
      ..clipRect(Offset.zero & size)
      ..scale(size.width / f.width, size.height / f.height)
      ..translate(-f.left, -f.top);
    final light = pack.lightIn(pose), hole = _at(pack.holePoints);
    // The shade of the lips lies under everything: closed lips have no picture of the inside, and nothing black may show there.
    _line(canvas, hole, 1);
    for (final (l, alpha) in passes.holes) {
      _draw(canvas, hole, l.hole!, pack.holeTriangles, Int32List(hole.length ~/ 2)..fillRange(0, hole.length ~/ 2, _see(alpha * 255)));
    }
    if (light < 1) _line(canvas, hole, 1 - light);
    _draw(canvas, _points, pack.rest, pack.triangles);
    for (final (l, alpha) in passes.over) {
      final colors = Int32List(l.cover.length);
      for (var k = 0; k < colors.length; k++) {
        colors[k] = _see(l.cover[k] * alpha);
      }
      _draw(canvas, _at(l.points), l.texture, l.triangles, colors);
    }
    canvas.restore();
  }

  /// The gap between the lips in a deeper shade of the lips themselves, covering this much (0–1).
  void _line(Canvas canvas, Float32List hole, double much) {
    final c = pack.holeLine, cover = (much * 255).round() << 24;
    final colors = Int32List.fromList([for (var k = 0; k < c.length; k += 3) (cover | c[k] << 16 | c[k + 1] << 8 | c[k + 2]).toSigned(32)]);
    final vertices = ui.Vertices.raw(ui.VertexMode.triangles, hole, indices: pack.holeTriangles, colors: colors);
    canvas.drawVertices(vertices, BlendMode.dst, Paint());
    vertices.dispose();
  }

  /// White that covers this much (0–255).
  static int _see(double cover) => (cover.round() << 24 | 0xFFFFFF).toSigned(32);

  @override
  void dispose() => pack.dispose();
}

/// The person on the screen. [life] says how it looks at every moment; until it is loaded its still picture is shown.
class AvatarView extends StatefulWidget {
  final String id, name;
  final AvatarLife life;
  const AvatarView({super.key, required this.id, required this.name, required this.life});

  @override
  State<AvatarView> createState() => _AvatarViewState();
}

class _AvatarViewState extends State<AvatarView> with SingleTickerProviderStateMixin {
  final _frame = ValueNotifier(0);
  late final Ticker _ticker;
  AvatarFigure? _figure;

  @override
  void initState() {
    super.initState();
    _ticker = createTicker((_) => _frame.value++);
    _load();
  }

  Future<void> _load() async {
    try {
      final pack = await AvatarPack.load(widget.id);
      if (!mounted) return pack.dispose();
      setState(() => _figure = PortraitFigure(pack));
      _ticker.start();
    } catch (_) {/* the still picture stays */}
  }

  @override
  void dispose() {
    _ticker.dispose();
    _figure?.dispose();
    _frame.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final picture = 'assets/avatars/${widget.id}_small.jpg';
    return Semantics(
      image: true,
      label: '${widget.name}, an AI character',
      child: ColoredBox(
        color: const Color(0xFF15151B),
        child: LayoutBuilder(builder: (context, box) {
          final wide = math.min(box.maxWidth, box.maxHeight * 1.18), side = box.maxWidth - wide;
          final figure = _figure;
          final person = SizedBox(
            width: wide,
            height: box.maxHeight,
            child: figure == null
                ? Image.asset(picture, fit: BoxFit.cover, excludeFromSemantics: true)
                : RepaintBoundary(child: CustomPaint(key: const ValueKey('avatar'), painter: _Painter(figure, widget.life, _frame))),
          );
          if (side < 2) return person;
          // On a wide screen the room goes on, out of focus, beside the portrait, whose sides melt into it.
          final soft = math.min(0.09, side / wide);
          return Stack(alignment: Alignment.center, fit: StackFit.expand, children: [
            ClipRect(
              child: ImageFiltered(
                imageFilter: ui.ImageFilter.blur(sigmaX: 36, sigmaY: 36),
                child: Transform.scale(scale: 1.5, child: Opacity(opacity: 0.6, child: Image.asset(picture, fit: BoxFit.cover, alignment: Alignment.topCenter, excludeFromSemantics: true))),
              ),
            ),
            Center(
              child: ShaderMask(
                blendMode: BlendMode.dstIn,
                shaderCallback: (r) => LinearGradient(colors: const [Color(0x00000000), Color(0xFF000000), Color(0xFF000000), Color(0x00000000)], stops: [0, soft, 1 - soft, 1]).createShader(r),
                child: person,
              ),
            ),
          ]);
        }),
      ),
    );
  }
}

class _Painter extends CustomPainter {
  final AvatarFigure figure;
  final AvatarLife life;
  _Painter(this.figure, this.life, Listenable frame) : super(repaint: frame);

  @override
  void paint(Canvas canvas, Size size) {
    if (!size.isEmpty) figure.paint(canvas, size, life.pose(avatarNow()));
  }

  @override
  bool shouldRepaint(_Painter old) => old.figure != figure || old.life != life;
}
