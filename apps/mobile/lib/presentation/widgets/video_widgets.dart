import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:video_player/video_player.dart';

import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';

/// Signed poster-frame links for ARO videos, keyed by asset id. [ids] is a comma-joined list (a stable family key).
/// Links last an hour; the provider is dropped when no list shows it, so a later visit signs fresh ones.
final posterUrlsProvider = FutureProvider.autoDispose.family<Map<String, String>, String>((ref, ids) async {
  if (ids.isEmpty) return const {};
  try {
    return await ref.watch(assetsClientProvider).posterUrls(ids.split(','));
  } catch (_) {
    return const {}; // No thumbnails is never an error worth showing.
  }
});

/// The width / height of an ARO video shape ('16:9', '9:16', '1:1').
double aspectRatioOf(Object? aspect) => switch (aspect) {
      '9:16' => 9 / 16,
      '1:1' => 1.0,
      _ => 16 / 9,
    };

const videoShapes = [('16:9', 'Wide', Icons.crop_landscape_rounded), ('9:16', 'Vertical', Icons.crop_portrait_rounded), ('1:1', 'Square', Icons.crop_square_rounded)];

/// Plays a video asset inside the app: its poster first, then the video from a short-lived signed link on tap.
class AroVideoPlayer extends ConsumerStatefulWidget {
  final String assetId;
  final Object? aspect;
  const AroVideoPlayer({super.key, required this.assetId, this.aspect});

  @override
  ConsumerState<AroVideoPlayer> createState() => _AroVideoPlayerState();
}

class _AroVideoPlayerState extends ConsumerState<AroVideoPlayer> {
  VideoPlayerController? _controller;
  bool _loading = false;
  String? _error;

  @override
  void dispose() {
    _controller?.dispose();
    super.dispose();
  }

  Future<void> _start() async {
    setState(() {
      _loading = true;
      _error = null;
    });
    try {
      final url = await ref.read(assetsClientProvider).fileUrl(widget.assetId);
      final controller = VideoPlayerController.networkUrl(Uri.parse(url));
      await controller.initialize();
      if (!mounted) {
        await controller.dispose();
        return;
      }
      controller.addListener(_onTick);
      setState(() => _controller = controller);
      await controller.play();
    } catch (e) {
      if (mounted) setState(() => _error = "Couldn't play it here. Try “Open in another app”.");
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  void _onTick() {
    if (mounted) setState(() {});
  }

  void _toggle() {
    final c = _controller;
    if (c == null) {
      _start();
      return;
    }
    final ended = c.value.position >= c.value.duration && c.value.duration > Duration.zero;
    if (ended) {
      c.seekTo(Duration.zero).then((_) => c.play());
    } else if (c.value.isPlaying) {
      c.pause();
    } else {
      c.play();
    }
  }

  @override
  Widget build(BuildContext context) {
    final c = _controller;
    final ratio = c != null && c.value.isInitialized ? c.value.aspectRatio : aspectRatioOf(widget.aspect);
    final poster = ref.watch(posterUrlsProvider(widget.assetId)).valueOrNull?[widget.assetId];
    final playing = c?.value.isPlaying ?? false;
    return Center(
      child: ConstrainedBox(
        // Keep vertical videos from filling the whole sheet.
        constraints: const BoxConstraints(maxHeight: 460),
        child: AspectRatio(
          aspectRatio: ratio,
          child: ClipRRect(
            borderRadius: BorderRadius.circular(AppRadii.md),
            child: Material(
              color: Colors.black,
              child: InkWell(
                onTap: _loading ? null : _toggle,
                child: Stack(
                  fit: StackFit.expand,
                  children: [
                    if (c != null && c.value.isInitialized)
                      VideoPlayer(c)
                    else if (poster != null)
                      Image.network(poster, fit: BoxFit.cover, errorBuilder: (_, __, ___) => const SizedBox.shrink()),
                    if (_loading)
                      const Center(child: CircularProgressIndicator(color: Colors.white))
                    else if (!playing)
                      Center(
                        child: Container(
                          padding: const EdgeInsets.all(14),
                          decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.55), shape: BoxShape.circle),
                          child: const Icon(Icons.play_arrow_rounded, color: Colors.white, size: 40),
                        ),
                      ),
                    if (c != null && c.value.isInitialized)
                      Positioned(
                        left: 0,
                        right: 0,
                        bottom: 0,
                        child: VideoProgressIndicator(c, allowScrubbing: true, padding: const EdgeInsets.only(top: 8)),
                      ),
                    if (_error != null)
                      Positioned(
                        left: 12,
                        right: 12,
                        bottom: 12,
                        child: Text(_error!, textAlign: TextAlign.center, style: const TextStyle(color: Colors.white, fontSize: 13)),
                      ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
