import 'dart:convert';
import 'dart:io';
import 'dart:math';

import 'dart:ui' show PlatformDispatcher;

import 'package:firebase_auth/firebase_auth.dart';

import '../../domain/entities/aro_job.dart';
import '../../domain/entities/aro_profile.dart';

/// Calls the aro-jobs Edge Function: plans ARO proposed, background jobs and their progress.
class JobsClient {
  final String supabaseFunctionsBaseUrl;

  JobsClient(this.supabaseFunctionsBaseUrl);

  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic> payload = const {}]) async {
    if (supabaseFunctionsBaseUrl.trim().isEmpty) {
      throw StateError('App was built without SUPABASE_FUNCTIONS_URL. Rebuild with the correct --dart-define.');
    }
    final user = FirebaseAuth.instance.currentUser;
    // Terms and the privacy policy can be read before signing in (the log-in screen links to them).
    if (user == null && action != 'terms_get') throw StateError('Sign in first.');
    final client = HttpClient();
    try {
      final request = await client.postUrl(Uri.parse('$supabaseFunctionsBaseUrl/aro-jobs'));
      request.headers.contentType = ContentType('application', 'json', charset: 'utf-8');
      if (user != null) request.headers.set('Authorization', 'Bearer ${await user.getIdToken()}');
      request.add(utf8.encode(jsonEncode({'action': action, ...payload})));
      final response = await request.close();
      final body = await response.transform(utf8.decoder).join();
      Map<String, dynamic> decoded;
      try {
        decoded = jsonDecode(body) as Map<String, dynamic>;
      } catch (_) {
        decoded = {};
      }
      if ((response.statusCode == 428 || response.statusCode == 403) && decoded['code'] == 'terms_required') throw TermsRequiredException.fromMap(decoded);
      if (response.statusCode != 200) {
        throw HttpException(decoded['error'] as String? ?? 'Request failed (${response.statusCode})');
      }
      return decoded;
    } finally {
      client.close(force: true);
    }
  }

  /// A legal document from docs/legal/ ('aro-3d', 'aro-ai-terms', 'aro-privacy'): {id, title, version, format: markdown|text, body, accepted?}.
  Future<LegalDoc> getTerms(String doc) async => LegalDoc.fromMap(Map<String, dynamic>.from((await call('terms_get', {'doc': doc}))['doc'] as Map));

  /// Records that the user accepted [version] of [doc]. Throws when the terms changed in the meantime. The ARO AI terms also
  /// need [adult]: the user confirmed they are 18 or older.
  Future<void> acceptTerms(String doc, String version, {bool adult = false}) async => call('terms_accept', {
        'doc': doc,
        'version': version,
        if (adult) 'adult': true,
        if (deviceCountry() != null) 'country': deviceCountry(),
      });

  static AroPlan _plan(Map<String, dynamic> out) => AroPlan.fromMap(Map<String, dynamic>.from(out['plan'] as Map));

  /// What can run as a job, with its price in credits: [{id, label, status, credits_per_job, description, ...}].
  Future<List<Map<String, dynamic>>> engines() async =>
      ((await call('engines'))['engines'] as List? ?? const []).map((e) => Map<String, dynamic>.from(e as Map)).toList();

  Future<AroPlan> getPlan(String planId) async => _plan(await call('plan_get', {'plan_id': planId}));
  Future<AroPlan> approvePlan(String planId) async =>
      _plan(await call('plan_approve', {'plan_id': planId, if (deviceCountry() != null) 'country': deviceCountry()}));
  Future<AroPlan> cancelPlan(String planId) async => _plan(await call('plan_cancel', {'plan_id': planId}));

  Future<AroPlan> submit(
          {required String engine, required Map<String, dynamic> input, String? title, String? projectId, String? conversationId}) async =>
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

  /// ARO Clips: vertical shorts from a video in the Library (one job finds the moments, one job per short); starts at once.
  Future<AroPlan> submitClips({required String assetId, int count = 3, int seconds = 30, bool captions = true, String brief = ''}) async =>
      _plan(await call('kit_submit', {
        'kit': 'clips',
        if (deviceCountry() != null) 'country': deviceCountry(),
        'input': {'asset_id': assetId, 'count': count, 'seconds': seconds, 'captions': captions, if (brief.isNotEmpty) 'brief': brief},
      }));

  /// Re-makes what was made from [assetId] with its current version (new versions of the same items).
  Future<AroPlan> refreshDerived(String assetId) async => _plan(await call('refresh_derived', {'asset_id': assetId}));

  /// The same ARO video laid out in another shape ('16:9', '9:16' or '1:1'); starts at once.
  Future<AroPlan> remakeVideo(String assetId, String aspect, {String? conversationId}) async =>
      _plan(await call('video_remake', {'asset_id': assetId, 'aspect': aspect, if (conversationId != null) 'conversation_id': conversationId}));

  Future<List<AroJob>> listJobs({String? conversationId, bool activeOnly = false, int limit = 50, String? engine}) async => ((await call('job_list', {
            if (conversationId != null) 'conversation_id': conversationId,
            if (activeOnly) 'active': true,
            'limit': limit,
            if (engine != null) 'engine': engine,
          }))['jobs'] as List? ??
          const [])
      .map((e) => AroJob.fromMap(Map<String, dynamic>.from(e as Map)))
      .toList();

  // ------------------------------------------------------------------ profile and applications (stage 9)

  Future<AroProfile> profile() async => AroProfile.fromMap(await call('profile_get'));

  /// Saves the whole profile; [version] is the one edited (an older one fails: "changed on another device").
  Future<AroProfile> saveProfile(Map<String, dynamic> data, int version) async =>
      AroProfile.fromMap(await call('profile_save', {'profile': data, 'version': version}));

  Future<void> deleteProfile() => call('profile_delete');

  Future<List<AroApplication>> applications({int limit = 100}) async => [
        for (final a in ((await call('application_list', {'limit': limit}))['applications'] as List? ?? const []))
          AroApplication.fromMap(Map<String, dynamic>.from(a as Map)),
      ];

  Future<void> updateApplication(String id, Map<String, dynamic> patch) => call('application_update', {'id': id, ...patch});

  Future<void> deleteApplication(String id) => call('application_delete', {'id': id});

  Future<AroJob> cancelJob(String id) async => AroJob.fromMap(Map<String, dynamic>.from((await call('job_cancel', {'id': id}))['job'] as Map));

  /// ARO Code builds the project on ARO's servers (docs/ARO_CODE_BACKGROUND.md) with the user's GitHub connection: the
  /// server keeps an encrypted copy of its key for this build only, and deletes it when the build ends or the connection is removed.
  Future<AroPlan> submitBuild({
    required String owner,
    required String name,
    required String message,
    required String connectionId,
    bool newProject = false,
    String? baseBranch,
    String? requestId,
    double? budgetUsd,
  }) async {
    final firstLine = message.trim().split('\n').first;
    return _plan(await call('job_submit', {
      'engine': 'code.project',
      'title': '$owner/$name · ${firstLine.length > 120 ? '${firstLine.substring(0, 119)}…' : firstLine}',
      'input': {
        'repo': {'owner': owner, 'name': name},
        'message': message.trim(),
        if (newProject) 'new_project': true,
        if (budgetUsd != null) 'budget_usd': budgetUsd,
        if (baseBranch != null && baseBranch.isNotEmpty) 'base_branch': baseBranch,
      },
      'connection_id': connectionId,
      // The same id on a retry: the server starts the build once, however often the request arrives.
      if (requestId != null) 'request_id': requestId,
    }));
  }

  /// The audit log: important actions of your builds (for one build with [jobId]), newest first.
  Future<List<Map<String, dynamic>>> audit({String? jobId, int limit = 100}) async {
    final out = await call('audit_list', {if (jobId != null) 'job_id': jobId, 'limit': limit});
    return [
      for (final e in (out['entries'] as List? ?? const []))
        if (e is Map) Map<String, dynamic>.from(e)
    ];
  }

  /// Says something to a build while it runs: the user's own words, read at its next round. Other jobs go on.
  Future<void> noteJob(String id, String text) => call('job_note', {'id': id, 'text': text});

  /// Holds a build once its current step is saved; answer it with {approve: true} to go on from the same place.
  Future<void> pauseJob(String id) => call('job_note', {'id': id, 'pause': true});

  /// The user looked at a finished job: "ready to check" becomes "done".
  Future<void> acceptJob(String id) => call('job_accept', {'id': id});

  /// Answers a job that waits for the user: {approve: bool} for an approval, {choice: '…'} for a question.
  Future<AroJob> replyJob(String id, Map<String, dynamic> reply) async =>
      AroJob.fromMap(Map<String, dynamic>.from((await call('job_reply', {'id': id, 'reply': reply}))['job'] as Map));

  /// Takes control of a browser task's page ('take'), pauses ARO ('pause') or gives it back ('give_back').
  Future<AroJob> browserControl(String id, String op) async =>
      AroJob.fromMap(Map<String, dynamic>.from((await call('browser_control', {'id': id, 'op': op}))['job'] as Map));

  /// Sends the user's own taps, typing and keys to the page they control, and returns a fresh picture of it.
  /// An empty list only asks for the picture.
  Future<BrowserFrame> browserInput(String id, List<Map<String, dynamic>> actions) async {
    final out = await call('browser_input', {'id': id, 'actions': actions});
    final frame = Map<String, dynamic>.from(out['frame'] as Map);
    return BrowserFrame(
      bytes: base64Decode(frame['data'] as String),
      mime: (frame['mime'] as String?) ?? 'image/jpeg',
      url: (out['url'] as String?) ?? '',
      title: (out['title'] as String?) ?? '',
    );
  }
}

