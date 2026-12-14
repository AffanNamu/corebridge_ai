import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../core/network/connect_client.dart';
import '../../domain/entities/aro_connection.dart';
import '../../domain/entities/agent_session.dart';
import '../../domain/entities/workspace_session.dart';
import '../widgets/model_selector_bar.dart';
import '../widgets/repo_picker.dart';
import '../widgets/service_connections.dart';

/// Code Studio: start a new workspace, or carry on with a recent one. A workspace is one chat with ARO; the
/// repository it works in (or none) is picked at the top of that chat, like the model.
class CodeScreen extends ConsumerWidget {
  const CodeScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final uid = ref.watch(firebaseServiceProvider).currentUserId;
    return Scaffold(
      body: Column(children: [
        const ModelSelectorBar(),
        Expanded(
          child: ListView(
            padding: const EdgeInsets.fromLTRB(20, 8, 20, 24),
            children: [
              Text('Code Studio', style: Theme.of(context).textTheme.headlineMedium),
              const SizedBox(height: 4),
              Text('Tell ARO what to build or fix. Pick a GitHub repository at the top of the chat, or work without one.',
                  style: Theme.of(context).textTheme.bodyMedium),
              const SizedBox(height: 16),
              FilledButton.icon(
                key: const ValueKey('code-new'),
                icon: const Icon(Icons.add_rounded),
                label: const Text('New workspace'),
                onPressed: () => openCodeChat(context, null),
              ),
              const SizedBox(height: 24),
              if (uid != null) _Recent(uid: uid),
              const SizedBox(height: 16),
              Wrap(spacing: 8, runSpacing: 8, children: [
                ActionChip(
                  avatar: Icon(Icons.computer_rounded, size: 16, color: AppColors.textSecondary),
                  label: const Text('Tools & computers'),
                  onPressed: () => context.push('/code/workspace'),
                ),
                ActionChip(
                  avatar: Icon(Icons.link_rounded, size: 16, color: AppColors.textSecondary),
                  label: const Text('GitHub connection'),
                  onPressed: () => context.push('/code/connect'),
                ),
              ]),
            ],
          ),
        ),
      ]),
    );
  }
}

/// One recent code chat: a repository task or a workspace without a repository.
class _RecentItem {
  final String title;
  final String where;
  final DateTime at;
  final VoidCallback open;
  const _RecentItem(this.title, this.where, this.at, this.open);
}

/// Recent code chats from every repository and the workspaces without one, newest first.
class _Recent extends ConsumerWidget {
  final String uid;
  const _Recent({required this.uid});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return StreamBuilder<List<AgentSession>>(
      stream: ref.watch(agentSessionRepositoryProvider).watchAllSessions(uid),
      builder: (context, tasks) => StreamBuilder<List<WorkspaceSession>>(
        stream: ref.watch(workspaceSessionRepositoryProvider).watch(uid),
        builder: (context, spaces) {
          final items = <_RecentItem>[
            for (final t in tasks.data ?? const <AgentSession>[])
              _RecentItem(t.title, '${t.repoOwner}/${t.repoName}', t.updatedAt, () => context.push('/code/repo', extra: t)),
            for (final w in spaces.data ?? const <WorkspaceSession>[])
              _RecentItem(w.title, 'No repository', w.updatedAt, () => context.push('/code/workspace/session', extra: w)),
          ]..sort((a, b) => b.at.compareTo(a.at));
          if (items.isEmpty) return const SizedBox.shrink();
          return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Text('Recent', style: Theme.of(context).textTheme.titleLarge),
              const Spacer(),
              TextButton(onPressed: () => context.go('/history'), child: const Text('All')),
            ]),
            for (final i in items.take(12))
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: Icon(i.where == 'No repository' ? Icons.chat_bubble_outline_rounded : Icons.source_outlined,
                    color: AppColors.textMuted, size: 20),
                title: Text(i.title, maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textPrimary)),
                subtitle: Text('${i.where} · ${DateFormat.MMMd().format(i.at)}',
                    maxLines: 1, overflow: TextOverflow.ellipsis, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
                onTap: i.open,
              ),
          ]);
        },
      ),
    );
  }
}

/// Connections: connect GitHub (one tap through ARO's GitHub App, or a pasted fine-grained token; either way the key
/// stays on ARO's server), see what the connection can do, check or remove it, and which platforms come next.
class GitHubConnectScreen extends ConsumerStatefulWidget {
  const GitHubConnectScreen({super.key});

