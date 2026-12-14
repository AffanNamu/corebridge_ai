import 'package:equatable/equatable.dart';

/// A repository on a connected code host (GitHub, GitLab, Bitbucket) that the user's key can see.
/// On GitLab, [owner] is the group path and can be nested ("group/subgroup").
class GitHubRepo extends Equatable {
  /// 'github', 'gitlab' or 'bitbucket'.
  final String provider;
  final String host;

  /// The connection this repository was listed with (aro-connect), when known.
  final String? connectionId;
  final String owner;
  final String name;
  final String defaultBranch;
  final bool isPrivate;
  final bool canPush;
  final String? description;
  final DateTime? pushedAt;

  const GitHubRepo({
    this.provider = 'github',
    this.host = 'github.com',
    this.connectionId,
    required this.owner,
    required this.name,
    required this.defaultBranch,
    required this.isPrivate,
    required this.canPush,
    this.description,
    this.pushedAt,
  });

  String get fullName => '$owner/$name';

  bool get isGitHub => provider == 'github';

  /// The host's name for people: GitHub, GitLab, Bitbucket, or the self-managed GitLab's address.
  String get platform => switch (provider) {
        'github' => 'GitHub',
        'bitbucket' => 'Bitbucket',
        _ => host == 'gitlab.com' ? 'GitLab' : 'GitLab ($host)',
      };

  /// GitLab calls a pull request a merge request.
  String get changeRequestWord => provider == 'gitlab' ? 'merge request' : 'pull request';

  String get webUrl => 'https://$host/$owner/$name';

  /// A repository as aro-connect lists it (the same shape for every host).
  factory GitHubRepo.fromConnect(Map<String, dynamic> m, {String? connectionId}) => GitHubRepo(
        provider: m['provider'] as String? ?? 'github',
        host: m['host'] as String? ?? 'github.com',
        connectionId: connectionId,
        owner: m['owner'] as String,
        name: m['name'] as String,
        defaultBranch: m['defaultBranch'] as String? ?? 'main',
        isPrivate: m['private'] as bool? ?? true,
        canPush: m['canPush'] as bool? ?? true,
        description: m['description'] as String?,
      );

  factory GitHubRepo.fromApi(Map<String, dynamic> json) {
    return GitHubRepo(
      owner: (json['owner'] as Map<String, dynamic>)['login'] as String,
      name: json['name'] as String,
      defaultBranch: (json['default_branch'] as String?) ?? 'main',
      isPrivate: (json['private'] as bool?) ?? false,
      canPush: ((json['permissions'] as Map<String, dynamic>?)?['push'] as bool?) ?? false,
      description: json['description'] as String?,
      pushedAt: DateTime.tryParse((json['pushed_at'] as String?) ?? ''),
    );
  }

  @override
  List<Object?> get props => [provider, host, owner, name, defaultBranch, isPrivate, canPush, description, pushedAt];
}
