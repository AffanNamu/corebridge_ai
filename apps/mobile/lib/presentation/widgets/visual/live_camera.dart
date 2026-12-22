import 'dart:async';
import 'dart:typed_data';

import 'package:camera/camera.dart';
import 'package:flutter/material.dart';

import 'camera_eye.dart';

const visualPhotoCare = 'Don’t photograph people, patient names, passwords or confidential papers. At work, ask if photos are allowed.';

/// The live camera. The picture stays on this phone: one still picture is sent when the user asks something, or, only if
/// they switch it on, when the scene has clearly changed. No sound, no recording, and the camera goes off when the app
/// goes to the background or the user leaves.
class LiveCamera extends StatefulWidget {
  final bool busy;

  /// ARO's answer to what this camera showed.
  final String reply;
  final void Function(Uint8List jpeg, String text) onAsk;
  final VoidCallback onClose;

  /// Turns the camera on right away (the user just tapped "Live camera"); the phone still asks for permission.
  final bool startNow;
  const LiveCamera({super.key, required this.busy, required this.reply, required this.onAsk, required this.onClose, this.startNow = false});

  @override
  State<LiveCamera> createState() => _LiveCameraState();
}

class _LiveCameraState extends State<LiveCamera> {
  final _text = TextEditingController();
  late final _eye = CameraEye()..addListener(_changed);
  bool _paused = false, _asked = false;
  Offset? _focus;

  void _changed() {
    if (mounted) setState(() {});
  }

  @override
  void initState() {
    super.initState();
    if (widget.startNow) WidgetsBinding.instance.addPostFrameCallback((_) => _eye.start());
  }

  @override
  void dispose() {
    _eye.removeListener(_changed);
    _eye.dispose();
    _text.dispose();
    super.dispose();
  }

  Future<void> _pause() async {
    if (_paused) {
      await _eye.start();
      if (mounted) setState(() => _paused = !_eye.on);
      return;
    }
    // Paused: the camera itself is off, not only the picture.
    await _eye.off();
    if (mounted) setState(() => _paused = true);
  }

  void _setAuto(bool on) => on
      ? _eye.watch(() {
          final typed = _text.text.trim();
          _send(typed.isEmpty ? 'The picture has changed. What do you see now, and does it matter for the next step?' : typed);
        }, may: () => !widget.busy)
      : _eye.unwatch();

  Future<void> _send(String text) async {
    if (!_eye.on || widget.busy || _eye.taking) return;
    final bytes = await _eye.take();
    if (bytes == null || !mounted) return;
    _text.clear();
    setState(() => _asked = true);
    widget.onAsk(bytes, text);
  }

  void _tapFocus(TapUpDetails d, Size s) {
    _eye.focus(Offset((d.localPosition.dx / s.width).clamp(0, 1), (d.localPosition.dy / s.height).clamp(0, 1)));
    setState(() => _focus = d.localPosition);
    Timer(const Duration(milliseconds: 900), () { if (mounted) setState(() => _focus = null); });
  }

  @override
  Widget build(BuildContext context) {
    final on = _eye.on;
    return ColoredBox(
      key: const ValueKey('live-camera'),
      color: Colors.black,
      child: DefaultTextStyle.merge(
        style: const TextStyle(color: Colors.white),
        child: Column(children: [
          Expanded(
            child: Stack(fit: StackFit.expand, children: [
              if (on)
                Center(
                  child: CameraPreview(_eye.controller!, child: LayoutBuilder(builder: (context, size) => GestureDetector(behavior: HitTestBehavior.opaque, onTapUp: (d) => _tapFocus(d, size.biggest)))),
                )
              else
                _startCard(),
              if (on && _focus != null)
                Positioned(left: _focus!.dx - 28, top: _focus!.dy - 28, child: IgnorePointer(child: Container(width: 56, height: 56, decoration: BoxDecoration(border: Border.all(color: Colors.white, width: 2), borderRadius: BorderRadius.circular(8))))),
              if (on || _paused)
                Positioned(
                  left: 12,
                  top: 12,
                  child: Semantics(
                    liveRegion: true,
                    child: Container(
                      padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                      decoration: BoxDecoration(color: Colors.black.withValues(alpha: 0.7), borderRadius: BorderRadius.circular(99)),
                      child: Row(mainAxisSize: MainAxisSize.min, children: [
                        Container(width: 10, height: 10, decoration: BoxDecoration(shape: BoxShape.circle, color: on ? const Color(0xFFFF3B30) : Colors.white54)),
                        const SizedBox(width: 8),
                        Text(on ? 'Camera on' : 'Camera paused', style: const TextStyle(fontSize: 12, fontWeight: FontWeight.w600)),
                      ]),
                    ),
                  ),
                ),
              Positioned(
                right: 8,
                top: 6,
                child: IconButton.filled(
                  style: IconButton.styleFrom(backgroundColor: Colors.black.withValues(alpha: 0.7), foregroundColor: Colors.white),
                  tooltip: 'Turn off the camera',
                  icon: const Icon(Icons.close_rounded),
                  onPressed: () async {
                    await _eye.off();
                    widget.onClose();
                  },
                ),
              ),
            ]),
          ),
          if (on || _paused) _controls(on),
        ]),
      ),
    );
  }

