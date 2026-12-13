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

/// Connections: connect GitHub (paste a fine-grained token; ARO keeps it on its server), see what the connection can
/// do, check or remove it, and which platforms come next.
class GitHubConnectScreen extends ConsumerStatefulWidget {
  const GitHubConnectScreen({super.key});

  @override
  ConsumerState<GitHubConnectScreen> createState() => _GitHubConnectScreenState();
}

class _GitHubConnectScreenState extends ConsumerState<GitHubConnectScreen> {
  static final _tokenPage = Uri.parse('https://github.com/settings/personal-access-tokens/new');

  AroConnection? _github;
  Map<String, CapabilityEntry> _capabilities = const {};
  List<PlatformInfo> _platforms = const [];
  bool _loading = true;
  bool _connecting = false;
  bool _testing = false;
  String? _error;

  ConnectClient get _client => ref.read(connectClientProvider);

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    try {
      _platforms = await _client.providers().catchError((_) => const <PlatformInfo>[]);
      final github = await _client.github(uid, ref.read(userSettingsRepositoryProvider));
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
      if (context.canPop()) {
        context.pop();
      } else {
        setState(() => (_github = made.connection, _capabilities = made.capabilities));
      }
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
      ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(ok ? 'GitHub still accepts the key.' : 'GitHub refused the key. Disconnect, then connect again with a new token.')));
      if (!ok) {
        setState(() => _github = AroConnection.fromMap({'id': github.id, 'provider': 'github', 'login': github.login, 'status': 'needs_reauth'}));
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
        content: const Text('ARO deletes the saved key and can no longer read or push to your repositories. '
            'Builds running on ARO\'s servers lose access too. You can also revoke the token on GitHub.'),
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

  @override
  Widget build(BuildContext context) {
    final github = _github;
    return Scaffold(
      appBar: AppBar(title: const Text('Connections')),
      body: _loading
          ? Center(child: CircularProgressIndicator(color: AppColors.accentText))
          : github != null
              ? ListView(padding: const EdgeInsets.all(20), children: [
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
                        ? 'Disconnect, then connect again with a new token.'
                        : 'Pick a repository at the top of any code chat. What ARO can do on a repository also depends on the token\'s access to it.',
                    style: TextStyle(color: AppColors.textSecondary),
                  ),
                  if (_capabilities.isNotEmpty) ...[
                    const SizedBox(height: 16),
                    Text('With this connection ARO can:', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600)),
                    const SizedBox(height: 8),
                    for (final e in _capabilities.entries) _capability(e.key, e.value),
                  ],
                  const SizedBox(height: 16),
                  Row(children: [
                    OutlinedButton(onPressed: _testing ? null : _test, child: Text(_testing ? 'Checking…' : 'Check connection')),
                    const SizedBox(width: 12),
                    OutlinedButton(onPressed: _disconnect, child: Text('Disconnect', style: TextStyle(color: AppColors.error))),
                  ]),
                  _comingNext(),
                ])
              : _ConnectGitHubCard(
                  connecting: _connecting,
                  error: _error,
                  onConnect: _connect,
                  onOpenTokenPage: () => launchUrl(_tokenPage, mode: LaunchMode.externalApplication),
                  footer: _comingNext(),
                ),
    );
  }
}

class _ConnectGitHubCard extends StatefulWidget {
  final bool connecting;
  final String? error;
  final void Function(String token) onConnect;
  final VoidCallback onOpenTokenPage;
  final Widget? footer;

  const _ConnectGitHubCard({
    required this.connecting,
    required this.error,
    required this.onConnect,
    required this.onOpenTokenPage,
    this.footer,
  });

  @override
  State<_ConnectGitHubCard> createState() => _ConnectGitHubCardState();
}

class _ConnectGitHubCardState extends State<_ConnectGitHubCard> {
  final _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    const steps = [
      'Open GitHub → Fine-grained token (button below).',
      'Repository access: choose the repos ARO may work on.',
      'Permissions: Contents → Read and write, Pull requests → Read and write. Optional: Actions → Read (lets ARO see CI results); '
          'Issues → Read and write and Workflows → Read and write (for background tasks).',
      'To let ARO create new repositories for you: Repository access → All repositories, and Administration → Read and write.',
      'Generate the token, copy it, and paste it here.',
    ];
    return ListView(
      padding: const EdgeInsets.fromLTRB(20, 8, 20, 24),
      children: [
        Text('Connect GitHub', style: Theme.of(context).textTheme.headlineMedium),
        const SizedBox(height: 6),
        Text(
          'ARO works directly in your repositories: it reads the code, fixes problems and pushes the changes for you.',
          style: Theme.of(context).textTheme.bodyMedium,
        ),
        const SizedBox(height: 20),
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
        OutlinedButton.icon(
          onPressed: widget.onOpenTokenPage,
          icon: const Icon(Icons.open_in_new_rounded, size: 18),
          label: const Text('Create a token on GitHub'),
        ),
        const SizedBox(height: 16),
        TextField(
          controller: _controller,
          obscureText: true,
          style: TextStyle(color: AppColors.textPrimary),
          decoration: const InputDecoration(hintText: 'Paste your token (github_pat_…)'),
        ),
        if (widget.error != null)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: Text(widget.error!, style: TextStyle(color: AppColors.error)),
          ),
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
        if (widget.footer != null) widget.footer!,
      ],
    );
  }
}
