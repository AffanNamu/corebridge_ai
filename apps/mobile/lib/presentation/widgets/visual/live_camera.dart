import 'dart:async';
import 'dart:typed_data';

import 'package:camera/camera.dart';
import 'package:flutter/material.dart';

import '../../../core/utils/scene_watch.dart';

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

class _LiveCameraState extends State<LiveCamera> with WidgetsBindingObserver {
  final _text = TextEditingController();
  final _clock = Stopwatch()..start();
  CameraController? _camera;
  List<CameraDescription> _all = const [];
  CameraDescription? _which;
  SceneWatch _watch = SceneWatch();
  Uint8List? _scene;
  Duration _lastFrame = Duration.zero;
  bool _starting = false, _paused = false, _auto = false, _torch = false, _asked = false, _taking = false;
  double _zoom = 1, _minZoom = 1, _maxZoom = 1;
  String _error = '';
  Offset? _focus;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    if (widget.startNow) WidgetsBinding.instance.addPostFrameCallback((_) => _start());
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _camera?.dispose();
    _text.dispose();
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (_camera == null || (state != AppLifecycleState.paused && state != AppLifecycleState.hidden)) return;
    _off();
    setState(() => _error = 'The camera was switched off while you were away.');
  }

  Future<void> _off() async {
    final c = _camera;
    if (mounted) setState(() { _camera = null; _auto = false; _torch = false; _scene = null; });
    await c?.dispose();
  }

  Future<void> _start() async {
    if (_starting) return;
    setState(() { _starting = true; _error = ''; });
    CameraController? c;
    try {
      await _off();
      if (_all.isEmpty) _all = await availableCameras();
      if (_all.isEmpty) throw CameraException('none', 'none');
      _which ??= _all.firstWhere((d) => d.lensDirection == CameraLensDirection.back, orElse: () => _all.first);
      c = CameraController(_which!, ResolutionPreset.high, enableAudio: false);
      await c.initialize();
      // Otherwise a dark room would set off the flash at every look.
      await c.setFlashMode(FlashMode.off).catchError((_) {});
      final zoom = [await c.getMinZoomLevel(), await c.getMaxZoomLevel()];
      if (!mounted) return unawaited(c.dispose());
      setState(() { _camera = c; _paused = false; _minZoom = zoom[0]; _maxZoom = zoom[1].clamp(zoom[0], 8); _zoom = zoom[0]; });
      _watch = SceneWatch();
    } catch (e) {
      unawaited(c?.dispose());
      final code = e is CameraException ? e.code : '';
      if (mounted) {
        setState(() => _error = switch (code) {
              'CameraAccessDenied' || 'CameraAccessDeniedWithoutPrompt' || 'CameraAccessRestricted' => 'ARO may not use the camera. Allow it in your phone’s settings, or upload a photo.',
              'none' => 'No camera was found. Upload a photo instead.',
              _ => 'The camera could not be started. Upload a photo instead.',
            });
      }
    } finally {
      if (mounted) setState(() => _starting = false);
    }
  }

  Future<void> _pause() async {
    if (_paused) return _start();
    // Paused: the camera itself is off, not only the picture.
    await _off();
    if (mounted) setState(() => _paused = true);
  }

  Future<void> _switch() async {
    if (_all.length < 2) return;
    final other = _all.where((d) => d.lensDirection != _which!.lensDirection).firstOrNull ?? _all[(_all.indexOf(_which!) + 1) % _all.length];
    _which = other;
    await _start();
  }

  Future<void> _setAuto(bool on) async {
    final c = _camera;
    if (c == null) return;
    try {
      if (on && !c.value.isStreamingImages) {
        _watch = SceneWatch();
        await c.startImageStream(_frame);
      } else if (!on && c.value.isStreamingImages) {
        await c.stopImageStream();
      }
      if (mounted) setState(() => _auto = on);
    } catch (_) {
      if (mounted) setState(() { _auto = false; _error = 'This phone can’t watch for changes. Tap Ask when you want ARO to look.'; });
    }
  }

  void _frame(CameraImage image) {
    final now = _clock.elapsed;
    if (now - _lastFrame < const Duration(milliseconds: 500) || image.planes.isEmpty) return;
    _lastFrame = now;
    final p = image.planes.first;
    final scene = SceneWatch.small(p.bytes, frameWidth: image.width, frameHeight: image.height, bytesPerRow: p.bytesPerRow, bytesPerPixel: p.bytesPerPixel ?? 1);
    if (_scene == null) _watch.mark(scene, now);
    _scene = scene;
    if (widget.busy || _taking || !mounted) return;
    if (_watch.look(scene, now)) {
      final typed = _text.text.trim();
      _send(typed.isEmpty ? 'The picture has changed. What do you see now, and does it matter for the next step?' : typed);
    }
    if (_watch.looks >= _watch.limit) _setAuto(false);
  }

  Future<void> _send(String text) async {
    final c = _camera;
    if (c == null || widget.busy || _taking) return;
    setState(() => _taking = true);
    try {
      final bytes = await (await c.takePicture()).readAsBytes();
      if (!mounted) return;
      if (_scene != null) _watch.mark(_scene!, _clock.elapsed);
      _text.clear();
      setState(() => _asked = true);
      widget.onAsk(bytes, text);
    } catch (_) {
      if (mounted) setState(() => _error = 'The picture could not be taken. Try again.');
    } finally {
      if (mounted) setState(() => _taking = false);
    }
  }

  void _tapFocus(TapUpDetails d, Size s) {
    final at = Offset((d.localPosition.dx / s.width).clamp(0, 1), (d.localPosition.dy / s.height).clamp(0, 1));
    _camera?.setFocusPoint(at).catchError((_) {});
    _camera?.setExposurePoint(at).catchError((_) {});
    setState(() => _focus = d.localPosition);
    Timer(const Duration(milliseconds: 900), () { if (mounted) setState(() => _focus = null); });
  }

  @override
  Widget build(BuildContext context) {
    final c = _camera;
    final on = c != null && c.value.isInitialized;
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
                  child: CameraPreview(c, child: LayoutBuilder(builder: (context, size) => GestureDetector(behavior: HitTestBehavior.opaque, onTapUp: (d) => _tapFocus(d, size.biggest)))),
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
                    await _off();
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
            Text(_error.isNotEmpty ? _error : _paused ? 'The camera is off. Resume when you are ready.' : 'ARO sees a still picture only when you ask something. Nothing is recorded, and there is no sound.', textAlign: TextAlign.center),
            const SizedBox(height: 8),
            const Text(visualPhotoCare, textAlign: TextAlign.center, style: TextStyle(color: Colors.white70, fontSize: 12)),
            const SizedBox(height: 16),
            if (!_paused)
              FilledButton.icon(
                key: const ValueKey('camera-on'),
                onPressed: _starting ? null : _start,
                icon: _starting ? const SizedBox(width: 16, height: 16, child: CircularProgressIndicator(strokeWidth: 2)) : const Icon(Icons.videocam_rounded),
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
          if (on && _error.isNotEmpty) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(_error, style: const TextStyle(color: Colors.white70))),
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
            FilledButton.icon(key: const ValueKey('camera-ask'), onPressed: on && !widget.busy && !_taking ? () => _ask(on) : null, icon: const Icon(Icons.send_rounded, size: 18), label: const Text('Ask')),
          ]),
          const SizedBox(height: 8),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: Row(children: [
              button(_paused ? Icons.play_arrow_rounded : Icons.pause_rounded, _paused ? 'Resume' : 'Pause', _starting ? null : _pause),
              const SizedBox(width: 8),
              button(Icons.cameraswitch_rounded, 'Switch', on && _all.length > 1 ? _switch : null),
              const SizedBox(width: 8),
              button(Icons.flashlight_on_rounded, 'Light', on
                  ? () async {
                      try {
                        await _camera!.setFlashMode(_torch ? FlashMode.off : FlashMode.torch);
                        if (mounted) setState(() => _torch = !_torch);
                      } catch (_) {
                        if (mounted) setState(() => _error = 'This camera has no light.');
                      }
                    }
                  : null, active: _torch),
            ]),
          ),
          if (on && _maxZoom > _minZoom)
            Row(children: [
              const Icon(Icons.zoom_in_rounded, color: Colors.white70, size: 20),
              Expanded(
                child: Slider(
                  value: _zoom,
                  min: _minZoom,
                  max: _maxZoom,
                  semanticFormatterCallback: (v) => 'Zoom ${v.toStringAsFixed(1)}',
                  onChanged: (v) {
                    setState(() => _zoom = v);
                    _camera?.setZoomLevel(v).catchError((_) {});
                  },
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
                value: _auto,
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
