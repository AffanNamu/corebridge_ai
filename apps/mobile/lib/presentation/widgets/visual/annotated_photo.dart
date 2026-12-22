import 'package:flutter/gestures.dart';

import '../../../core/l10n/ui.dart';
import '../../../core/theme/app_theme.dart';
import '../../../domain/entities/visual_project.dart';

const _markRed = Color(0xFFD92D20);

/// A photo with its marks. The marks are placed in parts of the photo, so they stay right at every size and zoom
/// (pinch, or double tap). With [onArea] the user can draw a box around the part they mean.
class AnnotatedPhoto extends StatefulWidget {
  final VisualPhoto photo;
  final List<VisualMark> marks;
  final String? picked;
  final ValueChanged<String?>? onPick;

  /// The user drew a box: ask about it (no name), or keep it with a name.
  final void Function(List<int> box, String? name)? onArea;
  final void Function(VisualMark mark, String status)? onVerdict;
  final bool busy;

  /// For tests: the picture itself instead of the one behind [VisualPhoto.url].
  final ImageProvider? image;
  const AnnotatedPhoto({super.key, required this.photo, required this.marks, this.picked, this.onPick, this.onArea, this.onVerdict, this.busy = false, this.image});

  @override
  State<AnnotatedPhoto> createState() => _AnnotatedPhotoState();
}

class _AnnotatedPhotoState extends State<AnnotatedPhoto> {
  final _zoom = TransformationController();
  final _name = TextEditingController();
  bool _drawing = false;
  Offset? _from;
  Rect? _area;

  @override
  void dispose() {
    _zoom.dispose();
    _name.dispose();
    super.dispose();
  }

  void _stop() => setState(() {
        _drawing = false;
        _area = null;
        _name.clear();
      });

  List<int> _box(Rect r) => [r.left.round(), r.top.round(), r.right.round(), r.bottom.round()];

