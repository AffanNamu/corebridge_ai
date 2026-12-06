import 'dart:convert';
import 'dart:io';

import 'dart:ui' show PlatformDispatcher;

import 'package:firebase_auth/firebase_auth.dart';

import '../../domain/entities/aro_job.dart';

/// Calls the aro-jobs Edge Function: plans ARO proposed, background jobs and their progress.
class JobsClient {
  final String supabaseFunctionsBaseUrl;

  JobsClient(this.supabaseFunctionsBaseUrl);

  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic> payload = const {}]) async {
    if (supabaseFunctionsBaseUrl.trim().isEmpty) {
      throw StateError('App was built without SUPABASE_FUNCTIONS_URL. Rebuild with the correct --dart-define.');
    }
    final user = FirebaseAuth.instance.currentUser;
    if (user == null) throw StateError('Sign in first.');
    final client = HttpClient();
    try {
      final request = await client.postUrl(Uri.parse('$supabaseFunctionsBaseUrl/aro-jobs'));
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
        throw HttpException(decoded['error'] as String? ?? 'Request failed (${response.statusCode})');
      }
      return decoded;
    } finally {
      client.close(force: true);
    }
  }

  static AroPlan _plan(Map<String, dynamic> out) => AroPlan.fromMap(Map<String, dynamic>.from(out['plan'] as Map));

  /// What can run as a job, with its price in credits: [{id, label, status, credits_per_job, description, ...}].
  Future<List<Map<String, dynamic>>> engines() async =>
      ((await call('engines'))['engines'] as List? ?? const []).map((e) => Map<String, dynamic>.from(e as Map)).toList();

  Future<AroPlan> getPlan(String planId) async => _plan(await call('plan_get', {'plan_id': planId}));
  Future<AroPlan> approvePlan(String planId) async => _plan(await call('plan_approve', {'plan_id': planId, if (deviceCountry() != null) 'country': deviceCountry()}));
  Future<AroPlan> cancelPlan(String planId) async => _plan(await call('plan_cancel', {'plan_id': planId}));

  Future<AroPlan> submit({required String engine, required Map<String, dynamic> input, String? title, String? projectId, String? conversationId}) async =>
      _plan(await call('job_submit', {
        if (deviceCountry() != null) 'country': deviceCountry(),
        'engine': engine,
        'input': input,
        if (title != null) 'title': title,
        if (projectId != null) 'project_id': projectId,
        if (conversationId != null) 'conversation_id': conversationId,
      }));

  /// Release Kit: a new project, and a plan (lyrics → release copy + video plan) that starts at once.
  Future<({AroPlan plan, String projectId})> submitReleaseKit({required String idea, String? style, List<String> languages = const []}) async {
    final out = await call('kit_submit', {
      'kit': 'release',
      'input': {'idea': idea, if (style != null && style.isNotEmpty) 'style': style, if (languages.isNotEmpty) 'languages': languages},
    });
    return (plan: _plan(out), projectId: (out['project'] as Map)['id'] as String);
  }

  /// Re-makes what was made from [assetId] with its current version (new versions of the same items).
  Future<AroPlan> refreshDerived(String assetId) async => _plan(await call('refresh_derived', {'asset_id': assetId}));

  /// The same ARO video laid out in another shape ('16:9', '9:16' or '1:1'); starts at once.
  Future<AroPlan> remakeVideo(String assetId, String aspect, {String? conversationId}) async =>
      _plan(await call('video_remake', {'asset_id': assetId, 'aspect': aspect, if (conversationId != null) 'conversation_id': conversationId}));

  Future<List<AroJob>> listJobs({String? conversationId, bool activeOnly = false, int limit = 50}) async =>
      ((await call('job_list', {if (conversationId != null) 'conversation_id': conversationId, if (activeOnly) 'active': true, 'limit': limit}))['jobs'] as List? ?? const [])
          .map((e) => AroJob.fromMap(Map<String, dynamic>.from(e as Map)))
          .toList();

  Future<AroJob> cancelJob(String id) async => AroJob.fromMap(Map<String, dynamic>.from((await call('job_cancel', {'id': id}))['job'] as Map));
}

/// The device's region (ISO country code), sent so engines with territory limits (ARO 3D) can say so up front.
String? deviceCountry() {
  final code = PlatformDispatcher.instance.locale.countryCode?.toUpperCase();
  return code != null && RegExp(r'^[A-Z]{2}$').hasMatch(code) ? code : null;
}
