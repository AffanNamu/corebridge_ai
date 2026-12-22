import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';
import '../l10n/speech_choice.dart';

/// A clip ARO Voice made (or is still making). Every clip carries ARO's AudioSeal watermark.
class VoiceClip {
  final String state; // 'ready' | 'running'
  final String? url;
  final String? voice;
  final String? language;
  final String? job;
  final String? key;
  final bool truncated;

  const VoiceClip({required this.state, this.url, this.voice, this.language, this.job, this.key, this.truncated = false});

  bool get ready => state == 'ready' && url != null;

  factory VoiceClip.fromMap(Map<String, dynamic> m) => VoiceClip(
        state: m['state'] as String? ?? 'running',
        url: m['url'] as String?,
        voice: m['voice'] as String?,
        language: m['language'] as String?,
        job: m['job'] as String?,
        key: m['key'] as String?,
        truncated: m['truncated'] == true,
      );
}

/// Calls the aro-voice Edge Function: ARO Voice reads chat answers and documents aloud (docs/ARO_VOICE.md).
class VoiceClient {
  final String supabaseFunctionsBaseUrl;

  VoiceClient(this.supabaseFunctionsBaseUrl);

  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic> payload = const {}]) async {
    if (supabaseFunctionsBaseUrl.trim().isEmpty) {
      throw StateError('App was built without SUPABASE_FUNCTIONS_URL. Rebuild with the correct --dart-define.');
    }
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) throw StateError('Sign in first.');
    final client = HttpClient();
    try {
      final request = await client.postUrl(Uri.parse('$supabaseFunctionsBaseUrl/aro-voice'));
      request.headers.contentType = ContentType('application', 'json', charset: 'utf-8');
      request.headers.set('Authorization', 'Bearer ${await user.getIdToken()}');
      request.add(utf8.encode(jsonEncode({'action': action, ...payload})));
      final response = await request.close();
      final body = await response.transform(utf8.decoder).join();
      Map<String, dynamic> decoded;
      try {
        decoded = jsonDecode(body) as Map<String, dynamic>;
      } catch (_) {
        decoded = {};
      }
      if (response.statusCode != 200) {
        throw HttpException(decoded['error'] as String? ?? 'ARO Voice is not available right now (${response.statusCode}).');
      }
      return decoded;
    } finally {
      client.close(force: true);
    }
  }

  /// Whether ARO Voice is switched on for this app.
  Future<bool> enabled() async => (await call('voices'))['enabled'] == true;

  /// Reads [text] (Markdown is cleaned first: code, links and tables are skipped). Waits until the clip is ready;
  /// a cold voice worker can take about half a minute the first time.
  Future<VoiceClip> speak(String text, {String? voice, double speed = 1.0}) async {
    final heard = SpeechChoice.current;
    var clip = VoiceClip.fromMap(await call('speak', {'text': text, if (voice != null) 'voice': voice, 'speed': speed, if (voice == null) ...heard.toVoice}));
    final deadline = DateTime.now().add(const Duration(minutes: 4));
    while (!clip.ready) {
      if (clip.job == null || clip.key == null || DateTime.now().isAfter(deadline)) {
        throw const HttpException('ARO Voice took too long. Try again.');
      }
      final next = VoiceClip.fromMap(await call('status', {'job': clip.job, 'key': clip.key, if (clip.voice != null) 'voice': clip.voice}));
      clip = VoiceClip(
        state: next.state,
        url: next.url,
        voice: next.voice ?? clip.voice,
        language: next.language ?? clip.language,
        job: next.job ?? clip.job,
        key: next.key ?? clip.key,
        truncated: clip.truncated || next.truncated,
      );
    }
    return clip;
  }
}
