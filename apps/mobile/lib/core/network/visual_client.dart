import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import '../../domain/entities/circuit_reading.dart';
import '../../domain/entities/visual_project.dart';
import '../utils/cancel_token.dart';
import '../utils/photo_privacy.dart';
import 'aro_post.dart';
import '../l10n/speech_choice.dart';

/// A photo on its way to ARO Vision.
class VisualPicture {
  final Uint8List bytes;
  final String mimeType;
  const VisualPicture(this.bytes, this.mimeType);
}

/// One message to ARO Vision. The same [turnId] sent again changes the memory only once.
class VisualAsk {
  final String turnId, message;
  final List<VisualPicture> pictures;

  /// camera, live or upload.
  final String taken;

  /// A part of a photo to look at closely: left, top, right, bottom in thousandths.
  final (String photo, List<int> box)? focus;
  final List<String> compareWith;
  const VisualAsk({required this.turnId, required this.message, this.pictures = const [], this.taken = 'upload', this.focus, this.compareWith = const []});

  Map<String, dynamic> toMap(String? id) => {
        'turn_id': turnId,
        'message': message,
        if (id != null) 'id': id,
        if (pictures.isNotEmpty) ...{
          'taken': taken,
          // Without the place and camera data photos carry.
          'images': [for (final p in pictures) {'mimeType': p.mimeType, 'data': base64Encode(withoutCameraData(p.bytes))}],
        },
        if (focus != null) 'focus': {'image_id': focus!.$1, 'box': focus!.$2},
        if (compareWith.isNotEmpty) 'compare_with': compareWith,
      };
}

/// Calls aro-visual: visual projects, their photos, marks, readings and steps.
class VisualClient {
  final String supabaseFunctionsBaseUrl;
  VisualClient(this.supabaseFunctionsBaseUrl);

  Future<HttpClientResponse> _post(HttpClient client, Map<String, dynamic> body) =>
      postToAro(client, supabaseFunctionsBaseUrl, 'aro-visual', body, notThere: 'ARO Vision is not switched on yet. Try again later.');

  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic> payload = const {}]) async {
    final client = HttpClient();
    try {
      final response = await _post(client, {'action': action, ...payload});
      return jsonDecode(await response.transform(utf8.decoder).join()) as Map<String, dynamic>;
    } finally {
      client.close(force: true);
    }
  }

  Future<List<VisualCard>> list({bool archived = false}) async =>
      [for (final p in ((await call('list', {'archived': archived}))['projects'] as List? ?? const [])) VisualCard.fromMap(Map<String, dynamic>.from(p as Map))];

  Future<VisualProject> get(String id) async => VisualProject.fromMap(Map<String, dynamic>.from((await call('get', {'id': id}))['visual'] as Map));

  /// ARO's answer in pieces; the last one is the whole project as it is now.
  Stream<VisualEvent> ask(VisualAsk ask, {String? id, CancelToken? cancel}) => _events({'action': 'turn', ...SpeechChoice.current.forServer, ...ask.toMap(id)}, cancel);

  /// ARO Live keeps its connection open: making a new one for every sentence costs time.
  HttpClient? _live;
  HttpClient _open() => _live ??= HttpClient()..idleTimeout = const Duration(seconds: 55);
  void _drop(HttpClient client) {
    if (_live == client) _live = null;
    client.close(force: true);
  }

  /// Somebody is about to talk: the connection is made, and the server reads what the first answer needs.
  Future<void> ready() async {
    try {
      await (await _post(_open(), {'action': 'ready'})).drain<void>();
    } catch (_) {/* only a head start */}
  }

  /// ARO Live: just talk, or a turn in a project when there is real work to do. [watching]: nobody asked, the picture changed.
  ///
  /// [watching]: nobody asked, so [id] only says what the work is about and nothing is stored. [first]: the camera has just
  /// gone on and ARO speaks first, in the phone's language [lang] when nothing was said yet.
  Stream<VisualEvent> live(VisualAsk ask, {String? id, List<({bool user, String text})> said = const [], bool watching = false, bool first = false, String lang = '', String? studio, CancelToken? cancel}) => _events({
        'action': 'live',
        if (studio != null) 'studio': studio,
        ...SpeechChoice.current.forServer,
        ...ask.toMap(watching ? null : id),
        if (watching) ...{'watching': true, if (first) 'first': true, if (lang.isNotEmpty) 'lang': lang, if (id != null) 'about': id},
        if ((id == null || watching) && said.isNotEmpty) 'said': [for (final s in said) {'role': s.user ? 'user' : 'aro', 'text': s.text}],
      }, cancel, _open());

  /// Electronics Studio: the parts, connections and figures in up to four pictures. Nothing is saved but ARO's notes on them.
  Future<PictureReading> readCircuit(List<VisualPicture> pictures, {String message = '', void Function(String text)? onStatus, CancelToken? cancel}) async {
    await for (final m in _frames({'action': 'circuit_read', ...SpeechChoice.current.forServer, ...VisualAsk(turnId: '', message: message, pictures: pictures).toMap(null)}, cancel)) {
      if (m['type'] == 'status') onStatus?.call(m['text'] as String? ?? '');
      if (m['type'] == 'reading') return PictureReading.fromMap(m);
    }
    throw const HttpException('The picture could not be read just now. Try again in a moment.');
  }

  Stream<VisualEvent> _events(Map<String, dynamic> body, CancelToken? cancel, [HttpClient? kept]) async* {
    await for (final m in _frames(body, cancel, kept)) {
      final event = VisualEvent.fromMap(m);
      if (event != null) yield event;
    }
  }

  /// [kept]: a connection that stays open for the next request.
  Stream<Map<String, dynamic>> _frames(Map<String, dynamic> body, CancelToken? cancel, [HttpClient? kept]) async* {
    final client = kept ?? HttpClient();
    var whole = false;
    cancel?.onCancel(() { if (!whole) _drop(client); });
    try {
      final response = await _post(client, body);
      await for (final line in response.transform(utf8.decoder).transform(const LineSplitter())) {
        if (!line.startsWith('data: {')) continue;
        final m = jsonDecode(line.substring(6)) as Map<String, dynamic>;
        if (m['type'] == 'error') throw HttpException(m['message'] as String? ?? 'ARO could not answer.');
        yield m;
      }
      whole = true;
    } catch (_) {
      if (cancel?.isCancelled == true) return;
      rethrow;
    } finally {
      if (kept == null || !whole) _drop(client);
    }
  }
}
