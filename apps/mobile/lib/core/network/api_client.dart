import 'dart:convert';
import 'dart:io';
import 'package:firebase_auth/firebase_auth.dart';
import '../../domain/entities/ai_stream_event.dart';
import '../../domain/entities/work_step.dart';
import '../constants/free_models.dart';
import '../utils/cancel_token.dart';
import '../l10n/speech_choice.dart';
import 'ask_again.dart';

class AiRouterClient {
  final String supabaseFunctionsBaseUrl;

  AiRouterClient(this.supabaseFunctionsBaseUrl);

  Stream<AiStreamEvent> streamCompletion({
    required String provider,
    required String model,
    required List<Map<String, dynamic>> messages,
    required String apiKey,
    bool thinkingEnabled = false,
    bool webSearch = false,
    String? mode,
    bool knowledgeOnly = false,
    bool verify = false,
    String? conversationId,
    bool orchestrate = true,
    Map<String, dynamic>? discussion,
    String? place,
    CancelToken? cancelToken,
  }) =>
      // ARO's model may be waking up, and phone networks drop connections: the message is asked again by itself.
      askAgain(
        (attempt) => _ask(
          attempt: attempt,
          provider: provider,
          model: model,
          messages: messages,
          apiKey: apiKey,
          thinkingEnabled: thinkingEnabled,
          webSearch: webSearch,
          mode: mode,
          knowledgeOnly: knowledgeOnly,
          verify: verify,
          conversationId: conversationId,
          orchestrate: orchestrate,
          discussion: discussion,
          place: place,
          cancelToken: cancelToken,
        ),
        cancelToken: cancelToken,
      );

