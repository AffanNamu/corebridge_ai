import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/di/providers.dart';
import '../../core/theme/app_theme.dart';
import '../../data/remote/github/github_api.dart';
import '../../domain/entities/agent_session.dart';
import '../../domain/entities/user_api_keys.dart';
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
                leading: Icon(i.where == 'No repository' ? Icons.chat_bubble_outline_rounded : Icons.source_outlined, color: AppColors.textMuted, size: 20),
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

/// Connect GitHub (paste a fine-grained token) or see and remove the connection.
class GitHubConnectScreen extends ConsumerStatefulWidget {
  const GitHubConnectScreen({super.key});

  @override
  ConsumerState<GitHubConnectScreen> createState() => _GitHubConnectScreenState();
}

class _GitHubConnectScreenState extends ConsumerState<GitHubConnectScreen> {
  static final _tokenPage = Uri.parse('https://github.com/settings/personal-access-tokens/new');

  UserApiKeys _keys = const UserApiKeys();
  bool _loading = true;
  bool _connecting = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    try {
      final keys = await ref.read(userSettingsRepositoryProvider).getApiKeys(uid);
      if (mounted) setState(() => _keys = keys);
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _connect(String token) async {
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null || token.trim().isEmpty) return;
    setState(() {
      _connecting = true;
      _error = null;
    });
    try {
      final login = await ref.read(gitHubApiProvider).viewerLogin(token.trim());
      final updated = _keys.copyWith(github: token.trim(), githubLogin: login);
      await ref.read(userSettingsRepositoryProvider).saveApiKeys(uid, updated);
      if (!mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text('Connected to GitHub as @$login. Pick a repository at the top of a code chat.')));
      if (context.canPop()) {
        context.pop();
      } else {
        setState(() => _keys = updated);
      }
    } on GitHubApiException catch (e) {
      if (mounted) setState(() => _error = e.message);
    } finally {
      if (mounted) setState(() => _connecting = false);
    }
  }

  Future<void> _disconnect() async {
    final uid = ref.read(firebaseServiceProvider).currentUserId;
    if (uid == null) return;
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (dialogContext) => AlertDialog(
        backgroundColor: AppColors.surfaceRaised,
        title: const Text('Disconnect GitHub?'),
        content: const Text('ARO will no longer be able to read or push to your repositories. You can also revoke the token on GitHub.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(dialogContext, false), child: const Text('Cancel')),
          TextButton(onPressed: () => Navigator.pop(dialogContext, true), child: Text('Disconnect', style: TextStyle(color: AppColors.error))),
        ],
      ),
    );
    if (confirmed != true) return;
    final updated = _keys.copyWith(github: '', githubLogin: '');
    await ref.read(userSettingsRepositoryProvider).saveApiKeys(uid, updated);
    if (mounted) setState(() => _keys = updated);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('GitHub')),
      body: _loading
          ? Center(child: CircularProgressIndicator(color: AppColors.accentText))
          : _keys.hasGitHub
              ? ListView(padding: const EdgeInsets.all(20), children: [
                  Row(children: [
                    Icon(Icons.check_circle_rounded, color: AppColors.success, size: 18),
                    const SizedBox(width: 8),
                    Expanded(child: Text('Connected as @${_keys.githubLogin ?? ''}', style: TextStyle(color: AppColors.textPrimary, fontWeight: FontWeight.w600))),
                  ]),
                  const SizedBox(height: 8),
                  Text('Pick a repository at the top of any code chat.', style: TextStyle(color: AppColors.textSecondary)),
                  const SizedBox(height: 16),
                  OutlinedButton(onPressed: _disconnect, child: Text('Disconnect', style: TextStyle(color: AppColors.error))),
                ])
              : _ConnectGitHubCard(
                  connecting: _connecting,
                  error: _error,
                  onConnect: _connect,
                  onOpenTokenPage: () => launchUrl(_tokenPage, mode: LaunchMode.externalApplication),
                ),
    );
  }
}

class _ConnectGitHubCard extends StatefulWidget {
  final bool connecting;
  final String? error;
  final void Function(String token) onConnect;
  final VoidCallback onOpenTokenPage;

  const _ConnectGitHubCard({
    required this.connecting,
    required this.error,
    required this.onConnect,
    required this.onOpenTokenPage,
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
          child: widget.connecting
              ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
              : const Text('Connect'),
        ),
        const SizedBox(height: 16),
        Text(
          'Your token is stored in your private profile and is only sent to GitHub through ARO AI\'s agent. Revoke it on GitHub at any time.',
          style: TextStyle(color: AppColors.textMuted, fontSize: 12),
        ),
      ],
    );
  }
}