  @override
  ConsumerState<GitHubConnectScreen> createState() => _GitHubConnectScreenState();
}

class _GitHubConnectScreenState extends ConsumerState<GitHubConnectScreen> with WidgetsBindingObserver {
  static final _tokenPage = Uri.parse('https://github.com/settings/personal-access-tokens/new');

  AroConnection? _github;
  List<AroConnection> _gitlab = const [];
  List<AroConnection> _bitbucket = const [];
  List<AroConnection> _services = const [];
  Map<String, CapabilityEntry> _capabilities = const {};
  List<PlatformInfo> _platforms = const [];
  bool _loading = true;
  bool _connecting = false;
  bool _testing = false;
  String? _error;

  /// One-tap Connect GitHub is set up on ARO's server.
  bool _githubApp = false;
  Uri? _githubAppUrl;

  /// The user went to GitHub to connect: look again when they come back to the app.
  bool _awaitingGitHub = false;

  ConnectClient get _client => ref.read(connectClientProvider);

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    _load();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed && _awaitingGitHub) _refreshGitHub();
  }

  /// Opens GitHub in the browser. There the user picks the repositories ARO may use and allows ARO; GitHub then
  /// sends them back to ARO's server, which saves the connection. Back in the app, the screen looks again.
  Future<void> _connectOneTap() async {
    setState(() {
      _connecting = true;
      _error = null;
    });
    try {
      final url = await _client.githubStart();
      final opened = await launchUrl(url, mode: LaunchMode.externalApplication);
      if (!opened) throw const ConnectException(0, "Couldn't open the browser.");
      _awaitingGitHub = true;
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Allow ARO on GitHub, then come back here.')));
      }
    } on ConnectException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    } finally {
      if (mounted) setState(() => _connecting = false);
    }
  }

  /// After the user comes back from GitHub: is the connection there now?
  Future<void> _refreshGitHub() async {
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    try {
      final github = await _client.github(uid, ref.read(userSettingsRepositoryProvider));
      if (github == null || !mounted) return;
      final previous = _github;
      final caps = await _client.capabilities(github.id).catchError((_) => const <String, CapabilityEntry>{});
      if (!mounted) return;
      final changed = previous == null || previous.id != github.id || previous.needsReauth != github.needsReauth;
      _awaitingGitHub = false;
      setState(() => (_github = github, _capabilities = caps, _error = null));
      if (changed && !github.needsReauth) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('Connected to GitHub as @${github.login}. Pick a repository at the top of a code chat.')));
      }
    } catch (_) {
      // Still not connected (or offline): the button stays, the user can try again.
    }
  }

  Future<void> _load() async {
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    try {
      final catalog = await _client.catalog().catchError((_) => (providers: const <PlatformInfo>[], githubApp: false, githubAppUrl: null));
      _platforms = catalog.providers;
      _githubApp = catalog.githubApp;
      _githubAppUrl = catalog.githubAppUrl;
      final github = await _client.github(uid, ref.read(userSettingsRepositoryProvider));
      final all = await _client.list().catchError((_) => const <AroConnection>[]);
      _gitlab = all.where((c) => c.provider == 'gitlab').toList();
      _bitbucket = all.where((c) => c.provider == 'bitbucket').toList();
      _services = all.where((c) => c.kind == 'service').toList();
      final caps = github == null
          ? const <String, CapabilityEntry>{}
          : await _client.capabilities(github.id).catchError((_) => const <String, CapabilityEntry>{});
      if (mounted) setState(() => (_github = github, _capabilities = caps));
    } catch (e) {
      if (mounted) setState(() => _error = '$e');
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _connect(String token) async {
    if (token.trim().isEmpty) return;
    setState(() {
      _connecting = true;
      _error = null;
    });
    try {
      final made = await _client.connect('github', token);
      if (!mounted) return;
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text('Connected to GitHub as @${made.connection.login}. Pick a repository at the top of a code chat.')));
      setState(() => (_github = made.connection, _capabilities = made.capabilities));
    } on ConnectException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _connecting = false);
    }
  }

  Future<void> _test() async {
    final github = _github;
    if (github == null) return;
    setState(() => _testing = true);
    try {
      final ok = await _client.test(github.id);
      if (!mounted) return;
      final again = github.isApp ? 'Tap Connect GitHub again.' : 'Disconnect, then connect again with a new token.';
      ScaffoldMessenger.of(context)
          .showSnackBar(SnackBar(content: Text(ok ? 'GitHub still accepts the connection.' : 'GitHub refused the connection. $again')));
      if (!ok) {
        setState(() => _github =
            AroConnection.fromMap({'id': github.id, 'provider': 'github', 'login': github.login, 'status': 'needs_reauth', 'auth': github.auth}));
      }
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
    } finally {
      if (mounted) setState(() => _testing = false);
    }
  }

  Future<void> _disconnect() async {
    final github = _github;
    if (github == null) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        title: const Text('Disconnect GitHub?'),
        content: Text('ARO deletes the saved key and can no longer read or push to your repositories. '
            'Builds running on ARO\'s servers lose access too. ${github.isApp ? 'To remove ARO from GitHub as well: GitHub → Settings → Applications → ARO AI → Uninstall.' : 'You can also revoke the token on GitHub.'}'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(dialogContext, true), child: Text('Disconnect', style: TextStyle(color: AppColors.error))),
        ],
      ),
    );
    if (confirmed != true) return;
    try {
      await _client.disconnect(github.id);
      if (mounted) setState(() => (_github = null, _capabilities = const {}));
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text("Couldn't disconnect: $e")));
    }
  }

  Widget _capability(String id, CapabilityEntry e) {
    final (icon, color) = switch (e.status) {
      'yes' => (Icons.check_rounded, AppColors.success),
      'no' => (Icons.block_rounded, AppColors.error),
      _ => (Icons.help_outline_rounded, AppColors.textMuted),
    };
    final note = [if (e.status == 'unknown') 'Checked when ARO tries', if (e.reason != null) e.reason!, if (e.fix != null) e.fix!].join(' · ');
    return Padding(
      padding: const EdgeInsets.only(bottom: 8),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Icon(icon, size: 18, color: color),
        const SizedBox(width: 8),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(capabilityLabels[id] ?? id, style: TextStyle(color: AppColors.textPrimary)),
            if (note.isNotEmpty) Text(note, style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
          ]),
        ),
      ]),
    );
  }

  /// The platforms ARO can't connect to yet, so nobody expects them to work today.
  Widget _comingNext() {
    final planned = _platforms.where((p) => !p.available).toList();
    if (planned.isEmpty) return const SizedBox.shrink();
    String names(String kind) => planned.where((p) => p.kind == kind).map((p) => p.label).join(', ');
    return Padding(
      padding: const EdgeInsets.only(top: 24),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text('Coming next', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
        const SizedBox(height: 6),
        Text("ARO can't connect to these yet:", style: TextStyle(color: AppColors.textSecondary, fontSize: 13)),
        const SizedBox(height: 4),
        if (names('source').isNotEmpty) Text('Code: ${names('source')}', style: TextStyle(color: AppColors.textMuted, fontSize: 13)),
        if (names('deploy').isNotEmpty) Text('Deploy: ${names('deploy')}', style: TextStyle(color: AppColors.textMuted, fontSize: 13)),
      ]),
    );
  }

  Future<void> _reload() async {
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    final all = await _client.list().catchError((_) => const <AroConnection>[]);
    if (mounted) {
      setState(() {
        _gitlab = all.where((c) => c.provider == 'gitlab').toList();
        _bitbucket = all.where((c) => c.provider == 'bitbucket').toList();
        _services = all.where((c) => c.kind == 'service').toList();
      });
    }
  }

  Widget _githubSection(AroConnection github) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Icon(github.needsReauth ? Icons.error_outline_rounded : Icons.check_circle_rounded,
              color: github.needsReauth ? AppColors.error : AppColors.success, size: 18),
          const SizedBox(width: 8),
          Expanded(
              child: Text(github.needsReauth ? 'GitHub refused the key for @${github.login}' : 'GitHub · connected as @${github.login}',
                  style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600))),
        ]),
        const SizedBox(height: 8),
        Text(
          github.needsReauth
              ? (github.isApp && _githubApp ? 'Tap Connect GitHub to allow ARO again.' : 'Disconnect, then connect again with a new token.')
              : github.isApp
                  ? 'Connected with ARO\'s GitHub App. Pick a repository at the top of any code chat. To give ARO more repositories, '
                      'tap Choose repositories.'
                  : 'Pick a repository at the top of any code chat. What ARO can do on a repository also depends on the token\'s access to it.',
          style: TextStyle(color: AppColors.textSecondary),
        ),
        if (github.needsReauth && github.isApp && _githubApp) ...[
          const SizedBox(height: 12),
          FilledButton.icon(
            onPressed: _connecting ? null : _connectOneTap,
            icon: const Icon(Icons.link_rounded, size: 18),
            label: const Text('Connect GitHub'),
          ),
        ],
        if (_capabilities.isNotEmpty) ...[
          const SizedBox(height: 16),
          Text('With this connection ARO can:', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
          const SizedBox(height: 8),
          for (final e in _capabilities.entries) _capability(e.key, e.value),
        ],
        const SizedBox(height: 16),
        Wrap(spacing: 12, runSpacing: 8, children: [
          OutlinedButton(onPressed: _testing ? null : _test, child: Text(_testing ? 'Checking…' : 'Check connection')),
          if (github.isApp && _githubAppUrl != null && !github.needsReauth)
            OutlinedButton(
              onPressed: () async {
                _awaitingGitHub = true;
                await launchUrl(_githubAppUrl!, mode: LaunchMode.externalApplication);
              },
              child: const Text('Choose repositories'),
            ),
          OutlinedButton(onPressed: _disconnect, child: Text('Disconnect', style: TextStyle(color: AppColors.error))),
        ]),
      ]);

  @override
  Widget build(BuildContext context) {
    final github = _github;
    return Scaffold(
      appBar: AppBar(title: const Text('Connections')),
      body: _loading
          ? Center(child: CircularProgressIndicator(color: AppColors.accentText))
          : ListView(padding: const EdgeInsets.fromLTRB(20, 8, 20, 32), children: [
              if (github != null)
                _githubSection(github)
              else
                _ConnectGitHubCard(
                  connecting: _connecting,
                  error: _error,
                  oneTap: _githubApp,
                  onOneTap: _connectOneTap,
                  onConnect: _connect,
                  onOpenTokenPage: () => launchUrl(_tokenPage, mode: LaunchMode.externalApplication),
                ),
              const Padding(padding: EdgeInsets.symmetric(vertical: 20), child: Divider(height: 1)),
              _CodeHostSection(host: _CodeHost.gitlab, connections: _gitlab, client: _client, onChanged: _reload),
              const Padding(padding: EdgeInsets.symmetric(vertical: 20), child: Divider(height: 1)),
              _CodeHostSection(host: _CodeHost.bitbucket, connections: _bitbucket, client: _client, onChanged: _reload),
              const Padding(padding: EdgeInsets.symmetric(vertical: 20), child: Divider(height: 1)),
              ServiceConnectionsSection(connections: _services, client: _client, onChanged: _reload),
              _comingNext(),
            ]),
    );
  }
}