  Stream<AiStreamEvent> _ask({
    required int attempt,
    required String provider,
    required String model,
    required List<Map<String, dynamic>> messages,
    required String apiKey,
    required bool thinkingEnabled,
    required bool webSearch,
    String? mode,
    required bool knowledgeOnly,
    required bool verify,
    String? conversationId,
    required bool orchestrate,
    Map<String, dynamic>? discussion,
    String? place,
    CancelToken? cancelToken,
  }) async* {
    if (supabaseFunctionsBaseUrl.trim().isEmpty) {
      throw StateError('App was built without SUPABASE_FUNCTIONS_URL. Rebuild with the correct --dart-define.');
    }

    final firebaseUser = FirebaseAuth.instance.currentUser;
    if (firebaseUser == null) {
      throw StateError('No authenticated Firebase user — cannot call ai-router.');
    }

    final localClient = HttpClient();
    var cancelledLocally = false;
    cancelToken?.onCancel(() {
      cancelledLocally = true;
      localClient.close(force: true);
    });

    try {
      final idToken = await firebaseUser.getIdToken();
      final uri = Uri.parse('$supabaseFunctionsBaseUrl/ai-router');

      final request = await localClient.postUrl(uri);
      request.headers.contentType = ContentType('application', 'json', charset: 'utf-8');
      request.headers.set('Authorization', 'Bearer $idToken');

      final bodyBytes = utf8.encode(jsonEncode({
        'action': 'complete',
        ...SpeechChoice.current.forServer,
        'provider': provider,
        'model': model,
        'messages': messages,
        'apiKey': apiKey,
        'thinkingEnabled': thinkingEnabled,
        if (webSearch) 'webSearch': true,
        if (mode != null) 'mode': mode,
        if (knowledgeOnly) 'knowledge': 'strict',
        if (verify) 'verify': true,
        if (conversationId != null) 'conversationId': conversationId,
        if (!orchestrate) 'orchestrate': false,
        if (discussion != null) 'discussion': discussion,
        if (place != null) 'place': place,
        // This app shows the button to the right Studio (older ones don't, so ARO doesn't mention one there).
        'studioHints': true,
        // And the one that continues a visual project (docs/VISUAL_INTELLIGENCE.md).
        'visualProjects': true,
        // And the one that rehearses a conversation (docs/LIVE_CONVERSATIONS.md).
        'practice': true,
        // And the one that opens an earlier practice again.
        'practiceSessions': true,
        // It asks again by itself when the server says so, and says which try this is (nothing is started twice).
        'comesBack': true,
        if (attempt > 1) 'attempt': attempt,
      }));
      request.add(bodyBytes);

      final response = await request.close();

      if (response.statusCode != 200) {
        final errorBody = await response.transform(utf8.decoder).join();
        // The platform's own answer (the function was stopped or didn't start in time), not one of ARO's.
        if (platformFailed(response.statusCode, errorBody)) throw const AnswerCutOff();
        throw HttpException(_errorMessage(response.statusCode, errorBody));
      }

      var buffer = '';
      // The server writes at least every five seconds, so a long silence is a dead connection.
      await for (final chunk in response.transform(utf8.decoder).timeout(streamSilence)) {
        if (cancelToken?.isCancelled == true) return;

        buffer += chunk;
        final lines = buffer.split('\n');
        buffer = lines.removeLast();

        for (final line in lines) {
          if (cancelToken?.isCancelled == true) return;

          final trimmed = line.trim();
          if (trimmed.isEmpty || !trimmed.startsWith('data: ')) continue;
          final payload = trimmed.substring(6).trim();
          if (payload == '[DONE]') return;

          try {
            final decoded = jsonDecode(payload) as Map<String, dynamic>;
            if (decoded['again'] == true) throw const AnswerCutOff();
            if (decoded['error'] != null) {
              throw HttpException(decoded['error'] as String);
            }
            final meta = decoded['meta'];
            if (meta is Map) {
              final usage = meta['usage'];
              yield AiStreamEvent(
                type: AiStreamEventType.meta,
                servedBy: meta['servedBy'] as String?,
                model: meta['model'] as String?,
                aroModel: meta['aroModel'] as String?,
                notice: meta['notice'] as String?,
                remaining: usage is Map ? (usage['remaining'] as num?)?.toInt() : null,
                connect: [for (final c in (meta['connect'] as List? ?? const [])) if (c is Map) Map<String, dynamic>.from(c)],
                openRepo: meta['openRepo'] is Map ? Map<String, dynamic>.from(meta['openRepo'] as Map) : null,
                studio: meta['studio'] is Map ? Map<String, dynamic>.from(meta['studio'] as Map) : null,
              );
              continue;
            }
            final memory = decoded['memory'];
            if (memory is Map) {
              final saved = ((memory['saved'] as List?) ?? const []).map((e) => '$e').toList();
              final forgotten = ((memory['forgotten'] as List?) ?? const []).map((e) => '$e').toList();
              final parts = [
                if (saved.isNotEmpty) 'Saved to memory: ${saved.join('; ')}',
                if (forgotten.isNotEmpty) 'Removed from memory: ${forgotten.join('; ')}',
              ];
              if (parts.isNotEmpty) yield AiStreamEvent(type: AiStreamEventType.memory, text: parts.join('\n'));
              continue;
            }
            final step = WorkStep.fromMap(decoded['step']);
            if (step != null) {
              yield AiStreamEvent(type: AiStreamEventType.step, step: step);
              continue;
            }
            final thinkingDelta = decoded['thinking'] as String?;
            if (thinkingDelta != null && thinkingDelta.isNotEmpty) {
              yield AiStreamEvent(type: AiStreamEventType.thinking, text: thinkingDelta);
              continue;
            }
            final delta = decoded['delta'] as String?;
            if (delta != null && delta.isNotEmpty) {
              yield AiStreamEvent(type: AiStreamEventType.content, text: delta);
            }
          } catch (e) {
            if (e is HttpException || e is AnswerCutOff) rethrow;
            continue;
          }
        }
      }
      // Every answer ends with [DONE]: without it the server was cut off.
      if (cancelToken?.isCancelled != true) throw const AnswerCutOff();
    } catch (e) {
      if (cancelledLocally || cancelToken?.isCancelled == true) return;
      rethrow;
    } finally {
      localClient.close(force: true);
    }
  }

