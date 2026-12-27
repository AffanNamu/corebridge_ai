import 'dart:math' as math;

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/l10n/ui.dart';
import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../domain/entities/aro_job.dart';
import 'asset_widgets.dart';

/// A plan made only of pictures (ARO Image) or posters. In chat it shows as pictures, not as a plan card.
bool isImagePlan(AroPlan plan) => plan.jobs.isNotEmpty && plan.jobs.every((j) => j.engine == 'image.generate' || j.engine == 'image.best' || isPoster(j));

/// A poster drawn by ARO's own code: it also has a PDF for printing.
bool isPoster(AroJob job) => job.engine == 'poster.make';

/// What a finished poster says about words that were left out.
List<String> posterNotes(AroJob job) => job.output['notes'] is List ? [...(job.output['notes'] as List).whereType<String>()] : const [];

/// The space where a picture is being made: rings that spread from the middle. Dark theme: green rings on the
/// surface. Light theme: white rings on ARO green. With animations turned off (or [still]) the rings stand still.
class ImageMaking extends StatefulWidget {
  final Widget? child;
  final bool still;
  const ImageMaking({super.key, this.child, this.still = false});

  @override
  State<ImageMaking> createState() => _ImageMakingState();
}

class _ImageMakingState extends State<ImageMaking> with SingleTickerProviderStateMixin {
  late final AnimationController _spin = AnimationController(vsync: this, duration: const Duration(milliseconds: 2400));

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final animate = !widget.still && !(MediaQuery.maybeDisableAnimationsOf(context) ?? false);
    if (animate && !_spin.isAnimating) {
      _spin.repeat();
    } else if (!animate) {
      _spin.stop();
    }
  }

  @override
  void dispose() {
    _spin.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final dark = AppColors.isDark;
    final ring = dark ? AppColors.accent : Colors.white;
    final decoration = widget.still
        ? BoxDecoration(
            color: dark ? AppColors.surface : AppColors.surfaceSoft,
            borderRadius: BorderRadius.circular(AppRadii.lg),
            border: Border.all(color: AppColors.accent.withValues(alpha: 0.3)),
          )
        : dark
            ? BoxDecoration(
                gradient: RadialGradient(colors: [AppColors.accent.withValues(alpha: 0.12), AppColors.surface], stops: const [0, 0.62]),
                borderRadius: BorderRadius.circular(AppRadii.lg),
                border: Border.all(color: AppColors.accent.withValues(alpha: 0.28)),
              )
            : BoxDecoration(gradient: AppColors.brandGradient, borderRadius: BorderRadius.circular(AppRadii.lg));
    return Semantics(
      label: widget.still ? null : 'Making your image',
      liveRegion: !widget.still,
      child: AspectRatio(
        aspectRatio: 1,
        child: DecoratedBox(
          decoration: decoration,
          child: Stack(alignment: Alignment.center, children: [
            if (!widget.still)
              Positioned.fill(
                child: AnimatedBuilder(
                  animation: _spin,
                  builder: (_, __) => CustomPaint(painter: _RingsPainter(_spin.value, ring, moving: _spin.isAnimating)),
                ),
              ),
            if (widget.child != null) Padding(padding: const EdgeInsets.all(24), child: widget.child),
          ]),
        ),
      ),
    );
  }
}

class _RingsPainter extends CustomPainter {
  final double t;
  final Color color;
  final bool moving;
  _RingsPainter(this.t, this.color, {required this.moving});

  @override
  void paint(Canvas canvas, Size size) {
    final centre = size.center(Offset.zero);
    final base = size.shortestSide * 0.13; // the ring's resting radius
    for (var i = 0; i < 3; i++) {
      final double phase = moving ? (t + i / 3) % 1.0 : 0.25 + i * 0.25;
      final eased = Curves.easeOutCubic.transform(phase);
      final radius = base * (0.35 + eased * 3.05);
      final opacity = moving ? (1 - phase) * 0.95 : 0.35;
      canvas.drawCircle(
        centre,
        radius,
        Paint()
          ..style = PaintingStyle.stroke
          ..strokeWidth = 2
          ..color = color.withValues(alpha: opacity),
      );
    }
    final pulse = moving ? 0.85 + 0.25 * (0.5 + 0.5 * math.sin(t * 4 * math.pi)) : 1.0;
    final core = size.shortestSide * 0.045 * pulse;
    canvas.drawCircle(
        centre,
        core * 2.2,
        Paint()
          ..color = color.withValues(alpha: 0.18)
          ..maskFilter = const MaskFilter.blur(BlurStyle.normal, 12));
    canvas.drawCircle(centre, core, Paint()..color = color);
  }