class _ConnectGitHubCard extends StatefulWidget {
  final bool connecting;
  final String? error;

  /// One-tap Connect GitHub is set up on ARO's server; otherwise only the token form is shown.
  final bool oneTap;
  final VoidCallback onOneTap;
  final void Function(String token) onConnect;
  final VoidCallback onOpenTokenPage;

  const _ConnectGitHubCard({
    required this.connecting,
    required this.error,
    required this.oneTap,
    required this.onOneTap,
    required this.onConnect,
    required this.onOpenTokenPage,
  });

  @override
  State<_ConnectGitHubCard> createState() => _ConnectGitHubCardState();
}

class _ConnectGitHubCardState extends State<_ConnectGitHubCard> {
  final _controller = TextEditingController();
  bool _useToken = false;

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  Widget _error() => widget.error == null
      ? const SizedBox.shrink()
      : Padding(
          padding: const EdgeInsets.only(top: 8),
          child: Text(widget.error!, style: TextStyle(color: AppColors.error)),
        );

  Widget _oneTap(BuildContext context) => Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          FilledButton.icon(
            onPressed: widget.connecting ? null : widget.onOneTap,
            icon: widget.connecting
                ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                : const Icon(Icons.link_rounded, size: 20),
            label: const Padding(padding: EdgeInsets.symmetric(vertical: 12), child: Text('Connect GitHub')),
          ),
          _error(),
          const SizedBox(height: 12),
          Text(
            'GitHub opens in your browser. Choose the repositories ARO may work on (or all of them) and tap Install & Authorize. '
            'Then come back here: nothing to copy or paste, and no workflow file to add.',
            style: TextStyle(color: AppColors.textSecondary, fontSize: 13),
          ),
          const SizedBox(height: 8),
          Text(
            'ARO gets a key that only works on the repositories you chose and renews itself; it stays encrypted on ARO\'s server. '
            'Remove ARO at any time here or on GitHub (Settings → Applications).',
            style: TextStyle(color: AppColors.textMuted, fontSize: 12),
          ),
          const SizedBox(height: 8),
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton(onPressed: () => setState(() => _useToken = true), child: const Text('Use a token instead')),
          ),
        ],
      );

  Widget _tokenForm(BuildContext context) {
    const steps = [
      'Open GitHub → Fine-grained token (button below).',
      'Repository access: choose the repos ARO may work on.',
      'Permissions: Contents → Read and write, Pull requests → Read and write. Optional: Actions → Read (lets ARO see CI results); '
          'Issues → Read and write and Workflows → Read and write (for background tasks).',
      'To let ARO create new repositories for you: Repository access → All repositories, and Administration → Read and write.',
      'Generate the token, copy it, and paste it here.',
    ];
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        for (final (index, step) in steps.indexed)
          Padding(
            padding: const EdgeInsets.only(bottom: 10),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                CircleAvatar(
                  radius: 11,
                  backgroundColor: AppColors.accent.withValues(alpha: 0.2),
                  child: Text('${index + 1}', style: TextStyle(color: AppColors.accentText, fontSize: 12)),
                ),
                const SizedBox(width: 10),
                Expanded(child: Text(step, style: TextStyle(color: AppColors.textSecondary))),
              ],
            ),
          ),
        const SizedBox(height: 6),
        Align(
          alignment: Alignment.centerLeft,
          child: OutlinedButton.icon(
            onPressed: widget.onOpenTokenPage,
            icon: const Icon(Icons.open_in_new_rounded, size: 18),
            label: const Text('Create a token on GitHub'),
          ),
        ),
        const SizedBox(height: 16),
        TextField(
          controller: _controller,
          obscureText: true,
          style: TextStyle(color: AppColors.textPrimary),
          decoration: const InputDecoration(hintText: 'Paste your token (github_pat_…)'),
        ),
        if (!widget.oneTap) _error(),
        const SizedBox(height: 12),
        FilledButton(
          onPressed: widget.connecting ? null : () => widget.onConnect(_controller.text),
          child: widget.connecting ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : const Text('Connect'),
        ),
        const SizedBox(height: 16),
        Text(
          'ARO checks the token with GitHub, then keeps it encrypted on its server: it never comes back to this device, and only '
          'ARO\'s server uses it to talk to GitHub for you. Disconnect here, or revoke it on GitHub, at any time.',
          style: TextStyle(color: AppColors.textMuted, fontSize: 12),
        ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      children: [
        Text('Connect GitHub', style: Theme.of(context).textTheme.headlineMedium),
        const SizedBox(height: 6),
        Text(
          'ARO works directly in your repositories: it reads the code, fixes problems and pushes the changes for you.',
          style: Theme.of(context).textTheme.bodyMedium,
        ),
        const SizedBox(height: 20),
        if (widget.oneTap) _oneTap(context),
        if (!widget.oneTap || _useToken) _tokenForm(context),
      ],
    );
  }
}

