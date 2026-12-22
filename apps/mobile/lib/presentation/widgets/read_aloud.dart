import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:video_player/video_player.dart';

import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';

/// "Read aloud" with ARO Voice. Only one answer plays at a time: starting another stops this one.
/// Hidden when ARO Voice is switched off. Clips are watermarked as AI-made and cached per user by the server.
class ReadAloudButton extends ConsumerStatefulWidget {
  final String text;

  /// An icon only (chat answers) or an icon with a label (documents).
  final bool compact;

  /// A button that says Play and Stop (ARO Vision's answers).
  final bool play;

  /// How far the voice is, in thousandths of the text, while it speaks; null when it stops.
  final ValueChanged<int?>? onProgress;

  const ReadAloudButton({super.key, required this.text, this.compact = true, this.play = false, this.onProgress});

  @override
  ConsumerState<ReadAloudButton> createState() => _ReadAloudButtonState();
}

/// The player that is speaking now, so a new one can stop it.
_ReadAloudButtonState? _speaking;

class _ReadAloudButtonState extends ConsumerState<ReadAloudButton> {
  VideoPlayerController? _player; // plays the .m4a clip (audio only)
  bool _loading = false;
  bool _cut = false; // a long text is cut: how far the voice is then says nothing about the whole text

  bool get _playing => _player?.value.isPlaying ?? false;

  @override
  void dispose() {
    if (_speaking == this) _speaking = null;
    _player?.removeListener(_onTick);
    _player?.dispose();
    super.dispose();
  }

  void _onTick() {
    final p = _player;
    if (p == null || !mounted) return;
    if (p.value.isCompleted || (p.value.position >= p.value.duration && p.value.duration > Duration.zero)) {
      _stop();
    } else {
      setState(() {});
      final whole = p.value.duration.inMilliseconds;
      if (p.value.isPlaying && whole > 0) widget.onProgress?.call(_cut ? 0 : (p.value.position.inMilliseconds / whole * 1000).round());
    }
  }

  Future<void> _stop() async {
    final p = _player;
    _player = null;
    if (_speaking == this) _speaking = null;
    p?.removeListener(_onTick);
    // The screen follows at once; closing the player can take a moment.
    if (mounted) {
      setState(() {});
      widget.onProgress?.call(null);
    }
    if (p != null) {
      await p.pause();
      await p.dispose();
    }
  }

  Future<void> _start() async {
    final messenger = ScaffoldMessenger.of(context);
    final other = _speaking;
    if (other != null && other != this) await other._stop();
    _speaking = this;
    if (!mounted) return;
    setState(() => _loading = true);
    try {
      final clip = await ref.read(voiceClientProvider).speak(widget.text);
      if (!mounted || _speaking != this) return;
      final player = VideoPlayerController.networkUrl(Uri.parse(clip.url!));
      await player.initialize();
      if (!mounted || _speaking != this) {
        await player.dispose();
        return;
      }
      _cut = clip.truncated;
      player.addListener(_onTick);
      setState(() => _player = player);
      await player.play();
      if (clip.truncated) {
        messenger.showSnackBar(const SnackBar(content: Text('This answer is long, so ARO reads the first part.'), duration: Duration(seconds: 3)));
      }
    } catch (e) {
      if (_speaking == this) _speaking = null;
      final message = e.toString().replaceFirst(RegExp(r'^\w*Exception: '), '');
      messenger.showSnackBar(SnackBar(content: Text(message.isEmpty ? "Couldn't read this aloud." : message)));
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final enabled = ref.watch(voiceEnabledProvider).valueOrNull ?? false;
    if (!enabled || widget.text.trim().isEmpty) return const SizedBox.shrink();
    final icon = _loading
        ? SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2, color: AppColors.textMuted))
        : Icon(_playing ? Icons.stop_rounded : Icons.volume_up_outlined, size: 16, color: _playing ? AppColors.accentText : AppColors.textMuted);
    final label = _loading ? 'Preparing voice…' : (_playing ? 'Stop reading' : 'Read aloud');
    final onTap = _loading ? null : (_playing ? _stop : _start);
    if (widget.play) {
      return OutlinedButton.icon(
        onPressed: onTap,
        icon: _loading ? icon : Icon(_playing ? Icons.stop_rounded : Icons.play_arrow_rounded, size: 20),
        label: Text(_loading ? label : (_playing ? 'Stop' : 'Play')),
      );
    }
    if (widget.compact) {
      return Tooltip(
        message: label,
        child: InkWell(
          borderRadius: BorderRadius.circular(8),
          onTap: onTap,
          child: Padding(padding: const EdgeInsets.all(6), child: icon),
        ),
      );
    }
    return TextButton.icon(onPressed: onTap, icon: icon, label: Text(label));
  }
}
