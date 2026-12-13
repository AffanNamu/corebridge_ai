/// A connected account on a code host or deploy platform. The key itself stays on ARO's server.
class AroConnection {
  final String id;
  final String provider;
  final String kind;
  final String host;
  final String login;
  final List<String> scopes;

  /// 'ok', or 'needs_reauth' when the platform stopped accepting the key.
  final String status;

  /// 'token' (a key the user pasted) or 'oauth' (one-tap Connect: ARO's GitHub App).
  final String auth;

  const AroConnection({
    required this.id,
    required this.provider,
    required this.kind,
    required this.host,
    required this.login,
    this.scopes = const [],
    this.status = 'ok',
    this.auth = 'token',
  });

  bool get needsReauth => status == 'needs_reauth';
  bool get isApp => auth == 'oauth';

  factory AroConnection.fromMap(Map<String, dynamic> m) => AroConnection(
        id: m['id'] as String,
        provider: m['provider'] as String? ?? '',
        kind: m['kind'] as String? ?? 'source',
        host: m['host'] as String? ?? '',
        login: m['login'] as String? ?? '',
        scopes: (m['scopes'] as List? ?? const []).map((s) => '$s').toList(),
        status: m['status'] as String? ?? 'ok',
        auth: m['auth'] as String? ?? 'token',
      );
}

/// What a connection can do: 'yes', 'no' (with why and how to fix it) or 'unknown' (only known when tried).
class CapabilityEntry {
  final String status;
  final String? reason;
  final String? fix;
  const CapabilityEntry(this.status, {this.reason, this.fix});
}

Map<String, CapabilityEntry> capabilitiesFrom(dynamic raw) {
  if (raw is! Map) return const {};
  return {
    for (final e in raw.entries)
      if (e.value is Map)
        '${e.key}': CapabilityEntry('${(e.value as Map)['status'] ?? 'unknown'}',
            reason: (e.value as Map)['reason'] as String?, fix: (e.value as Map)['fix'] as String?),
  };
}

/// Plain words for each capability, for the Connections screen.
const capabilityLabels = {
  'repo.list': 'List your repositories',
  'repo.create': 'Create repositories',
  'repo.read': 'Read code',
  'code.search': 'Search code',
  'branch.create': 'Create branches',
  'commit.push': 'Commit and push',
  'change_request.open': 'Open pull requests',
  'change_request.merge': 'Merge pull requests (after you approve)',
  'commit.push_default': 'Push straight to the default branch',
  'ci.read': 'Read CI results',
  'ci.logs': 'Read CI logs',
  'deploy.list': 'List deployments',
  'deploy.trigger': 'Deploy',
  'deploy.status': 'Check deployment status',
  'deploy.build_logs': 'Read build logs',
  'deploy.rollback': 'Roll back',
  'env.write': 'Set environment variables',
  'db.read': 'Read the database',
  'db.write': 'Change the database (after you approve the SQL)',
  'settings.write': 'Change settings (after you approve)',
  'rules.read': 'Read security rules',
  'rules.deploy': 'Publish security rules (after you approve)',
};

/// A platform ARO knows about, from the server's registry.
class PlatformInfo {
  final String id;
  final String label;
  final String kind;

  /// 'available' or 'planned'.
  final String status;
  final int phase;
  final String? tokenHelpUrl;

  const PlatformInfo({required this.id, required this.label, required this.kind, required this.status, required this.phase, this.tokenHelpUrl});

  bool get available => status == 'available';

  factory PlatformInfo.fromMap(Map<String, dynamic> m) => PlatformInfo(
        id: m['id'] as String,
        label: m['label'] as String? ?? m['id'] as String,
        kind: m['kind'] as String? ?? 'source',
        status: m['status'] as String? ?? 'planned',
        phase: (m['phase'] as num?)?.toInt() ?? 0,
        tokenHelpUrl: (m['tokenHelp'] is Map) ? (m['tokenHelp'] as Map)['url'] as String? : null,
      );
}