/// A random id for one request, reused when the same request is sent again (see JobsClient.submitBuild).
String newRequestId() {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  final r = Random.secure();
  return List.generate(24, (_) => chars[r.nextInt(chars.length)]).join();
}

/// The device's region (ISO country code), sent so engines with territory limits (ARO 3D) can say so up front.
String? deviceCountry() {
  final code = PlatformDispatcher.instance.locale.countryCode?.toUpperCase();
  return code != null && RegExp(r'^[A-Z]{2}$').hasMatch(code) ? code : null;
}

/// The server refused a job until the user accepts [doc] (version [version]): show it, then try again.
class TermsRequiredException implements Exception {
  final String doc;
  final String version;
  final String title;
  final String message;
  const TermsRequiredException({required this.doc, required this.version, required this.title, required this.message});

  factory TermsRequiredException.fromMap(Map<String, dynamic> m) => TermsRequiredException(
        doc: m['doc'] as String? ?? 'aro-3d',
        version: m['version'] as String? ?? '',
        title: m['title'] as String? ?? 'terms',
        message: m['error'] as String? ?? 'Please accept the terms first.',
      );

  @override
  String toString() => message;
}

/// A published legal text (supabase/functions/_shared/legal_texts.ts).
class LegalDoc {
  final String id;
  final String title;
  final String version;
  final bool isMarkdown;
  final String body;
  final bool? accepted;
  const LegalDoc({required this.id, required this.title, required this.version, required this.isMarkdown, required this.body, this.accepted});

  factory LegalDoc.fromMap(Map<String, dynamic> m) => LegalDoc(
        id: m['id'] as String? ?? '',
        title: m['title'] as String? ?? '',
        version: m['version'] as String? ?? '',
        isMarkdown: m['format'] == 'markdown',
        body: m['body'] as String? ?? '',
        accepted: m['accepted'] as bool?,
      );
}