  @override
  bool shouldRepaint(_RingsPainter old) => old.t != t || old.color != color || old.moving != moving;
}

/// An image plan in chat (no network, so it can be tested): a placeholder per picture while it is made, then the
/// pictures. [shotBuilder] shows a finished picture (with Download).
class ImagePlanView extends StatelessWidget {
  final AroPlan? plan;
  final bool busy;
  final VoidCallback? onApprove;
  final VoidCallback? onCancel;
  final Widget Function(AroJob job) shotBuilder;

  const ImagePlanView({super.key, required this.plan, this.busy = false, this.onApprove, this.onCancel, required this.shotBuilder});

  Widget _note(String text, {Color? color}) =>
      Text(text, textAlign: TextAlign.center, style: TextStyle(color: color ?? AppColors.textSecondary, fontSize: 13.5, height: 1.35));

  Widget _job(AroJob job) => switch (job.state) {
        JobState.completed when job.assetId != null => shotBuilder(job),
        JobState.failed => ImageMaking(still: true, child: _note(job.errorMessage ?? 'The image could not be made. Your credits were returned.')),
        JobState.cancelled => ImageMaking(still: true, child: _note('Cancelled', color: AppColors.textMuted)),
        JobState.completed => ImageMaking(still: true, child: _note('The picture could not be shown.', color: AppColors.textMuted)),
        _ => const ImageMaking(),
      };

  @override
  Widget build(BuildContext context) {
    final p = plan;
    final List<Widget> tiles;
    if (p == null) {
      tiles = const [ImageMaking()];
    } else if (p.isProposed) {
      // Older plans that were not started at once: one tap to start.
      final many = p.jobs.length > 1;
      tiles = [
        ImageMaking(
          still: true,
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            FilledButton(
              key: const ValueKey('image-make'),
              onPressed: busy ? null : onApprove,
              child: Text('Make ${many ? '${p.jobs.length} images' : 'the image'} · ${p.totalCredits} credits'),
            ),
            const SizedBox(height: 6),
            TextButton(onPressed: busy ? null : onCancel, child: const Text('Cancel')),
          ]),
        ),
      ];
    } else {
      tiles = [for (final j in p.jobs) _job(j)];
    }
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: LayoutBuilder(builder: (context, box) {
        final two = tiles.length > 1 && box.maxWidth >= 520;
        final width = two ? (box.maxWidth - 10) / 2 : math.min(box.maxWidth, 440.0);
        return Wrap(spacing: 10, runSpacing: 10, children: [for (final t in tiles) SizedBox(width: width, child: t)]);
      }),
    );
  }
}

/// A finished picture in chat: the image with a Download button on it. Tapping the picture opens it.
class ImageShot extends ConsumerStatefulWidget {
  final String assetId;
  final bool pdf;
  final List<String> notes;
  const ImageShot({super.key, required this.assetId, this.pdf = false, this.notes = const []});

  @override
  ConsumerState<ImageShot> createState() => _ImageShotState();
}

class _ImageShotState extends ConsumerState<ImageShot> {
  String? _url;
  String? _error;
  bool _busy = false;

  @override
  void initState() {
    super.initState();
    ref.read(assetsClientProvider).fileUrl(widget.assetId, small: true).then((u) {
      if (mounted) setState(() => _url = u);
    }).catchError((Object e) {
      if (mounted) setState(() => _error = _clean(e));
    });
  }

  static String _clean(Object e) => e.toString().replaceFirst(RegExp(r'^\w+(Exception|Error): '), '');

