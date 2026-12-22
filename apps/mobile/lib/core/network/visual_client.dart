import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:firebase_auth/firebase_auth.dart';

import '../../domain/entities/visual_project.dart';
import '../utils/cancel_token.dart';
import '../utils/photo_privacy.dart';
import 'jobs_client.dart';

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

  Future<HttpClientResponse> _post(HttpClient client, Map<String, dynamic> body) async {
    if (supabaseFunctionsBaseUrl.trim().isEmpty) {
      throw StateError('App was built without SUPABASE_FUNCTIONS_URL. Rebuild with the correct --dart-define.');
    }
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) throw StateError('Sign in first.');
    final request = await client.postUrl(Uri.parse('$supabaseFunctionsBaseUrl/aro-visual'));
    request.headers.contentType = ContentType('application', 'json', charset: 'utf-8');
    request.headers.set('Authorization', 'Bearer ${await user.getIdToken()}');
    request.add(utf8.encode(jsonEncode(body)));
    final response = await request.close();
    if (response.statusCode == 200) return response;
    Map<String, dynamic> error;
    try {
      error = jsonDecode(await response.transform(utf8.decoder).join()) as Map<String, dynamic>;
    } catch (_) {
      error = {};
    }
    if (error['code'] == 'terms_required') throw TermsRequiredException.fromMap(error);
    if (response.statusCode == 404 && error['error'] == null) throw const HttpException('ARO Vision is not switched on yet. Try again later.');
    throw HttpException(error['error'] as String? ?? 'ARO could not answer (${response.statusCode}).');
  }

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
  Stream<VisualEvent> ask(VisualAsk ask, {String? id, CancelToken? cancel}) => _events({'action': 'turn', ...ask.toMap(id)}, cancel);

  /// ARO Live: just talk, or a turn in a project when there is real work to do. [watching]: nobody asked, the picture changed.
  Stream<VisualEvent> live(VisualAsk ask, {String? id, List<({bool user, String text})> said = const [], bool watching = false, CancelToken? cancel}) => _events({
        'action': 'live',
        ...ask.toMap(id),
        if (watching) 'watching': true,
        if (id == null && said.isNotEmpty) 'said': [for (final s in said) {'role': s.user ? 'user' : 'aro', 'text': s.text}],
      }, cancel);

  Stream<VisualEvent> _events(Map<String, dynamic> body, CancelToken? cancel) async* {
    final client = HttpClient();
    cancel?.onCancel(() => client.close(force: true));
    try {
      final response = await _post(client, body);
      await for (final line in response.transform(utf8.decoder).transform(const LineSplitter())) {
        if (!line.startsWith('data: {')) continue;
        final m = jsonDecode(line.substring(6)) as Map<String, dynamic>;
        if (m['type'] == 'error') throw HttpException(m['message'] as String? ?? 'ARO could not answer.');
        final event = VisualEvent.fromMap(m);
        if (event != null) yield event;
      }
    } catch (_) {
      if (cancel?.isCancelled == true) return;
      rethrow;
    } finally {
      client.close(force: true);
    }
  }
}
