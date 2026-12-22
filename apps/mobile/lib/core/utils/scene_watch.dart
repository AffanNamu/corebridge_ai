import 'dart:typed_data';

/// Decides on the phone when the live picture has really changed and is still again, so ARO looks once at the new
/// picture instead of at every frame. Nothing leaves the phone until this says so. Same rules as the website
/// (apps/web/src/lib/visual.ts).
class SceneWatch {
  static const width = 32, height = 24;

  final int limit;
  final Duration gap, still;
  int looks = 0;
  Uint8List? _sent, _last;
  Duration _stillSince = Duration.zero;
  Duration? _lastSentAt;

  SceneWatch({this.limit = 10, this.gap = const Duration(seconds: 12), this.still = const Duration(milliseconds: 1200)});

  /// The picture that was just sent, by whatever way.
  void mark(Uint8List frame, Duration now) {
    _sent = frame;
    _lastSentAt = now;
  }

  /// True when ARO should look at this frame.
  bool look(Uint8List frame, Duration now) {
    final last = _last;
    _last = frame;
    if (last == null || difference(last, frame) > 6) {
      _stillSince = now;
      return false;
    }
    final sentAt = _lastSentAt;
    if (looks >= limit || now - _stillSince < still || (sentAt != null && now - sentAt < gap)) return false;
    if (_sent != null && difference(_sent!, frame) < 18) return false;
    looks++;
    mark(frame, now);
    return true;
  }

  /// Mean difference in brightness, 0 to 255, with the general brightness taken out so a cloud or the light isn't a change.
  static double difference(Uint8List a, Uint8List b) {
    if (a.length != b.length || a.isEmpty) return 255;
    var ma = 0.0, mb = 0.0;
    for (var i = 0; i < a.length; i++) {
      ma += a[i];
      mb += b[i];
    }
    ma /= a.length;
    mb /= b.length;
    var d = 0.0;
    for (var i = 0; i < a.length; i++) {
      d += ((a[i] - ma) - (b[i] - mb)).abs();
    }
    return d / a.length;
  }

  /// A small brightness copy of a camera frame: the first plane is brightness on Android, and blue, green, red on iPhones.
  static Uint8List small(Uint8List plane, {required int frameWidth, required int frameHeight, required int bytesPerRow, required int bytesPerPixel}) {
    final out = Uint8List(width * height);
    final green = bytesPerPixel >= 4 ? 1 : 0;
    for (var y = 0; y < height; y++) {
      for (var x = 0; x < width; x++) {
        final at = (y * frameHeight ~/ height) * bytesPerRow + (x * frameWidth ~/ width) * bytesPerPixel + green;
        out[y * width + x] = at < plane.length ? plane[at] : 0;
      }
    }
    return out;
  }
}