/// A code host connected with a pasted token (GitLab, Bitbucket): its name, where to make the token, and the steps.
class _CodeHost {
  final String id;
  final String name;
  final Uri tokenPage;
  final String tokenPageLabel;
  final List<String> steps;
  final String intro;
  final String tokenLabel;
  final String tokenHint;

  /// GitLab can be a company's own server; Bitbucket Cloud is only at bitbucket.org.
  final bool selfHosted;

  /// The token scope that lets ARO push, when the host reports scopes (GitLab's "api").
  final String? pushScope;

  const _CodeHost({
    required this.id,
    required this.name,
    required this.tokenPage,
    required this.tokenPageLabel,
    required this.steps,
    required this.intro,
    required this.tokenLabel,
    required this.tokenHint,
    this.selfHosted = false,
    this.pushScope,
  });

  static final gitlab = _CodeHost(
    id: 'gitlab',
    name: 'GitLab',
    tokenPage: Uri.parse('https://gitlab.com/-/user_settings/personal_access_tokens'),
    tokenPageLabel: 'Create a token on gitlab.com',
    steps: const [
      'In GitLab: your avatar → Preferences (Edit profile) → Access tokens → Add new token.',
      'Give it a name (e.g. ARO) and an expiry date, and tick the "api" scope. ("read_api" only lets ARO read.)',
      'Create it, copy the token (glpat-…), and paste it below.',
      'On your company\'s own GitLab, do the same there and enter its address (e.g. gitlab.example.com). '
          'It must be reachable from the internet.',
    ],
    intro: 'ARO works in your GitLab projects the same way: it reads the code, pushes to its own branch and opens a merge request.',
    tokenLabel: 'Token',
    tokenHint: 'glpat-…',
    selfHosted: true,
    pushScope: 'api',
  );

