import 'dart:async';
import 'dart:io';
import 'dart:math';
import 'dart:typed_data';

/// Serves the Video Studio editor (a copy of the LYRICS Studio web app in
/// assets/video_studio/) to the in-app browser from this device only
/// (127.0.0.1). A real origin is needed: the editor uses JavaScript modules,
/// a worker and WebCodecs, which don't work from file:// pages. The port is
/// fixed so the editor's saved projects (IndexedDB) stay with the same origin.
///
/// Exported videos: a small script added to the page hands every download to
/// POST /__aro/save (with a per-launch token, so other apps on the phone
/// can't send files), and [onSaved] receives the file.
class VideoStudioServer {
  static const ports = [47391, 47392, 47393, 47394];
  static const assetRoot = 'assets/video_studio';

  /// Loads a bundled file ('assets/video_studio/js/main.js'); throws when missing.
  final Future<ByteData> Function(String key) loadAsset;
  final void Function(File file, String name, String mime) onSaved;
  final Directory saveDir;
  final String token;

  HttpServer? _server;

  VideoStudioServer({required this.loadAsset, required this.onSaved, required this.saveDir, String? token})
      : token = token ?? _randomToken();

  static String _randomToken() {
    final r = Random.secure();
    return List.generate(24, (_) => r.nextInt(256).toRadixString(16).padLeft(2, '0')).join();
  }

  Uri get url => Uri.parse('http://127.0.0.1:${_server!.port}/index.html');
  bool get running => _server != null;

  Future<Uri> start({List<int> tryPorts = ports}) async {
    if (_server != null) return url;
    Object? lastError;
    for (final port in tryPorts) {
      try {
        _server = await HttpServer.bind(InternetAddress.loopbackIPv4, port);
        break;
      } on SocketException catch (e) {
        lastError = e;
      }
    }
    if (_server == null) throw StateError('Could not start the Video Studio on this device: $lastError');
    _server!.listen(_handle);
    return url;
  }

  Future<void> stop() async {
    await _server?.close(force: true);
    _server = null;
  }

  static const _types = {
    'html': 'text/html; charset=utf-8', 'css': 'text/css; charset=utf-8', 'js': 'text/javascript; charset=utf-8',
    'mjs': 'text/javascript; charset=utf-8', 'json': 'application/json', 'webmanifest': 'application/manifest+json',
    'svg': 'image/svg+xml', 'jpg': 'image/jpeg', 'jpeg': 'image/jpeg', 'png': 'image/png', 'woff2': 'font/woff2',
    'bin': 'application/octet-stream', 'txt': 'text/plain; charset=utf-8', 'md': 'text/plain; charset=utf-8',
  };

  static const noopWorker = "self.addEventListener('install', () => self.skipWaiting());\n"
      "self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((k) => Promise.all(k.map((c) => caches.delete(c))))));\n";

  /// The script added to index.html: downloads go to ARO instead of a browser download.
  String bridgeScript() => '''
<script>
(() => {
  const token = '$token';
  window.AroStudio = { version: 1 };
  async function hand(blob, name) {
    const res = await fetch('/__aro/save?name=' + encodeURIComponent(name || 'video'), {
      method: 'POST', body: blob, headers: { 'x-aro-token': token, 'content-type': blob.type || 'application/octet-stream' } });
    if (!res.ok) throw new Error('ARO AI could not receive the file (' + res.status + ')');
  }
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (this.download && this.href && this.href.startsWith('blob:')) {
      const name = this.download;
      fetch(this.href).then((r) => r.blob()).then((b) => hand(b, name)).catch((e) => alert('Saving failed: ' + e.message));
      return;
    }
    return click.call(this);
  };
})();
</script>
''';

  Future<void> _handle(HttpRequest req) async {
    final res = req.response;
    try {
      res.headers.set('cache-control', 'no-store');
      res.headers.set('x-content-type-options', 'nosniff');
      final path = req.uri.path;
      if (req.method == 'POST' && path == '/__aro/save') return await _save(req);
      if (req.method != 'GET' && req.method != 'HEAD') {
        res.statusCode = HttpStatus.methodNotAllowed;
        return await res.close();
      }
      final rel = path == '/' ? 'index.html' : path.substring(1);
      // ARO serves the files itself: the editor's offline cache is replaced by a worker that does nothing
      // (and clears what an older version cached), so updates to the app always take effect.
      if (rel == 'sw.js') {
        final worker = Uint8List.fromList(noopWorker.codeUnits);
        res.headers.set('content-type', 'text/javascript; charset=utf-8');
        res.contentLength = worker.length;
        if (req.method == 'GET') res.add(worker);
        return await res.close();
      }
      // Nothing outside the editor's folder.
      if (rel.isEmpty || rel.split('/').any((p) => p.isEmpty || p == '.' || p == '..' || p.startsWith('.'))) {
        res.statusCode = HttpStatus.notFound;
        return await res.close();
      }
      ByteData data;
      try {
        data = await loadAsset('$assetRoot/$rel');
      } catch (_) {
        res.statusCode = HttpStatus.notFound;
        return await res.close();
      }
      final ext = rel.contains('.') ? rel.split('.').last.toLowerCase() : '';
      res.headers.set('content-type', _types[ext] ?? 'application/octet-stream');
      var bytes = data.buffer.asUint8List(data.offsetInBytes, data.lengthInBytes);
      if (rel == 'index.html') {
        final html = String.fromCharCodes(bytes);
        final at = html.indexOf('<script type="module"');
        final patched = at < 0 ? '$html${bridgeScript()}' : '${html.substring(0, at)}${bridgeScript()}${html.substring(at)}';
        bytes = Uint8List.fromList(patched.codeUnits);
      }
      res.contentLength = bytes.length;
      if (req.method == 'GET') res.add(bytes);
      await res.close();
    } catch (_) {
      try {
        res.statusCode = HttpStatus.internalServerError;
        await res.close();
      } catch (_) {
        // The browser already went away.
      }
    }
  }

  Future<void> _save(HttpRequest req) async {
    final res = req.response;
    if (req.headers.value('x-aro-token') != token) {
      res.statusCode = HttpStatus.forbidden;
      return res.close();
    }
    final raw = req.uri.queryParameters['name'] ?? 'video';
    final name = raw.split(RegExp(r'[\\/]')).last.replaceAll(RegExp(r'[^\w .()\-]+'), '_').trim();
    final safe = name.isEmpty || name.startsWith('.') ? 'video' : (name.length > 100 ? name.substring(name.length - 100) : name);
    await saveDir.create(recursive: true);
    final file = File('${saveDir.path}/${DateTime.now().millisecondsSinceEpoch}-$safe');
    final sink = file.openWrite();
    await req.cast<List<int>>().pipe(sink);
    final mime = req.headers.contentType?.mimeType ?? 'application/octet-stream';
    res.statusCode = HttpStatus.noContent;
    await res.close();
    onSaved(file, safe, mime);
  }
}
