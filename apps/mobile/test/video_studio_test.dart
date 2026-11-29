import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:corebridge_mobile/core/video_studio/video_studio_server.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  late Directory tmp;
  late VideoStudioServer server;
  final saved = <(File, String, String)>[];
  final files = {
    'assets/video_studio/index.html': '<html><head></head><body><script type="module" src="js/main.js"></script></body></html>',
    'assets/video_studio/js/main.js': 'console.log("hi")',
    'assets/video_studio/sw.js': 'self.addEventListener("fetch", () => {})',
  };

  setUp(() async {
    tmp = await Directory.systemTemp.createTemp('vs_test');
    saved.clear();
    server = VideoStudioServer(
      token: 'secret-token',
      saveDir: Directory('${tmp.path}/out'),
      onSaved: (f, n, m) => saved.add((f, n, m)),
      loadAsset: (key) async {
        final text = files[key];
        if (text == null) throw StateError('missing $key');
        return ByteData.sublistView(Uint8List.fromList(utf8.encode(text)));
      },
    );
    await server.start(tryPorts: [0]);
  });

  tearDown(() async {
    await server.stop();
    await tmp.delete(recursive: true);
  });

  Future<(int, String, String?)> get(String path) async {
    final client = HttpClient();
    try {
      final res = await (await client.getUrl(server.url.resolve(path))).close();
      return (res.statusCode, await res.transform(utf8.decoder).join(), res.headers.contentType?.mimeType);
    } finally {
      client.close(force: true);
    }
  }

  test('serves the editor from this device only, with the export bridge before the app script', () async {
    expect(server.url.host, '127.0.0.1');
    final (status, html, type) = await get('/index.html');
    expect(status, 200);
    expect(type, 'text/html');
    expect(html.indexOf("const token = 'secret-token'"), lessThan(html.indexOf('<script type="module"')));
    final (jsStatus, js, jsType) = await get('/js/main.js');
    expect((jsStatus, js, jsType), (200, 'console.log("hi")', 'text/javascript'));
  });

  test('a do-nothing service worker, nothing outside the editor folder, missing files are 404', () async {
    final (swStatus, sw, _) = await get('/sw.js');
    expect(swStatus, 200);
    expect(sw, isNot(contains('fetch')));
    expect((await get('/js/../../secrets')).$1, 404);
    expect((await get('/.env')).$1, 404);
    expect((await get('/nope.js')).$1, 404);
  });

  Future<int> post(String name, List<int> body, {String? token}) async {
    final client = HttpClient();
    try {
      final req = await client.postUrl(server.url.resolve('/__aro/save?name=${Uri.encodeQueryComponent(name)}'));
      if (token != null) req.headers.set('x-aro-token', token);
      req.headers.contentType = ContentType('video', 'mp4');
      req.add(body);
      return (await req.close()).statusCode;
    } finally {
      client.close(force: true);
    }
  }

  test('an exported video reaches the app; without the token it is refused', () async {
    expect(await post('Sunrise.mp4', [1, 2, 3]), 403);
    expect(saved, isEmpty);
    expect(await post('../../My Video.mp4', [1, 2, 3, 4], token: 'secret-token'), 204);
    await Future<void>.delayed(const Duration(milliseconds: 50));
    expect(saved, hasLength(1));
    final (file, name, mime) = saved.single;
    expect(name, 'My Video.mp4');
    expect(mime, 'video/mp4');
    expect(await file.readAsBytes(), [1, 2, 3, 4]);
    expect(file.parent.path, '${tmp.path}/out');
  });
}
