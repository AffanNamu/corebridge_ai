import 'dart:async';
import 'dart:typed_data';

import 'package:camera/camera.dart';
import 'package:flutter/widgets.dart';

import '../../../core/utils/scene_watch.dart';

/// The phone's camera for ARO Vision and ARO Live. The picture stays on the phone: [take] makes one still picture when
/// it is needed. No sound, no recording, no flash, and it goes off when the app goes to the background.
class CameraEye extends ChangeNotifier with WidgetsBindingObserver {
  /// Looks by itself at most this often.
  final SceneWatch Function() newWatch;
  final CameraLensDirection side;
  CameraEye({this.newWatch = SceneWatch.new, this.side = CameraLensDirection.back}) {
    WidgetsBinding.instance.addObserver(this);
  }

  final _clock = Stopwatch()..start();
  CameraController? _camera;
  List<CameraDescription> _all = const [];
  CameraDescription? _which;
  late SceneWatch _watch = newWatch();
  Uint8List? _scene;
  Duration _lastFrame = Duration.zero;
  VoidCallback? _onChange;
  bool Function()? _may;
  bool _gone = false;

  bool starting = false, taking = false, torch = false;
  double zoom = 1, minZoom = 1, maxZoom = 1;
  String error = '';

  bool get on => _camera?.value.isInitialized ?? false;
  bool get watching => _onChange != null;
  bool get canSwitch => _all.length > 1;
  CameraController? get controller => on ? _camera : null;

  void _tell() {
    if (!_gone) notifyListeners();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (_camera == null || (state != AppLifecycleState.paused && state != AppLifecycleState.hidden)) return;
    off();
    error = 'The camera was switched off while you were away.';
    _tell();
  }

  Future<void> off() async {
    final c = _camera;
    _camera = null;
    _onChange = null;
    _may = null;
    _scene = null;
    torch = false;
    _tell();
    await c?.dispose();
  }

  Future<void> start() async {
    if (starting) return;
    starting = true;
    error = '';
    _tell();
    CameraController? c;
    try {
      await off();
      if (_all.isEmpty) _all = await availableCameras();
      if (_all.isEmpty) throw CameraException('none', 'none');
      _which ??= _all.firstWhere((d) => d.lensDirection == side, orElse: () => _all.first);
      c = CameraController(_which!, ResolutionPreset.high, enableAudio: false);
      await c.initialize();
      // Otherwise a dark room would set off the flash at every look.
      await c.setFlashMode(FlashMode.off).catchError((_) {});
      final range = [await c.getMinZoomLevel(), await c.getMaxZoomLevel()];
      if (_gone) return unawaited(c.dispose());
      _camera = c;
      minZoom = zoom = range[0];
      maxZoom = range[1].clamp(range[0], 8);
      _watch = newWatch();
    } catch (e) {
      unawaited(c?.dispose());
      final code = e is CameraException ? e.code : '';
      error = switch (code) {
        'CameraAccessDenied' || 'CameraAccessDeniedWithoutPrompt' || 'CameraAccessRestricted' => 'ARO may not use the camera. Allow it in your phone’s settings, or upload a photo.',
        'none' => 'No camera was found. Upload a photo instead.',
        _ => 'The camera could not be started. Upload a photo instead.',
      };
    } finally {
      starting = false;
      _tell();
    }
  }

  Future<void> switchSide() async {
    if (!canSwitch) return;
    _which = _all.where((d) => d.lensDirection != _which!.lensDirection).firstOrNull ?? _all[(_all.indexOf(_which!) + 1) % _all.length];
    await start();
  }

  /// Calls [onChange] when the scene has clearly changed and is still again, while [may] says so, up to the watch's limit.
  Future<void> watch(VoidCallback onChange, {bool Function()? may}) async {
    final c = _camera;
    if (c == null) return;
    try {
      _watch = newWatch();
      if (!c.value.isStreamingImages) await c.startImageStream(_frame);
      _onChange = onChange;
      _may = may;
    } catch (_) {
      _onChange = null;
      error = 'This phone can’t watch for changes. Tap Ask when you want ARO to look.';
    }
    _tell();
  }

  Future<void> unwatch() async {
    final c = _camera;
    _onChange = null;
    _may = null;
    _tell();
    try {
      if (c != null && c.value.isStreamingImages) await c.stopImageStream();
    } catch (_) {/* it was already off */}
  }

  void _frame(CameraImage image) {
    final now = _clock.elapsed;
    if (now - _lastFrame < const Duration(milliseconds: 500) || image.planes.isEmpty) return;
    _lastFrame = now;
    final p = image.planes.first;
    final scene = SceneWatch.small(p.bytes, frameWidth: image.width, frameHeight: image.height, bytesPerRow: p.bytesPerRow, bytesPerPixel: p.bytesPerPixel ?? 1);
    if (_scene == null) _watch.mark(scene, now);
    _scene = scene;
    if (_gone || taking || _onChange == null || _may?.call() == false) return;
    if (_watch.look(scene, now)) _onChange!();
    if (_watch.looks >= _watch.limit) unwatch();
  }

  /// One still picture, or null when the camera is off or the picture could not be taken ([error] says so).
  Future<Uint8List?> take() async {
    final c = _camera;
    if (c == null || taking) return null;
    taking = true;
    _tell();
    try {
      final bytes = await (await c.takePicture()).readAsBytes();
      if (_scene != null) _watch.mark(_scene!, _clock.elapsed);
      return bytes;
    } catch (_) {
      error = 'The picture could not be taken. Try again.';
      return null;
    } finally {
      taking = false;
      _tell();
    }
  }

  Future<void> toggleTorch() async {
    try {
      await _camera?.setFlashMode(torch ? FlashMode.off : FlashMode.torch);
      torch = !torch;
    } catch (_) {
      error = 'This camera has no light.';
    }
    _tell();
  }

  void setZoom(double v) {
    zoom = v;
    _camera?.setZoomLevel(v).catchError((_) {});
    _tell();
  }

  void focus(Offset at) {
    _camera?.setFocusPoint(at).catchError((_) {});
    _camera?.setExposurePoint(at).catchError((_) {});
  }

  @override
  void dispose() {
    _gone = true;
    WidgetsBinding.instance.removeObserver(this);
    _camera?.dispose();
    super.dispose();
  }
}
