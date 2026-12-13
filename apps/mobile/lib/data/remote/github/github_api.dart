import 'dart:convert';

import '../../../core/network/connect_client.dart';
import '../../../domain/entities/github_repo.dart';

class GitHubApiException implements Exception {
  final int statusCode;
  final String message;
  const GitHubApiException(this.statusCode, this.message);

  @override
  String toString() => message;
}

/// The GitHub calls the app makes for the user: who the account is, repositories and branches, and background
/// tasks (issues that call @aro, their comments, and the workflow file). ARO's server makes them with the user's
/// saved GitHub connection (aro-connect), so the key never sits on the device. `connection` is that connection's id.
/// Code changes go through the aro-agent Edge Function or the @aro action.
class GitHubApi {
  final ConnectClient? _connect;

  GitHubApi([this._connect]);

  Future<dynamic> _get(String connection, String path) => _send(connection, 'GET', path);

  Future<dynamic> _send(String connection, String method, String path, [Map<String, dynamic>? json]) async {
    final connect = _connect;
    if (connect == null) throw StateError('GitHub calls need a connection.');
    final ({int status, dynamic data}) out;
    try {
      out = await connect.githubCall(connection, method, path, json);
    } on ConnectException catch (e) {
      throw GitHubApiException(
          e.statusCode == 404 ? 401 : e.statusCode, e.statusCode == 404 ? 'Connect GitHub again: Settings → Connections.' : e.message);
    }
    if (out.status == 401) throw const GitHubApiException(401, 'GitHub stopped accepting your key. Connect GitHub again.');
    if (out.status < 200 || out.status >= 300) {
      final message = out.data is Map ? (out.data as Map)['message'] as String? : null;
      throw GitHubApiException(out.status, message ?? 'GitHub error (${out.status})');
    }
    return out.data;
  }

  /// Returns the GitHub username the token belongs to.
  Future<String> viewerLogin(String connection) async {
    final data = await _get(connection, '/user') as Map<String, dynamic>;
    return data['login'] as String;
  }

  /// Repos the token can see, most recently pushed first (up to 300).
  Future<List<GitHubRepo>> listRepos(String connection) async {
    final repos = <GitHubRepo>[];
    for (var page = 1; page <= 3; page++) {
      final data = await _get(
        connection,
        '/user/repos?per_page=100&page=$page&sort=pushed&affiliation=owner,collaborator,organization_member',
      ) as List<dynamic>;
      repos.addAll(data.map((r) => GitHubRepo.fromApi(r as Map<String, dynamic>)));
      if (data.length < 100) break;
    }
    return repos;
  }

  /// Creates a repository in the token owner's account, with a README so it has a first commit and a branch.
  /// Fine-grained tokens need "All repositories" access and Administration → Read and write.
  Future<GitHubRepo> createRepo(String connection, {required String name, String? description, bool isPrivate = true}) async {
    try {
      final data = await _send(connection, 'POST', '/user/repos', {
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

  Future<List<String>> listBranches(String connection, String owner, String repo) async {
    final data = await _get(connection, '/repos/$owner/$repo/branches?per_page=100') as List<dynamic>;
    return data.map((b) => (b as Map<String, dynamic>)['name'] as String).toList();
  }

  // ------------------------------------------------------------ background tasks (@aro)

  Future<Map<String, dynamic>> createIssue(String connection, String owner, String repo, {required String title, required String body}) async =>
      Map<String, dynamic>.from(await _send(connection, 'POST', '/repos/$owner/$repo/issues', {'title': title, 'body': body}) as Map);

  /// Issues opened by [creator], newest first (pull requests are left out).
  Future<List<Map<String, dynamic>>> listIssues(String connection, String owner, String repo, {required String creator, int perPage = 50}) async {
    final data = await _get(connection,
        '/repos/$owner/$repo/issues?creator=${Uri.encodeQueryComponent(creator)}&state=all&sort=created&direction=desc&per_page=$perPage') as List;
    return data.whereType<Map>().map((m) => Map<String, dynamic>.from(m)).where((m) => m['pull_request'] == null).toList();
  }

  Future<List<Map<String, dynamic>>> issueComments(String connection, String owner, String repo, int number) async {
    final data = await _get(connection, '/repos/$owner/$repo/issues/$number/comments?per_page=100') as List;
    return data.whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList();
  }

  Future<void> addComment(String connection, String owner, String repo, int number, String body) async {
    await _send(connection, 'POST', '/repos/$owner/$repo/issues/$number/comments', {'body': body});
  }

  /// Whether a file exists on the default branch.
  Future<bool> fileExists(String connection, String owner, String repo, String path) async {
    try {
      await _get(connection, '/repos/$owner/$repo/contents/$path');
      return true;
    } on GitHubApiException catch (e) {
      if (e.statusCode == 404) return false;
      rethrow;
    }
  }

  /// Creates a file on the default branch (needs Contents write; workflow files also need Workflows write).
  Future<void> createFile(String connection, String owner, String repo, String path, String content, String message) async {
    await _send(connection, 'PUT', '/repos/$owner/$repo/contents/$path', {'message': message, 'content': base64Encode(utf8.encode(content))});
  }
}