  @override
  Widget build(BuildContext context) {
    final marks = widget.marks;
    final index = marks.indexWhere((m) => m.id == widget.picked);
    final mark = index < 0 ? null : marks[index];
    final maxHeight = MediaQuery.sizeOf(context).height * 0.55;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Center(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: maxHeight),
          child: AspectRatio(
            aspectRatio: widget.photo.aspect,
            child: ClipRRect(
              borderRadius: BorderRadius.circular(AppRadii.lg),
              child: Stack(fit: StackFit.expand, children: [
                InteractiveViewer(
                  transformationController: _zoom,
                  maxScale: 6,
                  panEnabled: !_drawing,
                  scaleEnabled: !_drawing,
                  child: LayoutBuilder(builder: (context, size) {
                    Offset at(Offset p) => Offset((p.dx / size.maxWidth * 1000).clamp(0, 1000), (p.dy / size.maxHeight * 1000).clamp(0, 1000));
                    return GestureDetector(
                      key: const ValueKey('photo-plane'),
                      behavior: HitTestBehavior.opaque,
                      // The box starts where the finger went down, not where the drag was noticed.
                      dragStartBehavior: DragStartBehavior.down,
                      onTap: widget.onPick == null ? null : () => widget.onPick!(null),
                      onPanStart: !_drawing ? null : (d) => setState(() { _from = at(d.localPosition); _area = null; }),
                      onPanUpdate: !_drawing ? null : (d) => setState(() => _area = Rect.fromPoints(_from!, at(d.localPosition))),
                      onPanEnd: !_drawing
                          ? null
                          : (_) => setState(() {
                                if (_area != null && (_area!.width < 15 || _area!.height < 15)) _area = null;
                              }),
                      child: Stack(clipBehavior: Clip.none, children: [
                        Positioned.fill(child: _picture()),
                        for (final (i, m) in marks.indexed) ..._mark(m, i + 1, size.biggest),
                        if (_area != null)
                          Positioned.fromRect(
                            rect: _scaled(_area!, size.biggest),
                            child: IgnorePointer(child: Container(decoration: BoxDecoration(color: Colors.white24, border: Border.all(color: Colors.white, width: 2)))),
                          ),
                      ]),
                    );
                  }),
                ),
                if (widget.onArea != null)
                  Positioned(
                    right: 8,
                    bottom: 8,
                    child: IconButton.filled(
                      key: const ValueKey('point-to-part'),
                      style: IconButton.styleFrom(backgroundColor: _drawing ? AppColors.accentStrong : Colors.black.withValues(alpha: 0.65), foregroundColor: Colors.white),
                      tooltip: tr('Point to a part'),
                      icon: Icon(_drawing ? Icons.close_rounded : Icons.highlight_alt_rounded),
                      onPressed: () => _drawing ? _stop() : setState(() => _drawing = true),
                    ),
                  ),
              ]),
            ),
          ),
        ),
      ),
      if (_drawing && _area == null)
        Padding(padding: const EdgeInsets.only(top: 8), child: Text('Draw a box around the part you mean.', style: TextStyle(color: AppColors.textSecondary))),
      if (_drawing && _area != null) ...[
        const SizedBox(height: 8),
        FilledButton(
          onPressed: widget.busy
              ? null
              : () {
                  final box = _box(_area!);
                  _stop();
                  widget.onArea!(box, null);
                },
          child: const Text('Ask about this part'),
        ),
        const SizedBox(height: 8),
        Row(children: [
          Expanded(child: TextField(controller: _name, maxLength: 60, decoration: const InputDecoration(hintText: 'Or give it a name, e.g. TP1', counterText: ''), onChanged: (_) => setState(() {}))),
          const SizedBox(width: 8),
          OutlinedButton(
            onPressed: widget.busy || _name.text.trim().isEmpty
                ? null
                : () {
                    final box = _box(_area!), name = _name.text.trim();
                    _stop();
                    widget.onArea!(box, name);
                  },
            child: const Text('Save'),
          ),
        ]),
      ],
      if (mark != null && !_drawing) _details(mark, index + 1),
    ]);
  }

  Widget _picture() {
    final missing = ColoredBox(color: AppColors.surfaceRaised, child: Center(child: Icon(Icons.image_outlined, color: AppColors.textMuted)));
    final image = widget.image ?? (widget.photo.url == null ? null : NetworkImage(widget.photo.url!));
    if (image == null) return missing;
    return Image(image: image, fit: BoxFit.fill, semanticLabel: tr(widget.photo.caption.isEmpty ? 'Photo ${widget.photo.n}' : widget.photo.caption), errorBuilder: (_, __, ___) => missing);
  }

  static Rect _scaled(Rect r, Size s) => Rect.fromLTRB(r.left / 1000 * s.width, r.top / 1000 * s.height, r.right / 1000 * s.width, r.bottom / 1000 * s.height);

  List<Widget> _mark(VisualMark m, int n, Size s) {
    final r = _scaled(m.box, s);
    final on = m.id == widget.picked;
    final round = m.kind == 'point' || m.kind == 'arrow';
    // Small parts are hard to hit with a finger: the tap area is at least 36 points.
    final tap = Rect.fromCenter(center: r.center, width: r.width < 36 ? 36 : r.width, height: r.height < 36 ? 36 : r.height);
    final radius = round ? BorderRadius.circular(999) : BorderRadius.circular(5);
    return [
      Positioned.fromRect(
        rect: r,
        child: IgnorePointer(
          child: Container(
            decoration: BoxDecoration(borderRadius: radius, border: Border.all(color: Colors.white, width: on ? 5 : 3.5), color: m.kind == 'highlight' ? const Color(0x59F5C518) : null),
            foregroundDecoration: BoxDecoration(borderRadius: radius, border: Border.all(color: m.confidence == 'sure' ? _markRed : _markRed.withValues(alpha: 0.6), width: on ? 3.5 : 2)),
          ),
        ),
      ),
      Positioned(
        left: r.left,
        top: r.top > 24 ? r.top - 21 : r.top,
        child: IgnorePointer(
          child: Container(
            constraints: const BoxConstraints(minWidth: 20),
            padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 1),
            decoration: BoxDecoration(color: _markRed, borderRadius: BorderRadius.circular(5), border: Border.all(color: Colors.white)),
            child: Text('$n', textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, fontSize: 12, fontWeight: FontWeight.w700)),
          ),
        ),
      ),
      if (widget.onPick != null && !_drawing)
        Positioned.fromRect(
          rect: tap,
          child: Semantics(
            button: true,
            label: '$n: ${m.label}',
            child: GestureDetector(key: ValueKey('mark-$n'), behavior: HitTestBehavior.opaque, onTap: () => widget.onPick!(on ? null : m.id)),
          ),
        ),
    ];
  }

  Widget _details(VisualMark m, int n) {
    final standing = m.status == 'confirmed'
        ? (m.source == 'user' ? 'Marked by you' : 'You confirmed it')
        : const {'likely': 'Likely, not certain', 'guess': 'A guess'}[m.confidence] ?? '';
    return Container(
      key: const ValueKey('mark-details'),
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.fromLTRB(14, 10, 6, 10),
      decoration: BoxDecoration(color: AppColors.surface, borderRadius: BorderRadius.circular(AppRadii.lg), border: Border.all(color: AppColors.border)),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Expanded(
            child: Text.rich(TextSpan(children: [
              TextSpan(text: '$n. ${m.label}', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w700)),
              if (standing.isNotEmpty) TextSpan(text: ' · $standing', style: TextStyle(color: m.status == 'confirmed' ? AppColors.success : AppColors.textMuted)),
            ])),
          ),
          IconButton(visualDensity: VisualDensity.compact, iconSize: 18, tooltip: tr('Close'), icon: const Icon(Icons.close_rounded), onPressed: () => widget.onPick?.call(null)),
        ]),
        if (m.explanation.isNotEmpty) Padding(padding: const EdgeInsets.only(right: 8, bottom: 8), child: PlainText(m.explanation, style: TextStyle(color: AppColors.textSecondary))),
        Wrap(spacing: 8, runSpacing: 4, children: [
          if (widget.onArea != null) OutlinedButton(onPressed: widget.busy ? null : () => widget.onArea!(_box(m.box), null), child: const Text('Look closer')),
          if (widget.onVerdict != null && m.status == 'unverified') OutlinedButton(onPressed: widget.busy ? null : () => widget.onVerdict!(m, 'confirmed'), child: const Text('That’s right')),
          if (widget.onVerdict != null) OutlinedButton(onPressed: widget.busy ? null : () => widget.onVerdict!(m, 'rejected'), child: Text(m.source == 'user' ? 'Remove' : 'That’s wrong')),
        ]),
      ]),
    );
  }
}
