import 'dart:convert';
import 'dart:io';

import '../../../domain/entities/github_repo.dart';

class GitHubApiException implements Exception {
  final int statusCode;
  final String message;
  const GitHubApiException(this.statusCode, this.message);

  @override
  String toString() => message;
}

/// Direct GitHub calls the app makes with the user's token: check who the token belongs to,
/// list repos and branches, and background tasks (issues that call @aro, their comments, and the
/// workflow file). Code changes go through the aro-agent Edge Function or the @aro action.
class GitHubApi {
  static const _base = 'https://api.github.com';

  Future<dynamic> _get(String token, String path) => _send(token, 'GET', path);

  Future<dynamic> _send(String token, String method, String path, [Map<String, dynamic>? json]) async {
    final client = HttpClient();
    try {
      final request = await client.openUrl(method, Uri.parse('$_base$path'));
      request.headers.set('Authorization', 'Bearer $token');
      request.headers.set('Accept', 'application/vnd.github+json');
      request.headers.set('X-GitHub-Api-Version', '2022-11-28');
      if (json != null) {
        request.headers.contentType = ContentType('application', 'json', charset: 'utf-8');
        request.add(utf8.encode(jsonEncode(json)));
      }
      final response = await request.close();
      final body = await response.transform(utf8.decoder).join();
      if (response.statusCode == 401) {
        throw const GitHubApiException(401, 'This GitHub token is invalid or expired.');
      }
      if (response.statusCode < 200 || response.statusCode >= 300) {
        String message = 'GitHub error (${response.statusCode})';
        try {
          message = (jsonDecode(body) as Map<String, dynamic>)['message'] as String? ?? message;
        } catch (_) {}
        throw GitHubApiException(response.statusCode, message);
      }
      return body.isEmpty ? null : jsonDecode(body);
    } on SocketException {
      throw const GitHubApiException(0, "Can't reach GitHub. Check your connection.");
    } finally {
      client.close(force: true);
    }
  }

  /// Returns the GitHub username the token belongs to.
  Future<String> viewerLogin(String token) async {
    final data = await _get(token, '/user') as Map<String, dynamic>;
    return data['login'] as String;
  }

  /// Repos the token can see, most recently pushed first (up to 300).
  Future<List<GitHubRepo>> listRepos(String token) async {
    final repos = <GitHubRepo>[];
    for (var page = 1; page <= 3; page++) {
      final data = await _get(
        token,
        '/user/repos?per_page=100&page=$page&sort=pushed&affiliation=owner,collaborator,organization_member',
      ) as List<dynamic>;
      repos.addAll(data.map((r) => GitHubRepo.fromApi(r as Map<String, dynamic>)));
      if (data.length < 100) break;
    }
    return repos;
  }

  /// Creates a repository in the token owner's account, with a README so it has a first commit and a branch.
  /// Fine-grained tokens need "All repositories" access and Administration → Read and write.
  Future<GitHubRepo> createRepo(String token, {required String name, String? description, bool isPrivate = true}) async {
    try {
      final data = await _send(token, 'POST', '/user/repos', {
        'name': name,
        if (description != null && description.trim().isNotEmpty) 'description': description.trim(),
        'private': isPrivate,
        'auto_init': true,
      }) as Map<String, dynamic>;
      return GitHubRepo.fromApi(data);
    } on GitHubApiException catch (e) {
      if (e.statusCode == 403 || e.statusCode == 404) {
        throw const GitHubApiException(403, createRepoPermissionHelp);
      }
      if (e.statusCode == 422 && e.message.toLowerCase().contains('already exists')) {
        throw GitHubApiException(422, 'You already have a repository called $name. Pick another name.');
      }
      rethrow;
    }
  }

  static const createRepoPermissionHelp = "Your GitHub token can't create repositories. On GitHub, edit the token: "
      'Repository access → All repositories, and Permissions → Administration → Read and write '
      '(keep Contents and Pull requests → Read and write). Then try again.';

  /// A repository name GitHub accepts, or a message saying what to fix.
  static String? repoNameProblem(String name) {
    final n = name.trim();
    if (n.isEmpty) return 'Give the repository a name.';
    if (n.length > 100) return 'Use at most 100 characters.';
    if (!RegExp(r'^[A-Za-z0-9._-]+$').hasMatch(n)) return 'Use only letters, numbers, dots, dashes and underscores (no spaces).';
    if (n == '.' || n == '..' || n.toLowerCase().endsWith('.git')) return "That name isn't allowed on GitHub.";
    return null;
  }

  Future<List<String>> listBranches(String token, String owner, String repo) async {
    final data = await _get(token, '/repos/$owner/$repo/branches?per_page=100') as List<dynamic>;
    return data.map((b) => (b as Map<String, dynamic>)['name'] as String).toList();
  }

  // ------------------------------------------------------------ background tasks (@aro)

  Future<Map<String, dynamic>> createIssue(String token, String owner, String repo, {required String title, required String body}) async =>
      Map<String, dynamic>.from(await _send(token, 'POST', '/repos/$owner/$repo/issues', {'title': title, 'body': body}) as Map);

  /// Issues opened by [creator], newest first (pull requests are left out).
  Future<List<Map<String, dynamic>>> listIssues(String token, String owner, String repo, {required String creator, int perPage = 50}) async {
    final data = await _get(token, '/repos/$owner/$repo/issues?creator=${Uri.encodeQueryComponent(creator)}&state=all&sort=created&direction=desc&per_page=$perPage') as List;
    return data.whereType<Map>().map((m) => Map<String, dynamic>.from(m)).where((m) => m['pull_request'] == null).toList();
  }

  Future<List<Map<String, dynamic>>> issueComments(String token, String owner, String repo, int number) async {
    final data = await _get(token, '/repos/$owner/$repo/issues/$number/comments?per_page=100') as List;
    return data.whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList();
  }

  Future<void> addComment(String token, String owner, String repo, int number, String body) async {
    await _send(token, 'POST', '/repos/$owner/$repo/issues/$number/comments', {'body': body});
  }

  /// Whether a file exists on the default branch.
  Future<bool> fileExists(String token, String owner, String repo, String path) async {
    try {
      await _get(token, '/repos/$owner/$repo/contents/$path');
      return true;
    } on GitHubApiException catch (e) {
      if (e.statusCode == 404) return false;
      rethrow;
    }
  }

  /// Creates a file on the default branch (needs Contents write; workflow files also need Workflows write).
  Future<void> createFile(String token, String owner, String repo, String path, String content, String message) async {
    await _send(token, 'PUT', '/repos/$owner/$repo/contents/$path', {'message': message, 'content': base64Encode(utf8.encode(content))});
  }
}
