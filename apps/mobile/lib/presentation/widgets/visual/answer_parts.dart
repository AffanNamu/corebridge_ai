import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/di/providers.dart';
import '../../../core/theme/app_theme.dart';
import '../../../domain/entities/visual_project.dart';
import '../read_aloud.dart';

const _whole = Rect.fromLTRB(0, 0, 1000, 1000);
const _move = Duration(milliseconds: 700);

/// One part of a photo, cut out on the device. [ring] draws the mark on it.
class CloseUp extends StatelessWidget {
  final VisualPhoto photo;
  final Rect box;
  final double aspect;
  final bool ring;
  const CloseUp({super.key, required this.photo, required this.box, required this.aspect, this.ring = false});

  @override
  Widget build(BuildContext context) {
    final still = MediaQuery.disableAnimationsOf(context) ? Duration.zero : _move;
    return AspectRatio(
      aspectRatio: aspect,
      child: ClipRect(
        child: LayoutBuilder(builder: (context, size) {
          final c = closeUp(box, photo.aspect, aspect);
          final w = size.maxWidth / c.width, h = size.maxHeight / c.height;
          return ColoredBox(
            color: Colors.black,
            child: Stack(clipBehavior: Clip.none, children: [
              AnimatedPositioned(
                duration: still, curve: Curves.easeInOut, left: -c.left * w, top: -c.top * h, width: w, height: h,
                child: Stack(children: [
                  Positioned.fill(child: Image.network(photo.url!, fit: BoxFit.fill, excludeFromSemantics: true, errorBuilder: (_, __, ___) => ColoredBox(color: AppColors.surfaceRaised))),
                  if (ring)
                    // Straight on the new part; only the photo glides there.
                    Positioned(
                      left: box.left / 1000 * w, top: box.top / 1000 * h, width: box.width / 1000 * w, height: box.height / 1000 * h,
                      child: DecoratedBox(
                        decoration: BoxDecoration(borderRadius: BorderRadius.circular(6), border: Border.all(color: Colors.white, width: 4)),
                        child: DecoratedBox(decoration: BoxDecoration(borderRadius: BorderRadius.circular(6), border: Border.all(color: const Color(0xFFD92D20), width: 2.5))),
                      ),
                    ),
                ]),
              ),
            ]),
          );
        }),
      ),
    );
  }
}

/// Under an answer: Play, and close-ups of the parts it talks about. While ARO reads the answer, the photo moves to each part
/// as it is named.
class AnswerParts extends ConsumerStatefulWidget {
  final VisualTurn turn;
  final VisualProject project;
  final ValueChanged<VisualMark> onOpen;
  const AnswerParts({super.key, required this.turn, required this.project, required this.onOpen});

  @override
  ConsumerState<AnswerParts> createState() => _AnswerPartsState();
}

class _AnswerPartsState extends ConsumerState<AnswerParts> {
  int? _at;

  void _progress(int? at) {
    if (!mounted) return;
    final starts = _at == null && at != null;
    setState(() => _at = at);
    if (starts) {
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted) Scrollable.ensureVisible(context, duration: const Duration(milliseconds: 250), alignmentPolicy: ScrollPositionAlignmentPolicy.keepVisibleAtEnd);
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.project;
    final parts = <({int at, int n, VisualMark mark, VisualPhoto photo})>[];
    for (final part in widget.turn.parts) {
      final mark = p.marks.where((m) => m.id == part.mark).firstOrNull;
      final photo = mark == null ? null : p.photos.where((i) => i.id == mark.imageId && i.url != null).firstOrNull;
      if (mark == null || photo == null) continue;
      parts.add((at: part.at, n: p.marksOn(photo.id).indexWhere((m) => m.id == mark.id) + 1, mark: mark, photo: photo));
    }
    final voice = ref.watch(voiceEnabledProvider).valueOrNull ?? false;
    if (!voice && parts.isEmpty) return const SizedBox.shrink();
    final at = _at;
    // The part comes a moment before its name is spoken.
    final now = at == null ? null : parts.where((x) => x.at <= at + 25).lastOrNull;
    return Padding(
      padding: const EdgeInsets.only(top: 10),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        if (at != null && parts.isNotEmpty)
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 520),
              child: ClipRRect(
                key: const ValueKey('play-stage'),
                borderRadius: BorderRadius.circular(AppRadii.lg),
                child: ColoredBox(
                  color: AppColors.surfaceRaised,
                  child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    CloseUp(photo: (now ?? parts.first).photo, box: now?.mark.box ?? _whole, aspect: 16 / 10, ring: now != null),
                    Padding(padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8), child: Text(now == null ? 'The whole photo' : '${now.n}. ${now.mark.label}', key: const ValueKey('play-caption'), style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600))),
                  ]),
                ),
              ),
            ),
          ),
        Wrap(spacing: 8, runSpacing: 8, children: [
          if (voice) ReadAloudButton(text: widget.turn.text, play: true, onProgress: _progress),
          for (final x in parts)
            Semantics(
              button: true,
              label: 'Part ${x.n}: ${x.mark.label}',
              child: GestureDetector(
                key: ValueKey('part-${x.n}'),
                onTap: () => widget.onOpen(x.mark),
                child: Container(
                  width: 104,
                  clipBehavior: Clip.antiAlias,
                  decoration: BoxDecoration(color: AppColors.surfaceRaised, borderRadius: BorderRadius.circular(AppRadii.md)),
                  foregroundDecoration: BoxDecoration(borderRadius: BorderRadius.circular(AppRadii.md), border: Border.all(color: now?.mark.id == x.mark.id ? AppColors.accentText : AppColors.border, width: 2)),
                  child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                    CloseUp(photo: x.photo, box: x.mark.box, aspect: 4 / 3),
                    Padding(padding: const EdgeInsets.fromLTRB(8, 4, 8, 6), child: ExcludeSemantics(child: Text('${x.n}. ${x.mark.label}', maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textSecondary, fontSize: 12)))),
                  ]),
                ),
              ),
            ),
        ]),
      ]),
    );
  }
}
