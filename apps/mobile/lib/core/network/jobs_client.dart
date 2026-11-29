import 'dart:convert';
import 'dart:io';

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

  Future<AroPlan> getPlan(String planId) async => _plan(await call('plan_get', {'plan_id': planId}));
  Future<AroPlan> approvePlan(String planId) async => _plan(await call('plan_approve', {'plan_id': planId}));
  Future<AroPlan> cancelPlan(String planId) async => _plan(await call('plan_cancel', {'plan_id': planId}));

  Future<AroPlan> submit({required String engine, required Map<String, dynamic> input, String? title, String? projectId, String? conversationId}) async =>
      _plan(await call('job_submit', {
        'engine': engine,
        'input': input,
        if (title != null) 'title': title,
        if (projectId != null) 'project_id': projectId,
        if (conversationId != null) 'conversation_id': conversationId,
      }));

  Future<List<AroJob>> listJobs({String? conversationId, bool activeOnly = false, int limit = 50}) async =>
      ((await call('job_list', {if (conversationId != null) 'conversation_id': conversationId, if (activeOnly) 'active': true, 'limit': limit}))['jobs'] as List? ?? const [])
          .map((e) => AroJob.fromMap(Map<String, dynamic>.from(e as Map)))
          .toList();

  Future<AroJob> cancelJob(String id) async => AroJob.fromMap(Map<String, dynamic>.from((await call('job_cancel', {'id': id}))['job'] as Map));
}
