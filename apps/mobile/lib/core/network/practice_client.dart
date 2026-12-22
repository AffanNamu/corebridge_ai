import 'dart:convert';
import 'dart:io';

import '../../domain/entities/practice.dart';
import '../utils/cancel_token.dart';
import 'aro_post.dart';

/// One thing the user said. The same [turnId] sent again brings the same answer.
class PracticeAsk {
  final String id, turnId, kind, text, cut;
  final int seconds, speechMs, heardMs;
  const PracticeAsk({required this.id, required this.turnId, required this.kind, required this.seconds, this.text = '', this.cut = '', this.speechMs = 0, this.heardMs = 0});

  Map<String, dynamic> toMap() => {
        'action': 'turn', 'id': id, 'turn_id': turnId, 'kind': kind, 'text': text, 'seconds': seconds,
        if (cut.isNotEmpty) 'cut': cut,
        if (speechMs > 0) 'speech_ms': speechMs,
        if (heardMs > 0) 'heard_ms': heardMs,
      };
}

/// Calls aro-practice: preparing, holding and looking back on a practice conversation.
class PracticeClient {
  final String supabaseFunctionsBaseUrl;
  PracticeClient(this.supabaseFunctionsBaseUrl);

  Future<HttpClientResponse> _post(HttpClient client, Map<String, dynamic> body) =>
      postToAro(client, supabaseFunctionsBaseUrl, 'aro-practice', body, notThere: 'Live Practice is not switched on yet. Try again later.');

  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic> payload = const {}]) async {
    final client = HttpClient();
    try {
      final response = await _post(client, {'action': action, ...payload});
      return jsonDecode(await response.transform(utf8.decoder).join()) as Map<String, dynamic>;
    } finally {
      client.close(force: true);
    }
  }

  Future<PracticeSession> session(String action, Map<String, dynamic> payload) async =>
      PracticeSession.fromMap(Map<String, dynamic>.from((await call(action, payload))['session'] as Map));
  Future<PracticeOptions> options() async => PracticeOptions.fromMap(await call('options'));
  Future<List<PracticeCard>> list() async => [for (final s in ((await call('list'))['sessions'] as List? ?? const [])) PracticeCard.fromMap(Map<String, dynamic>.from(s as Map))];

  /// What the partner says, in pieces; the last event has [ended].
  Stream<({String say, bool? ended})> ask(PracticeAsk ask, {CancelToken? cancel}) async* {
    final client = HttpClient();
    cancel?.onCancel(() => client.close(force: true));
    var done = false;
    try {
      final response = await _post(client, ask.toMap());
      await for (final line in response.transform(utf8.decoder).transform(const LineSplitter())) {
        if (!line.startsWith('data: {')) continue;
        final m = jsonDecode(line.substring(6)) as Map<String, dynamic>;
        if (m['type'] == 'error') throw HttpException(m['message'] as String? ?? 'The conversation could not go on.');
        if (m['type'] == 'say') yield (say: m['text'] as String? ?? '', ended: null);
        if (m['type'] == 'done') {
          done = true;
          yield (say: '', ended: m['ended'] == true);
        }
      }
    } catch (_) {
      if (cancel?.isCancelled == true) return;
      rethrow;
    } finally {
      client.close(force: true);
    }
    if (!done) throw const HttpException('The connection broke.');
  }
}
