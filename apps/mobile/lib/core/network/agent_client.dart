import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

import '../../domain/entities/agent_session.dart';
import '../utils/cancel_token.dart';
import '../l10n/speech_choice.dart';

/// Streams a run of the aro-agent Edge Function (the GitHub coding agent).
class AgentClient {
  final String supabaseFunctionsBaseUrl;

  AgentClient(this.supabaseFunctionsBaseUrl);

  Stream<AgentEvent> run({
    required String provider,
    required String model,
    required String apiKey,

    /// The user's GitHub connection (aro-connect); the key stays on ARO's server.
    required String connectionId,
    required String repoOwner,
    required String repoName,
    String? baseBranch,
    String pushMode = 'branch',
    String? message,
    bool continueRun = false,
    Map<String, dynamic>? state,

    /// The run's id before the server has sent a state: a run cut off before its first state can be picked up
    /// again from the server's saved checkpoint with the same id.
    String? sessionId,
    /// The message is the one a dropped run was cut off on, sent again by Continue: the server ignores it when it
    /// recovers a newer checkpoint (which already has it).
    bool resend = false,

    /// Opened from another chat ("open bakery-site and …"): what was said there, sent with the first message.
    String? carried,
    String? carriedFrom,

    /// Answer to a `confirm` event: {'id': callId, 'approve': bool}.
    Map<String, dynamic>? confirm,

    /// Answer to a `question` event: {'id': callId, 'choice': text}.
    Map<String, dynamic>? answer,

    /// Spec mode (sent with a new message): agree a written spec before building.
    bool? spec,

    /// The first message in a repository ARO just created: plan in README.md and PLAN.md, then build.
    bool newProject = false,

    /// The user's setting: new packages with no warning signs install without asking.
    bool autoPackages = false,

    /// The user's connected tool servers (MCP), sent with every request.

    /// Pictures sent with a new message: [{'mimeType': 'image/png', 'data': base64}].
    List<Map<String, String>> images = const [],
    CancelToken? cancelToken,
  }) async* {
    if (supabaseFunctionsBaseUrl.trim().isEmpty) {
      throw StateError('App was built without SUPABASE_FUNCTIONS_URL. Rebuild with the correct --dart-define.');
    }
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) throw StateError('Sign in first.');

    final client = HttpClient();
    var cancelled = false;
    cancelToken?.onCancel(() {
      cancelled = true;
      client.close(force: true);
    });

    try {
      final idToken = await user.getIdToken();
      final request = await client.postUrl(Uri.parse('$supabaseFunctionsBaseUrl/aro-agent'));
      request.headers.contentType = ContentType('application', 'json', charset: 'utf-8');
      request.headers.set('Authorization', 'Bearer $idToken');
      request.add(utf8.encode(jsonEncode({
        'provider': provider,
        'model': model,
        'apiKey': apiKey,
        'connectionId': connectionId,
        'repo': {'owner': repoOwner, 'name': repoName},
        if (baseBranch != null) 'baseBranch': baseBranch,
        'pushMode': pushMode,
        if (message != null && message.trim().isNotEmpty) 'message': message.trim(),
        if (continueRun) 'continue': true,
        // This app starts the next round by itself when `done` says auto (docs/BIG_JOBS.md).
        'autoContinue': true,
        // It shows the card that takes work to another Studio (docs/SHARED_INTELLIGENCE.md).
        'studioHints': true,
        ...SpeechChoice.current.forServer,
        if (state != null) 'state': state,
        if (state == null && sessionId != null) 'sessionId': sessionId,
        if (resend) 'resend': true,
        if (state == null && carried != null && carried.trim().isNotEmpty) 'carried': carried,
        if (state == null && carriedFrom != null && carried != null && carried.trim().isNotEmpty) 'carriedFrom': carriedFrom,
        if (confirm != null) 'confirm': confirm,
        if (answer != null) 'answer': answer,
        if (spec != null && message != null && message.trim().isNotEmpty) 'spec': spec,
        if (newProject && message != null && message.trim().isNotEmpty) 'newProject': true,
        if (autoPackages) 'autoPackages': true,
        if (images.isNotEmpty) 'images': images,
      })));

      final response = await request.close();
      if (response.statusCode != 200) {
        final body = await response.transform(utf8.decoder).join();
        String error = 'Agent error (${response.statusCode})';
        try {
          error = (jsonDecode(body) as Map<String, dynamic>)['error'] as String? ?? error;
        } catch (_) {}
        throw HttpException(error);
      }

      var buffer = '';
      await for (final chunk in response.transform(utf8.decoder)) {
        if (cancelled) return;
        buffer += chunk;
        final lines = buffer.split('\n');
        buffer = lines.removeLast();
        for (final line in lines) {
          final trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          final payload = trimmed.substring(5).trim();
          if (payload.isEmpty || payload == '[DONE]') continue;
          try {
            final decoded = jsonDecode(payload) as Map<String, dynamic>;
            yield AgentEvent(decoded['type'] as String? ?? 'status', decoded);
          } on FormatException {
            continue;
          }
        }
      }
    } catch (e) {
      if (cancelled || cancelToken?.isCancelled == true) return;
      rethrow;
    } finally {
      client.close(force: true);
    }
  }
}

/// True when the stream to ARO's server was cut off part-way (the phone locked or slept, the network changed, or an
/// idle connection was closed), as opposed to an error ARO reported.
bool isDroppedConnection(Object error) {
  if (error is SocketException) return true;
  final text = error.toString();
  return text.contains('Connection closed') || text.contains('Connection reset') || text.contains('Connection terminated') ||
      text.contains('Broken pipe') || text.contains('Software caused connection abort');
}

/// What a dropped stream means for an ARO Code task, in plain words.
const droppedConnectionMessage = 'The connection to ARO dropped while it was working (the phone may have locked, or the '
    'network changed). What ARO did up to its last saved step is kept. Tap Continue to pick up from there.';