  static final bitbucket = _CodeHost(
    id: 'bitbucket',
    name: 'Bitbucket',
    tokenPage: Uri.parse('https://id.atlassian.com/manage-profile/security/api-tokens'),
    tokenPageLabel: 'Create an API token at Atlassian',
    steps: const [
      'At id.atlassian.com: Security → API tokens → Create API token with scopes, and choose Bitbucket.',
      'Allow reading and writing repositories and pull requests, and reading your account. (Read-only scopes only let ARO read.)',
      'Create it, copy the token, and paste it below as your Atlassian email, a colon, then the token (you@example.com:ATATT…).',
      'A workspace, project or repository access token from Bitbucket\'s own settings works too: paste just the token.',
    ],
    intro: 'ARO works in your Bitbucket repositories the same way: it reads the code, pushes to its own branch and opens a pull request.',
    tokenLabel: 'Email:token, or an access token',
    tokenHint: 'you@example.com:ATATT…',
  );
}

/// Accounts on one code host (GitLab, Bitbucket): the connected ones, and a form to connect another.
class _CodeHostSection extends StatefulWidget {
  final _CodeHost host;
  final List<AroConnection> connections;
  final ConnectClient client;
  final Future<void> Function() onChanged;

  const _CodeHostSection({required this.host, required this.connections, required this.client, required this.onChanged});