  /// Asks ai-router which models THIS key can actually use, ranked
  /// best-first. `capability` selects 'chat' (default) or 'vision' —
  /// only Qwen currently returns a different list for 'vision', since
  /// its vision-capable models are separate ids from its regular chat
  /// models (unlike Claude/OpenAI/Gemini, where the default already
  /// handles images).
  Future<List<String>> listModels({
    required String provider,
    required String apiKey,
    String capability = 'chat',
  }) async {
    if (supabaseFunctionsBaseUrl.trim().isEmpty) {
      throw StateError('App was built without SUPABASE_FUNCTIONS_URL. Rebuild with the correct --dart-define.');
    }

    final firebaseUser = FirebaseAuth.instance.currentUser;
    if (firebaseUser == null) {
      throw StateError('No authenticated Firebase user — cannot call ai-router.');
    }

    final idToken = await firebaseUser.getIdToken();
    final uri = Uri.parse('$supabaseFunctionsBaseUrl/ai-router');

    final client = HttpClient();
    try {
      final request = await client.postUrl(uri);
      request.headers.contentType = ContentType('application', 'json', charset: 'utf-8');
      request.headers.set('Authorization', 'Bearer $idToken');
      request.add(utf8.encode(jsonEncode({
        'action': 'listModels',
        'provider': provider,
        'apiKey': apiKey,
        'capability': capability,
      })));

      final response = await request.close();
      final body = await response.transform(utf8.decoder).join();

      if (response.statusCode != 200) {
        final decoded = jsonDecode(body) as Map<String, dynamic>;
        throw HttpException(decoded['error'] as String? ?? 'listModels failed (${response.statusCode})');
      }

      final decoded = jsonDecode(body) as Map<String, dynamic>;
      final models = (decoded['models'] as List?)?.cast<String>() ?? const <String>[];
      // The ones the provider lists at no cost (its "Free" badge), when it marks them only by price.
      freeModelIds.addAll((decoded['free'] as List?)?.whereType<String>() ?? const <String>[]);
      return models;
    } finally {
      client.close(force: true);
    }
  }

  /// The user's plan, credits and per-model access (ai-router 'overview').
  Future<Map<String, dynamic>> overview() => _action({'action': 'overview'});

  /// What the user has used: today, this month and day by day (ai-router action "usage").
  /// Also carries `allowance` (the plan's token allowance now), `is_admin` (no limits) and `resources` (tool use).
  Future<Map<String, dynamic>> usage({int days = 30}) async {
    final out = await _action({'action': 'usage', 'days': days});
    return {
      ...Map<String, dynamic>.from(out['usage'] as Map? ?? const {}),
      'allowance': out['allowance'],
      'is_admin': out['is_admin'] == true,
      'resources': out['resources'],
    };
  }

  static DateTime? _lastWarm;

  /// Wakes ARO's model while the user is still typing (ai-router action "warm"), so the message that follows
  /// does not wait for the model server to start. At most once every 25 seconds; never throws.
  void warm() {
    final now = DateTime.now();
    if (_lastWarm != null && now.difference(_lastWarm!) < const Duration(seconds: 25)) return;
    _lastWarm = now;
    _action({'action': 'warm'}).catchError((_) => <String, dynamic>{});
  }

  Future<Map<String, dynamic>> _action(Map<String, dynamic> payload) async {
    if (supabaseFunctionsBaseUrl.trim().isEmpty) {
      throw StateError('App was built without SUPABASE_FUNCTIONS_URL. Rebuild with the correct --dart-define.');
    }
    final firebaseUser = FirebaseAuth.instance.currentUser;
    if (firebaseUser == null) throw StateError('Sign in first.');
    final idToken = await firebaseUser.getIdToken();
    final client = HttpClient();
    try {
      final request = await client.postUrl(Uri.parse('$supabaseFunctionsBaseUrl/ai-router'));
      request.headers.contentType = ContentType('application', 'json', charset: 'utf-8');
      request.headers.set('Authorization', 'Bearer $idToken');
      request.add(utf8.encode(jsonEncode(payload)));
      final response = await request.close();
      final body = await response.transform(utf8.decoder).join();
      if (response.statusCode != 200) throw HttpException(_errorMessage(response.statusCode, body));
      return jsonDecode(body) as Map<String, dynamic>;
    } finally {
      client.close(force: true);
    }
  }

  /// The server's own message (e.g. "ARO 1.5 · Code isn't included in Free…").
  static String _errorMessage(int status, String body) {
    try {
      final message = (jsonDecode(body) as Map<String, dynamic>)['error'];
      if (message is String && message.isNotEmpty) return message;
    } catch (_) {}
    return 'ai-router error ($status)';
  }

  void dispose() {}
}