  Future<void> _download({bool pdf = false}) async {
    setState(() => _busy = true);
    try {
      // A fresh link: the one on screen may have expired.
      final url = await ref.read(assetsClientProvider).fileUrl(widget.assetId, pdf: pdf);
      await launchUrl(Uri.parse(url), mode: LaunchMode.externalApplication);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text("Couldn't download: ${_clean(e)}")));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _open() async {
    try {
      final asset = await ref.read(assetsClientProvider).getAsset(widget.assetId);
      if (mounted) await showAssetSheet(context, ref, asset);
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text("Couldn't open the picture: ${_clean(e)}")));
    }
  }

  @override
  Widget build(BuildContext context) {
    final url = _url;
    if (url == null) {
      return _error == null
          ? const ImageMaking()
          : ImageMaking(
              still: true,
              child: Text("Couldn't show the picture: $_error", textAlign: TextAlign.center, style: TextStyle(color: AppColors.textMuted)));
    }
    return ImageShotView(url: url, busy: _busy, onDownload: _download, onOpen: _open, onPdf: widget.pdf ? () => _download(pdf: true) : null, notes: widget.notes);
  }
}

/// The finished picture itself (no network), so it can be tested.
class ImageShotView extends StatelessWidget {
  final String url;
  final bool busy;
  final VoidCallback onDownload;
  final VoidCallback onOpen;

  /// Set for a poster: its PDF for printing.
  final VoidCallback? onPdf;
  final List<String> notes;
  const ImageShotView({super.key, required this.url, this.busy = false, required this.onDownload, required this.onOpen, this.onPdf, this.notes = const []});

  @override
  Widget build(BuildContext context) => Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
        _picture(),
        for (final n in notes) Padding(padding: const EdgeInsets.only(top: 8), child: PlainText(n, style: TextStyle(color: AppColors.textSecondary, fontSize: 13.5, height: 1.35))),
      ]);

  Widget _picture() => ClipRRect(
        borderRadius: BorderRadius.circular(AppRadii.lg),
        child: Stack(children: [
          GestureDetector(
            onTap: onOpen,
            child: ColoredBox(
              color: AppColors.canvas,
              child: Image.network(
                url,
                fit: BoxFit.contain,
                semanticLabel: onPdf == null ? tr('Picture made by ARO Image') : tr('Poster made by ARO'),
                loadingBuilder: (_, child, progress) => progress == null ? child : const ImageMaking(),
                errorBuilder: (_, __, ___) =>
                    AspectRatio(aspectRatio: 1, child: Center(child: Icon(Icons.broken_image_outlined, color: AppColors.textMuted, size: 40))),
              ),
            ),
          ),
          if (onPdf != null)
            Positioned(
              right: 68,
              bottom: 10,
              child: Tooltip(
                message: tr('Download the PDF for printing'),
                child: Material(
                  color: Colors.black.withValues(alpha: 0.55),
                  shape: const StadiumBorder(),
                  child: InkWell(
                    key: const ValueKey('poster-pdf'),
                    customBorder: const StadiumBorder(),
                    onTap: busy ? null : onPdf,
                    child: const SizedBox(
                      height: 48,
                      child: Padding(
                        padding: EdgeInsets.symmetric(horizontal: 16),
                        child: Row(mainAxisSize: MainAxisSize.min, children: [
                          Icon(Icons.picture_as_pdf_rounded, color: Colors.white, size: 18),
                          SizedBox(width: 6),
                          PlainText('PDF', style: TextStyle(color: Colors.white, fontWeight: FontWeight.w600)),
                        ]),
                      ),
                    ),
                  ),
                ),
              ),
            ),
          Positioned(
            right: 10,
            bottom: 10,
            child: Material(
              color: Colors.black.withValues(alpha: 0.55),
              shape: const CircleBorder(),
              child: IconButton(
                key: const ValueKey('image-download'),
                tooltip: tr('Download'),
                onPressed: busy ? null : onDownload,
                icon: busy
                    ? const SizedBox(width: 20, height: 20, child: CircularProgressIndicator(strokeWidth: 2, color: Colors.white))
                    : const Icon(Icons.download_rounded, color: Colors.white),
              ),
            ),
          ),
        ]),
      );
}