  @override
  State<_CodeHostSection> createState() => _CodeHostSectionState();
}

class _CodeHostSectionState extends State<_CodeHostSection> {
  _CodeHost get _h => widget.host;
  final _host = TextEditingController();
  final _token = TextEditingController();
  late bool _open = widget.connections.isEmpty;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _host.dispose();
    _token.dispose();
    super.dispose();
  }

  /// "gitlab.example.com" from whatever was typed ("https://gitlab.example.com/", "GitLab.Example.com").
  static String cleanHost(String raw) {
    var h = raw.trim().toLowerCase();
    h = h.replaceFirst(RegExp(r'^https?://'), '');
    h = h.split('/').first;
    return h;
  }

  Future<void> _connect() async {
    final token = _token.text.trim();
    if (token.isEmpty) return setState(() => _error = 'Paste the token.');
    final host = cleanHost(_host.text);
    setState(() => (_busy = true, _error = null));
    try {
      final made = await widget.client.connect(_h.id, token, host: !_h.selfHosted || host.isEmpty ? null : host);
      if (!mounted) return;
      _token.clear();
      _host.clear();
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          content:
              Text('Connected to ${_h.name} (${made.connection.host}) as @${made.connection.login}. Pick a repository at the top of a code chat.')));
      setState(() => _open = false);
      await widget.onChanged();
    } on ConnectException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _test(AroConnection c) async {
    try {
      final ok = await widget.client.test(c.id);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          content: Text(ok ? '${_h.name} still accepts the key.' : '${_h.name} refused the key. Disconnect, then connect again with a new token.')));
      if (!ok) await widget.onChanged();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('$e')));
    }
  }

  Future<void> _disconnect(AroConnection c) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        title: Text('Disconnect ${_h.name} (${c.host})?'),
        content: Text('ARO deletes the saved key and can no longer read or push to your repositories there. '
            'Builds running on ARO\'s servers lose access too. You can also revoke the token in ${_h.name}.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(dialogContext, true), child: Text('Disconnect', style: TextStyle(color: AppColors.error))),
        ],
      ),
    );
    if (confirmed != true) return;
    try {
      await widget.client.disconnect(c.id);
      await widget.onChanged();
    } catch (e) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text("Couldn't disconnect: $e")));
    }
  }

  @override
  Widget build(BuildContext context) {
    final steps = _h.steps;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Text(_h.name, style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600, fontSize: 16)),
      const SizedBox(height: 6),
      for (final c in widget.connections)
        Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [
              Icon(c.needsReauth ? Icons.error_outline_rounded : Icons.check_circle_rounded,
                  color: c.needsReauth ? AppColors.error : AppColors.success, size: 18),
              const SizedBox(width: 8),
              Expanded(
                child: Text(c.needsReauth ? '${_h.name} (${c.host}) refused the key for @${c.login}' : '${c.host} · connected as @${c.login}',
                    style: TextStyle(color: AppColors.textPrimary)),
              ),
            ]),
            if (_h.pushScope != null && c.scopes.isNotEmpty && !c.scopes.contains(_h.pushScope))
              Text('This token can only read. Make one with the ${_h.pushScope} scope to let ARO push.',
                  style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
            Row(children: [
              TextButton(onPressed: () => _test(c), child: const Text('Check')),
              TextButton(onPressed: () => _disconnect(c), child: Text('Disconnect', style: TextStyle(color: AppColors.error))),
            ]),
          ]),
        ),
      if (!_open)
        Align(
          alignment: Alignment.centerLeft,
          child: OutlinedButton.icon(
            key: ValueKey('${_h.id}-add'),
            onPressed: () => setState(() => _open = true),
            icon: const Icon(Icons.add_link_rounded, size: 18),
            label: Text(widget.connections.isEmpty ? 'Connect ${_h.name}' : 'Connect another ${_h.name}'),
          ),
        )
      else ...[
        Text(_h.intro, style: TextStyle(color: AppColors.textSecondary)),
        const SizedBox(height: 12),
        for (final (index, step) in steps.indexed)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              CircleAvatar(
                radius: 11,
                backgroundColor: AppColors.accent.withValues(alpha: 0.2),
                child: Text('${index + 1}', style: TextStyle(color: AppColors.accentText, fontSize: 12)),
              ),
              const SizedBox(width: 10),
              Expanded(child: Text(step, style: TextStyle(color: AppColors.textSecondary))),
            ]),
          ),
        Align(
          alignment: Alignment.centerLeft,
          child: OutlinedButton.icon(
            onPressed: () => launchUrl(_h.tokenPage, mode: LaunchMode.externalApplication),
            icon: const Icon(Icons.open_in_new_rounded, size: 18),
            label: Text(_h.tokenPageLabel),
          ),
        ),
        const SizedBox(height: 12),
        if (_h.selfHosted) ...[
          TextField(
            key: ValueKey('${_h.id}-host'),
            controller: _host,
            keyboardType: TextInputType.url,
            style: TextStyle(color: AppColors.textPrimary),
            decoration: const InputDecoration(labelText: 'GitLab address (leave empty for gitlab.com)', hintText: 'gitlab.example.com'),
          ),
          const SizedBox(height: 8),
        ],
        TextField(
          key: ValueKey('${_h.id}-token'),
          controller: _token,
          obscureText: true,
          style: TextStyle(color: AppColors.textPrimary),
          decoration: InputDecoration(labelText: _h.tokenLabel, hintText: _h.tokenHint),
        ),
        if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: TextStyle(color: AppColors.error))),
        const SizedBox(height: 12),
        Row(children: [
          FilledButton(
            key: ValueKey('${_h.id}-connect'),
            onPressed: _busy ? null : _connect,
            child: _busy ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2)) : Text('Connect ${_h.name}'),
          ),
          if (widget.connections.isNotEmpty) ...[
            const SizedBox(width: 12),
            TextButton(onPressed: _busy ? null : () => setState(() => _open = false), child: const Text('Cancel')),
          ],
        ]),
        const SizedBox(height: 8),
        Text('ARO checks the token with ${_h.name}, then keeps it encrypted on its server; it never comes back to this device.',
            style: TextStyle(color: AppColors.textMuted, fontSize: 12)),
      ],
    ]);
  }
}
