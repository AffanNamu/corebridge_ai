import 'dart:convert';
import 'dart:io';

import 'package:firebase_auth/firebase_auth.dart';

import 'jobs_client.dart';

/// Sends [body] to one of ARO's functions as the signed-in user, and returns the open answer. A problem becomes an exception
/// in plain words; [TermsRequiredException] when terms must be accepted first.
Future<HttpClientResponse> postToAro(HttpClient client, String baseUrl, String function, Map<String, dynamic> body, {required String notThere}) async {
  if (baseUrl.trim().isEmpty) throw StateError('App was built without SUPABASE_FUNCTIONS_URL. Rebuild with the correct --dart-define.');
  final user = FirebaseAuth.instance.currentUser;
  if (user == null) throw StateError('Sign in first.');
  final request = await client.postUrl(Uri.parse('$baseUrl/$function'));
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
  if (response.statusCode == 404 && error['error'] == null) throw HttpException(notThere);
  throw HttpException(error['error'] as String? ?? 'ARO could not answer (${response.statusCode}).');
}