  Widget _startCard() => Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.fromLTRB(24, 56, 24, 24),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            const Icon(Icons.videocam_outlined, size: 32, color: Colors.white),
            const SizedBox(height: 12),
            Text(_eye.error.isNotEmpty ? _eye.error : _paused ? 'The camera is off. Resume when you are ready.' : 'ARO sees a still picture only when you ask something. Nothing is recorded, and there is no sound.', textAlign: TextAlign.center),
            const SizedBox(height: 8),
            const Text(visualPhotoCare, textAlign: TextAlign.center, style: TextStyle(color: Colors.white70, fontSize: 12)),
            const SizedBox(height: 16),
            if (!_paused)
              FilledButton.icon(
                key: const ValueKey('camera-on'),
                onPressed: _eye.starting ? null : _eye.start,
                icon: _eye.starting ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.videocam_rounded),
                label: const Text('Turn on the camera'),
              ),
          ]),
        ),
      );

  Widget _controls(bool on) {
    Widget button(IconData icon, String label, VoidCallback? onTap, {bool active = false}) => TextButton.icon(
          style: TextButton.styleFrom(foregroundColor: Colors.white, disabledForegroundColor: Colors.white38, backgroundColor: Colors.white.withValues(alpha: active ? 0.3 : 0.1)),
          onPressed: onTap,
          icon: Icon(icon, size: 18),
          label: Text(label),
        );
    return SafeArea(
      top: false,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(12, 10, 12, 10),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          if (on && _eye.error.isNotEmpty) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(_eye.error, style: const TextStyle(color: Colors.white70))),
          if (_asked && (widget.busy || widget.reply.isNotEmpty))
            Container(
              constraints: const BoxConstraints(maxHeight: 130),
              margin: const EdgeInsets.only(bottom: 10),
              padding: const EdgeInsets.all(12),
              decoration: BoxDecoration(color: Colors.white.withValues(alpha: 0.12), borderRadius: BorderRadius.circular(14)),
              child: SingleChildScrollView(child: Text(widget.reply.isEmpty ? 'ARO is looking…' : widget.reply.replaceAll('**', ''))),
            ),
          Row(children: [
            Expanded(
              child: TextField(
                controller: _text,
                style: const TextStyle(color: Colors.white),
                decoration: InputDecoration(
                  hintText: 'Ask about what the camera sees',
                  hintStyle: const TextStyle(color: Colors.white60),
                  filled: true,
                  fillColor: Colors.white.withValues(alpha: 0.12),
                  isDense: true,
                ),
                onSubmitted: (_) => _ask(on),
              ),
            ),
            const SizedBox(width: 8),
            FilledButton.icon(key: const ValueKey('camera-ask'), onPressed: on && !widget.busy && !_eye.taking ? () => _ask(on) : null, icon: const Icon(Icons.send_rounded, size: 18), label: const Text('Ask')),
          ]),
          const SizedBox(height: 8),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(children: [
              button(_paused ? Icons.play_arrow_rounded : Icons.pause_rounded, _paused ? 'Resume' : 'Pause', _eye.starting ? null : _pause),
              const SizedBox(width: 8),
              button(Icons.cameraswitch_rounded, 'Switch', on && _eye.canSwitch ? _eye.switchSide : null),
              const SizedBox(width: 8),
              button(Icons.flashlight_on_rounded, 'Light', on ? _eye.toggleTorch : null, active: _eye.torch),
            ]),
          ),
          if (on && _eye.maxZoom > _eye.minZoom)
            Row(children: [
              const Icon(Icons.zoom_in_rounded, color: Colors.white70, size: 20),
              Expanded(
                child: Slider(
                  value: _eye.zoom,
                  min: _eye.minZoom,
                  max: _eye.maxZoom,
                  semanticFormatterCallback: (v) => 'Zoom ${v.toStringAsFixed(1)}',
                  onChanged: _eye.setZoom,
                ),
              ),
            ]),
          if (on)
            Material(
              color: Colors.transparent,
              child: SwitchListTile(
                key: const ValueKey('camera-auto'),
                contentPadding: EdgeInsets.zero,
                dense: true,
                value: _eye.watching,
                onChanged: _setAuto,
                title: const Text('Look again when the picture changes', style: TextStyle(color: Colors.white, fontSize: 14)),
                subtitle: const Text('10 times at most', style: TextStyle(color: Colors.white60, fontSize: 12)),
              ),
            ),
        ]),
      ),
    );
  }

  void _ask(bool on) {
    if (!on) return;
    final t = _text.text.trim();
    _send(t.isEmpty ? 'What do you see here?' : t);
  }
}
