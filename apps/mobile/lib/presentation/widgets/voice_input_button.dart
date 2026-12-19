import 'package:flutter/material.dart';
import 'package:flutter_animate/flutter_animate.dart';
import '../../core/services/voice_input_service.dart';
import '../../core/theme/app_theme.dart';

/// A mic button that dictates into [controller]: tap to start, tap again to stop. What is said is added after
/// what was already typed. Screens that send the text call [VoiceInputButtonState.stop] first (through a GlobalKey)
/// so a late result from the speech engine cannot put the sent words back in the box.
class VoiceInputButton extends StatefulWidget {
  final TextEditingController controller;
  final ValueChanged<bool>? onListeningChanged;
  final bool enabled;

  const VoiceInputButton({super.key, required this.controller, this.onListeningChanged, this.enabled = true});

  @override
  State<VoiceInputButton> createState() => VoiceInputButtonState();
}

class VoiceInputButtonState extends State<VoiceInputButton> {
  final _voice = VoiceInputService();
  bool _listening = false;
  String _before = '';

  bool get listening => _listening;

  void _set(bool on) {
    if (!mounted) return;
    setState(() => _listening = on);
    widget.onListeningChanged?.call(on);
  }

  /// Stops dictation. Safe to call when it is not running.
  Future<void> stop() async {
    if (!_listening) return;
    await _voice.stopListening();
    _set(false);
  }

  Future<void> _toggle() async {
    if (_listening) return stop();
    _before = widget.controller.text;
    final started = await _voice.startListening(onResult: (text, _) {
      if (!mounted) return;
      final sep = _before.trim().isEmpty ? '' : ' ';
      widget.controller.text = '$_before$sep$text';
      widget.controller.selection = TextSelection.collapsed(offset: widget.controller.text.length);
    });
    if (!started) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Microphone permission is needed for voice input.')));
      }
      return;
    }
    _set(true);
  }

  @override
  void dispose() {
    _voice.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    if (_listening) return BreathingMicButton(onTap: _toggle);
    return IconButton(
      icon: Icon(Icons.mic_none_rounded, color: AppColors.textSecondary),
      tooltip: 'Speak your message',
      onPressed: widget.enabled ? _toggle : null,
    );
  }
}

/// The mic button while recording: a soft glow that breathes in and out, so it is obvious the app is listening.
/// Tapping it stops recording.
class BreathingMicButton extends StatelessWidget {
  final VoidCallback onTap;

  const BreathingMicButton({super.key, required this.onTap});

  @override
  Widget build(BuildContext context) {
    final glow = Container(
      width: 34,
      height: 34,
      decoration: BoxDecoration(
        shape: BoxShape.circle,
        color: AppColors.accent.withValues(alpha: AppColors.isDark ? 0.25 : 0.18),
        boxShadow: AppColors.glow(strength: 1.4),
      ),
    );
    return Tooltip(
      message: 'Stop listening',
      child: InkWell(
        customBorder: const CircleBorder(),
        onTap: onTap,
        child: SizedBox(
          width: 48,
          height: 48,
          child: Stack(
            alignment: Alignment.center,
            children: [
              if (MediaQuery.of(context).disableAnimations)
                glow // Reduced motion: a steady glow still shows ARO is listening.
              else
                glow
                    .animate(onPlay: (controller) => controller.repeat(reverse: true))
                    .scaleXY(begin: 0.85, end: 1.2, duration: 800.ms, curve: Curves.easeInOut)
                    .fade(begin: 0.55, end: 1.0, duration: 800.ms, curve: Curves.easeInOut),
              Icon(Icons.mic_rounded, color: AppColors.accentText, size: 20),
            ],
          ),
        ),
      ),
    );
  }
}
